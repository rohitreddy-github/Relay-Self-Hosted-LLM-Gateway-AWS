import { gte, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { usageDaily } from '../db/schema.js';

export interface Spend {
  spentTodayMicro: number;
  spentMonthMicro: number;
}

/** Costs since the start of the day and of the month, in UTC, per key or team. */
export async function loadSpend(db: Db, by: 'apiKeyId' | 'teamId'): Promise<(id: string) => Spend> {
  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;
  const rows = await db
    .select({
      id: usageDaily[by],
      today:
        sql<number>`sum(${usageDaily.costMicro}) filter (where ${usageDaily.day} = ${today})`.mapWith(
          Number,
        ),
      month: sql<number>`sum(${usageDaily.costMicro})`.mapWith(Number),
    })
    .from(usageDaily)
    .where(gte(usageDaily.day, monthStart))
    .groupBy(usageDaily[by]);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return (id) => ({
    spentTodayMicro: byId.get(id)?.today ?? 0,
    spentMonthMicro: byId.get(id)?.month ?? 0,
  });
}
