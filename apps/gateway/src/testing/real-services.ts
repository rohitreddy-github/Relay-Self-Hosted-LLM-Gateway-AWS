import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { inject } from 'vitest';
import { connectDb, type Db } from '../db/client.js';

/** A new database on the test server, so test files cannot affect each other. */
export async function createRealDb(): Promise<{ db: Db; close: () => Promise<void> }> {
  const url = new URL(inject('databaseUrl'));
  const name = `test_${randomBytes(6).toString('hex')}`;
  const server = connectDb(url.href, { maxConnections: 1 });
  await server.db.execute(sql`create database ${sql.identifier(name)}`);
  await server.close();
  url.pathname = name;
  const database = connectDb(url.href);
  await database.migrate();
  return database;
}

/** Every test worker uses its own Redis database. */
export const createRealRedis = () =>
  new Redis(inject('redisUrl'), { db: Number(process.env.VITEST_POOL_ID ?? 0) });
