import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { loadConfig } from '../config.js';
import { connectDb } from './client.js';
import { seed } from './seed.js';

const KEYS_FILE = fileURLToPath(new URL('../../../../.local/keys.json', import.meta.url));

/** Usage: node dist/db/cli.js <migrate|seed|reset> */
async function main(command: string | undefined) {
  const config = loadConfig(process.env);
  if (command !== 'migrate' && config.NODE_ENV === 'production') {
    throw new Error(`"${command}" writes demo data and does not run in production.`);
  }

  const database = connectDb(config.DATABASE_URL, { maxConnections: 1 });
  try {
    switch (command) {
      case 'reset':
        await database.db.execute(sql`drop schema if exists drizzle cascade`);
        await database.db.execute(sql`drop schema public cascade`);
        await database.db.execute(sql`create schema public`);
        await database.migrate();
        console.log('Database reset.');
        break;
      case 'migrate':
        await database.migrate();
        console.log('Migrations applied.');
        break;
      case 'seed': {
        const keys = await seed(database.db, {
          adminEmail: process.env.SEED_ADMIN_EMAIL || 'admin@relay.local',
          adminPassword: process.env.SEED_ADMIN_PASSWORD || 'relay-dev-password',
          mockUrls: {
            'mock-a': process.env.MOCK_A_URL || 'http://localhost:4001/v1',
            'mock-b': process.env.MOCK_B_URL || 'http://localhost:4002/v1',
          },
        });
        if (Object.keys(keys).length === 0) {
          console.log('Already seeded. Run db:reset first to get new keys.');
          break;
        }
        await mkdir(dirname(KEYS_FILE), { recursive: true });
        await writeFile(KEYS_FILE, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });
        console.log('Demo API keys, shown once and saved to .local/keys.json:');
        for (const [team, key] of Object.entries(keys)) console.log(`  ${team}: ${key}`);
        break;
      }
      default:
        throw new Error('Usage: cli.js <migrate|seed|reset>');
    }
  } finally {
    await database.close();
  }
}

main(process.argv[2]).catch((error: unknown) => {
  // Drizzle wraps driver errors, and only the cause says what went wrong.
  const cause = error instanceof Error && error.cause ? error.cause : error;
  console.error(cause instanceof Error ? cause.message : cause);
  process.exitCode = 1;
});
