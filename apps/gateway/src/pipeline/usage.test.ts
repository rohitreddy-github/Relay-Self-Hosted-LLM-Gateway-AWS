import { pino } from 'pino';
import { uuidv7 } from 'uuidv7';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from '../db/client.js';
import { requests, usageDaily } from '../db/schema.js';
import { createTestDb } from '../testing/db.js';
import type { RequestRecord } from './record.js';
import { UsageWriter } from './usage.js';

const logger = pino({ level: 'silent' });
const [teamId, apiKeyId] = [uuidv7(), uuidv7()];

const record = (values: Partial<RequestRecord> = {}): RequestRecord => ({
  id: uuidv7(),
  apiKeyId,
  teamId,
  routeAlias: 'relay/fast',
  providerName: 'mock-a',
  status: 'ok',
  httpStatus: 200,
  stream: false,
  promptTokens: 10,
  completionTokens: 20,
  costMicro: 35,
  latencyMs: 100,
  overheadMs: 5,
  timings: { auth: 1 },
  createdAt: new Date('2027-01-05T12:00:00Z'),
  ...values,
});

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await createTestDb());
}, 30_000);
afterAll(() => close());
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(requests);
  await db.delete(usageDaily);
});

describe('UsageWriter', () => {
  it('writes records and adds up daily totals across batches', async () => {
    const writer = new UsageWriter(db, logger);
    for (let i = 0; i < 250; i++) writer.add(record());
    await writer.flush();
    writer.add(record({ status: 'error', errorCode: 'upstream_error', costMicro: 0 }));
    writer.add(record({ cache: 'exact', costMicro: 0, savedMicro: 35, providerName: null }));
    writer.add(record({ createdAt: new Date('2027-01-06T00:00:00Z') }));
    await writer.flush();

    expect(await db.$count(requests)).toBe(253);
    const rows = await db
      .select()
      .from(usageDaily)
      .orderBy(usageDaily.day, usageDaily.providerName);
    expect(rows).toMatchObject([
      { day: '2027-01-05', providerName: '', requests: 1, cacheHitsExact: 1, savedMicro: 35 },
      {
        day: '2027-01-05',
        providerName: 'mock-a',
        requests: 251,
        errors: 1,
        promptTokens: 2510,
        completionTokens: 5020,
        costMicro: 8750,
      },
      { day: '2027-01-06', providerName: 'mock-a', requests: 1 },
    ]);
  });

  it('does not count a record twice when a batch is repeated', async () => {
    const writer = new UsageWriter(db, logger);
    const repeated = record();
    writer.add(repeated);
    await writer.flush();
    writer.add(repeated);
    writer.add(record());
    await writer.flush();
    expect(await db.select().from(usageDaily)).toMatchObject([{ requests: 2, costMicro: 70 }]);
  });

  it('keeps records while the database is down, and drops the oldest when full', async () => {
    const writer = new UsageWriter(db, logger, 3);
    const down = vi.spyOn(db, 'transaction').mockRejectedValue(new Error('down'));
    const records = Array.from({ length: 5 }, () => record());
    for (const item of records) writer.add(item);
    await writer.flush();
    expect(writer).toMatchObject({ queued: 3, dropped: 2 });

    down.mockRestore();
    await writer.flush();
    const saved = await db.select({ id: requests.id }).from(requests).orderBy(requests.id);
    expect(saved.map((row) => row.id)).toEqual(records.slice(2).map((item) => item.id));
    expect(writer.queued).toBe(0);
  });

  it('flushes on its own and when closing', async () => {
    const writer = new UsageWriter(db, logger);
    writer.start();
    writer.add(record());
    await vi.waitFor(async () => expect(await db.$count(requests)).toBe(1), 3000);
    writer.add(record());
    await writer.close();
    expect(await db.$count(requests)).toBe(2);
  });
});
