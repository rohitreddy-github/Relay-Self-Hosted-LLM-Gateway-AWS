import { keyInputSchema, type CreatedKey, type KeyView } from '@relay/shared';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { apiKeys, teams } from '../db/schema.js';
import { createApiKey } from '../lib/api-key.js';
import { parseBody, parseId } from '../lib/validate.js';
import { announceKeyChange } from '../pipeline/auth.js';
import { explainConflicts, found } from './errors.js';
import type { AdminDependencies } from './index.js';
import { loadSpend } from './spend.js';

/** A key stays with its team, because its usage has been counted there. */
const keyUpdateSchema = keyInputSchema.omit({ teamId: true });

export function registerKeys(app: FastifyInstance, { db, redis }: AdminDependencies): void {
  const list = async (): Promise<KeyView[]> => {
    const [rows, spendOf] = await Promise.all([
      db
        .select({ key: apiKeys, teamName: teams.name })
        .from(apiKeys)
        .innerJoin(teams, eq(teams.id, apiKeys.teamId))
        .orderBy(desc(apiKeys.createdAt), desc(apiKeys.id)),
      loadSpend(db, 'apiKeyId'),
    ]);
    return rows.map(({ key: { keyHash: _secret, ...key }, teamName }) => ({
      ...key,
      teamName,
      createdAt: key.createdAt.toISOString(),
      lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
      revokedAt: key.revokedAt?.toISOString() ?? null,
      ...spendOf(key.id),
    }));
  };
  const get = async (id: string) => found((await list()).find((key) => key.id === id));

  app.get('/keys', list);

  app.post('/keys', async (request, reply) => {
    const input = parseBody(keyInputSchema, request.body);
    const { key: secret, prefix, keyHash } = createApiKey();
    const [created] = await explainConflicts(
      db
        .insert(apiKeys)
        .values({ ...input, prefix, keyHash })
        .returning({ id: apiKeys.id }),
      { missing: 'This team does not exist.' },
    );
    const body: CreatedKey = { secret, key: await get(found(created).id) };
    return reply.code(201).header('cache-control', 'no-store').send(body);
  });

  app.put('/keys/:id', async (request) => {
    const id = parseId(request.params);
    const input = parseBody(keyUpdateSchema, request.body);
    const [updated] = await db
      .update(apiKeys)
      .set(input)
      .where(and(eq(apiKeys.id, id), eq(apiKeys.status, 'active')))
      .returning({ keyHash: apiKeys.keyHash });
    await announceKeyChange(redis, found(updated).keyHash);
    return get(id);
  });

  app.post('/keys/:id/revoke', async (request) => {
    const id = parseId(request.params);
    const [revoked] = await db
      .update(apiKeys)
      .set({ status: 'revoked', revokedAt: new Date() })
      .where(and(eq(apiKeys.id, id), eq(apiKeys.status, 'active')))
      .returning({ keyHash: apiKeys.keyHash });
    if (revoked) await announceKeyChange(redis, revoked.keyHash);
    // Revoking twice is not an error.
    return get(id);
  });
}
