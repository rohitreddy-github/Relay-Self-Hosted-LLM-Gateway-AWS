import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { dbOptions, migrationsFolder, type Db } from '../db/client.js';

/** An in-process Postgres with pgvector and all migrations applied. */
export async function createTestDb(): Promise<{ db: Db; close: () => Promise<void> }> {
  const client = await PGlite.create({ extensions: { vector } });
  const db = drizzle(client, dbOptions);
  await migrate(db, { migrationsFolder });
  return { db: db, close: () => client.close() };
}
