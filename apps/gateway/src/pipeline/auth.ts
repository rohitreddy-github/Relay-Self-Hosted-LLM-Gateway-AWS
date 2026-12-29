import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { apiKeys, teams } from '../db/schema.js';
import { API_KEY_PATTERN, hashApiKey } from '../lib/api-key.js';
import { RelayError } from '../lib/errors.js';

export interface AuthContext {
  key: typeof apiKeys.$inferSelect;
  team: typeof teams.$inferSelect;
}

export type Authenticate = (authorization: string | undefined) => Promise<AuthContext>;

export function createAuthenticator(db: Db): Authenticate {
  return async (authorization) => {
    const key = /^Bearer\s+(\S+)\s*$/i.exec(authorization ?? '')?.[1];
    if (!key) throw new RelayError('missing_api_key');
    // Saves a query for keys that cannot exist, such as a provider's own key sent by mistake.
    if (!API_KEY_PATTERN.test(key)) throw new RelayError('invalid_api_key');

    const [found] = await db
      .select({ key: apiKeys, team: teams })
      .from(apiKeys)
      .innerJoin(teams, eq(teams.id, apiKeys.teamId))
      .where(and(eq(apiKeys.keyHash, hashApiKey(key)), eq(apiKeys.status, 'active')));
    if (!found) throw new RelayError('invalid_api_key');
    return found;
  };
}
