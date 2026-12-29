import { createHash } from 'node:crypto';
import type {} from '@fastify/cookie';
import { hash, verify } from '@node-rs/argon2';
import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { jwtVerify, SignJWT } from 'jose';
import type { Db } from '../db/client.js';
import { adminUsers } from '../db/schema.js';
import { RelayError } from '../lib/errors.js';
import { redisFailures } from '../lib/metrics.js';

export const SESSION_COOKIE = 'relay_session';
const SESSION_SECONDS = 12 * 3600;
const LOGIN_ATTEMPTS = 10;
const LOGIN_WINDOW_SECONDS = 15 * 60;

export type Admin = typeof adminUsers.$inferSelect;

declare module 'fastify' {
  interface FastifyRequest {
    /** Set for all admin routes that need a session. */
    admin: Admin;
  }
}

export interface SessionOptions {
  db: Db;
  redis: Redis;
  logger: FastifyBaseLogger;
  secret: string;
  /** Sends the cookie only over HTTPS. */
  secureCookie: boolean;
}

export class Sessions {
  readonly #secret: Uint8Array;
  /** Makes a login with an unknown address as slow as one with a wrong password. */
  readonly #decoy = hash('no account has this password');

  constructor(private readonly options: SessionOptions) {
    this.#secret = new TextEncoder().encode(options.secret);
  }

  async login(
    email: string,
    password: string,
    ip: string,
  ): Promise<{ admin: Admin; token: string }> {
    await this.#limitAttempts(ip);
    const { db } = this.options;
    const [admin] = await db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.email, email.toLowerCase()));
    const valid = await verify(admin?.passwordHash ?? (await this.#decoy), password);
    if (!admin || !valid) {
      throw new RelayError('not_signed_in', { message: 'The email or password is wrong.' });
    }
    await db.update(adminUsers).set({ lastLoginAt: new Date() }).where(eq(adminUsers.id, admin.id));
    return { admin, token: await this.#createToken(admin) };
  }

  /** Returns the signed-in admin, or throws `not_signed_in`. */
  async verify(request: FastifyRequest): Promise<Admin> {
    const token = request.cookies[SESSION_COOKIE];
    if (!token) throw new RelayError('not_signed_in');
    const claims = await jwtVerify(token, this.#secret, { algorithms: ['HS256'] }).then(
      ({ payload }) => payload,
      () => undefined,
    );
    if (!claims?.sub) throw new RelayError('not_signed_in');
    const [admin] = await this.options.db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.id, claims.sub));
    if (!admin || claims.pwd !== fingerprint(admin)) throw new RelayError('not_signed_in');
    return admin;
  }

  /** Ends all other sessions, because they carry the fingerprint of the old password. */
  async changePassword(admin: Admin, current: string, next: string): Promise<string> {
    if (!(await verify(admin.passwordHash, current))) {
      throw new RelayError('forbidden', { message: 'The current password is wrong.' });
    }
    const passwordHash = await hash(next);
    await this.options.db
      .update(adminUsers)
      .set({ passwordHash })
      .where(eq(adminUsers.id, admin.id));
    return this.#createToken({ ...admin, passwordHash });
  }

  setCookie(reply: FastifyReply, token: string): void {
    reply.setCookie(SESSION_COOKIE, token, { ...this.#cookie(), maxAge: SESSION_SECONDS });
  }

  clearCookie(reply: FastifyReply): void {
    reply.clearCookie(SESSION_COOKIE, this.#cookie());
  }

  #cookie() {
    const { secureCookie: secure } = this.options;
    return { path: '/admin', httpOnly: true, sameSite: 'strict', secure } as const;
  }

  #createToken(admin: Admin): Promise<string> {
    return new SignJWT({ pwd: fingerprint(admin) })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(admin.id)
      .setIssuedAt()
      .setExpirationTime(`${SESSION_SECONDS}s`)
      .sign(this.#secret);
  }

  /** If Redis is down, signing in still works. The slow password hash limits guessing. */
  async #limitAttempts(ip: string): Promise<void> {
    const { redis, logger } = this.options;
    const key = `login:${ip}`;
    let attempts: number;
    try {
      await redis.set(key, 0, 'EX', LOGIN_WINDOW_SECONDS, 'NX');
      attempts = await redis.incr(key);
    } catch (err) {
      redisFailures.inc({ purpose: 'login_limit' });
      logger.warn({ err }, 'login attempts are not limited because redis failed');
      return;
    }
    if (attempts <= LOGIN_ATTEMPTS) return;
    throw new RelayError('rate_limited', {
      message: 'Too many attempts to sign in. Try again in a few minutes.',
      headers: { 'retry-after': String(LOGIN_WINDOW_SECONDS) },
    });
  }
}

function fingerprint(admin: Admin): string {
  return createHash('sha256').update(admin.passwordHash).digest('base64url').slice(0, 16);
}
