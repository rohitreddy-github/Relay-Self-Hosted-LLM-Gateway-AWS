import { loginSchema, passwordChangeSchema, type AdminUser } from '@relay/shared';
import type { FastifyInstance } from 'fastify';
import { parseBody } from '../lib/validate.js';
import type { Admin, Sessions } from './session.js';

/** Routes that work without a session. */
export function registerLogin(app: FastifyInstance, sessions: Sessions): void {
  app.post('/auth/login', async (request, reply) => {
    const { email, password } = parseBody(loginSchema, request.body);
    const { admin, token } = await sessions.login(email, password, request.ip);
    sessions.setCookie(reply, token);
    return toView(admin);
  });

  app.post('/auth/logout', (_request, reply) => {
    sessions.clearCookie(reply);
    return reply.code(204).send();
  });
}

export function registerAccount(app: FastifyInstance, sessions: Sessions): void {
  app.get('/me', (request) => toView(request.admin));

  app.post('/me/password', async (request, reply) => {
    const { currentPassword, newPassword } = parseBody(passwordChangeSchema, request.body);
    const token = await sessions.changePassword(request.admin, currentPassword, newPassword);
    sessions.setCookie(reply, token);
    return reply.code(204).send();
  });
}

function toView({ id, email, lastLoginAt }: Admin): AdminUser {
  return { id, email, lastLoginAt: lastLoginAt?.toISOString() ?? null };
}
