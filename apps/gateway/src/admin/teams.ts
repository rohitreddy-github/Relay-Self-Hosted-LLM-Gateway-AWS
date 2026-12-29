import { teamInputSchema, type TeamView } from '@relay/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { apiKeys, teams } from '../db/schema.js';
import { RelayError } from '../lib/errors.js';
import { parseBody, parseId } from '../lib/validate.js';
import { announceKeyChange } from '../pipeline/auth.js';
import { explainConflicts, found } from './errors.js';
import type { AdminDependencies } from './index.js';
import { loadSpend } from './spend.js';

const DUPLICATE = { duplicate: 'There is already a team with this name.' };

export function registerTeams(app: FastifyInstance, { db, redis }: AdminDependencies): void {
  const list = async (): Promise<TeamView[]> => {
    const [rows, active, spendOf] = await Promise.all([
      db.select().from(teams).orderBy(asc(teams.name)),
      db.select({ teamId: apiKeys.teamId }).from(apiKeys).where(eq(apiKeys.status, 'active')),
      loadSpend(db, 'teamId'),
    ]);
    return rows.map((team) => ({
      ...team,
      createdAt: team.createdAt.toISOString(),
      activeKeys: active.filter((key) => key.teamId === team.id).length,
      ...spendOf(team.id),
    }));
  };
  const get = async (id: string) => found((await list()).find((team) => team.id === id));

  app.get('/teams', list);

  app.post('/teams', async (request, reply) => {
    const input = parseBody(teamInputSchema, request.body);
    const [team] = await explainConflicts(
      db.insert(teams).values(input).returning({ id: teams.id }),
      DUPLICATE,
    );
    return reply.code(201).send(await get(found(team).id));
  });

  app.put('/teams/:id', async (request) => {
    const id = parseId(request.params);
    const input = parseBody(teamInputSchema, request.body);
    const [team] = await explainConflicts(
      db.update(teams).set(input).where(eq(teams.id, id)).returning({ id: teams.id }),
      DUPLICATE,
    );
    found(team);
    // Keys without limits of their own use those of the team.
    await announceKeyChange(redis);
    return get(id);
  });

  app.delete('/teams/:id', async (request, reply) => {
    const id = parseId(request.params);
    await db.transaction(async (tx) => {
      // Blocks new keys for this team until the end of the transaction.
      const [team] = await tx.select().from(teams).where(eq(teams.id, id)).for('update');
      found(team);
      const active = and(eq(apiKeys.teamId, id), eq(apiKeys.status, 'active'));
      if ((await tx.$count(apiKeys, active)) > 0) {
        throw new RelayError('conflict', {
          message: 'This team still has active keys. Revoke them first.',
        });
      }
      await tx.delete(apiKeys).where(eq(apiKeys.teamId, id));
      await tx.delete(teams).where(eq(teams.id, id));
    });
    return reply.code(204).send();
  });
}
