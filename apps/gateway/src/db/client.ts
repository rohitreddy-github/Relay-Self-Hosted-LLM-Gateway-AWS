import { fileURLToPath } from 'node:url';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import * as schema from './schema.js';

/** Any Drizzle Postgres driver, so tests can use an in-process database. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
export const dbOptions = { schema, casing: 'snake_case' } as const;

export function connectDb(url: string, options: { maxConnections?: number } = {}) {
  const client = postgres(url, {
    max: options.maxConnections ?? 10,
    connect_timeout: 5,
    onnotice: () => {},
    // Without this, a vector search that filters by team can miss entries, because pgvector
    // applies the filter only after it has picked the nearest neighbours.
    connection: { 'hnsw.iterative_scan': 'strict_order' },
  });
  const db = drizzle(client, dbOptions);
  return {
    db: db as Db,
    ping: async () => void (await client`select 1`),
    migrate: () => migrate(db, { migrationsFolder }),
    close: () => client.end({ timeout: 5 }),
  };
}
