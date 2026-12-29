import type {
  AdminUser,
  CreatedKey,
  KeyView,
  PreviewTarget,
  ProviderTestResult,
  ProviderView,
  RouteView,
  TeamView,
} from '@relay/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { providers } from '../db/schema.js';
import { createRealDb, createRealRedis } from '../testing/real-services.js';
import { startTestGateway, TEST_ADMIN, type TestGateway } from '../testing/gateway.js';

let gateway: TestGateway;
let cookie: string;
beforeAll(async () => {
  gateway = await startTestGateway({ createDb: createRealDb, createRedis: createRealRedis });
  cookie = cookieOf(await login());
});
afterAll(() => gateway.close());
beforeEach(() => gateway.redis.del('login:127.0.0.1'));

interface CallOptions {
  headers?: Record<string, string>;
}
const call = (method: string, path: string, body?: unknown, { headers }: CallOptions = {}) =>
  fetch(`${gateway.url}/admin${path}`, {
    method,
    headers: {
      cookie,
      'x-relay-admin': '1',
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
const login = (credentials = TEST_ADMIN) => call('POST', '/auth/login', credentials);
const cookieOf = (response: Response) =>
  response.headers.getSetCookie()[0]?.split(';')[0] ?? expect.fail('no cookie');
async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const { status: actual, ...rest } = await response.then(async (r) => ({
    status: r.status,
    text: await r.text(),
  }));
  expect(actual, rest.text).toBe(status);
  return (rest.text ? JSON.parse(rest.text) : undefined) as T;
}
const problem = async (response: Promise<Response>) => {
  const { error } = (await (await response).json()) as { error: { code: string; message: string } };
  return [(await response).status, error.code];
};
const chat = (key: string, model = 'relay/fast') =>
  fetch(`${gateway.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    // A seed keeps the request out of the caches.
    body: JSON.stringify({ model, seed: 1, messages: [{ role: 'user', content: 'Hi' }] }),
  });

describe('sessions', () => {
  it('sign in with a cookie that scripts and other sites cannot use', async () => {
    const response = await login();
    expect(await response.json()).toMatchObject({ email: TEST_ADMIN.email });
    const [header] = response.headers.getSetCookie();
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Strict');
    expect(header).toContain('Path=/admin');
    const me = await ok<AdminUser>(
      call('GET', '/me', undefined, { headers: { cookie: cookieOf(response) } }),
    );
    expect(me.lastLoginAt).not.toBeNull();
  });

  it.each([
    ['a wrong password', { ...TEST_ADMIN, password: 'wrong' }],
    ['an unknown address', { ...TEST_ADMIN, email: 'x@example.com' }],
  ])('refuse %s', async (_name, credentials) => {
    expect(await problem(login(credentials))).toEqual([401, 'not_signed_in']);
  });

  it('allow 10 attempts per address in 15 minutes', async () => {
    const wrong = { ...TEST_ADMIN, password: 'wrong' };
    for (let i = 0; i < 10; i += 1) expect((await login(wrong)).status).toBe(401);
    const blocked = await login();
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('900');
    expect(await gateway.redis.ttl('login:127.0.0.1')).toBeGreaterThan(0);
  });

  it.each(['/me', '/teams', '/keys', '/providers', '/routes'])(
    'are required for %s',
    async (path) => {
      for (const value of ['', 'relay_session=abc', `${cookie}x`]) {
        const response = call('GET', path, undefined, { headers: { cookie: value } });
        expect(await problem(response)).toEqual([401, 'not_signed_in']);
      }
    },
  );

  it('need the CSRF header for changes', async () => {
    for (const path of ['/teams', '/auth/login']) {
      const response = call('POST', path, { name: 'x' }, { headers: { 'x-relay-admin': '' } });
      expect(await problem(response)).toEqual([403, 'forbidden']);
    }
  });

  it('end elsewhere when the password changes', async () => {
    const other = cookieOf(await login());
    const next = 'another long password';
    const change = (currentPassword: string, newPassword: string) =>
      call('POST', '/me/password', { currentPassword, newPassword });
    expect(await problem(change('wrong', next))).toEqual([403, 'forbidden']);
    expect(await problem(change(TEST_ADMIN.password, 'short'))).toEqual([400, 'invalid_request']);

    const changed = await change(TEST_ADMIN.password, next);
    expect(changed.status).toBe(204);
    const old = call('GET', '/me', undefined, { headers: { cookie: other } });
    expect(await problem(old)).toEqual([401, 'not_signed_in']);
    cookie = cookieOf(changed);
    await ok(call('GET', '/me'));
    expect((await login()).status).toBe(401);
    expect((await login({ ...TEST_ADMIN, password: next })).status).toBe(200);
  });

  it('are deleted by signing out', async () => {
    const response = await call('POST', '/auth/logout');
    expect(response.status).toBe(204);
    expect(response.headers.getSetCookie()[0]).toMatch(
      /^relay_session=;.*Expires=Thu, 01 Jan 1970/,
    );
  });
});

describe('teams and keys', () => {
  it('go through their whole life', async () => {
    const team = await ok<TeamView>(call('POST', '/teams', { name: 'sales', rpmLimit: 5 }), 201);
    expect(team).toMatchObject({ name: 'sales', rpmLimit: 5, tpmLimit: null, activeKeys: 0 });
    expect(await problem(call('POST', '/teams', { name: 'sales' }))).toEqual([409, 'conflict']);

    const { secret, key } = await ok<CreatedKey>(
      call('POST', '/keys', { teamId: team.id, name: 'crm', allowedRoutes: ['relay/fast'] }),
      201,
    );
    expect(secret.startsWith(key.prefix)).toBe(true);
    expect(key).toMatchObject({ teamName: 'sales', piiMode: 'mask', cacheMode: 'semantic' });
    const listed = await (await call('GET', '/keys')).text();
    expect(listed).toContain(key.prefix);
    expect(listed).not.toContain(secret);
    expect(listed).not.toContain('keyHash');

    expect((await chat(secret)).status).toBe(200);
    expect((await chat(secret, 'relay/cheap')).status).toBe(403);
    const { teamId: _teamId, ...settings } = key;
    const updated = await ok<KeyView>(
      call('PUT', `/keys/${key.id}`, { ...settings, name: 'crm 2', allowedRoutes: [] }),
    );
    expect(updated.name).toBe('crm 2');
    await vi.waitFor(async () => expect((await chat(secret, 'relay/cheap')).status).toBe(200));

    // The team's limit applies to its keys right away.
    await ok(call('PUT', `/teams/${team.id}`, { name: 'sales', rpmLimit: 1 }));
    await vi.waitFor(async () => expect((await chat(secret)).status).toBe(429));

    expect(await problem(call('DELETE', `/teams/${team.id}`))).toEqual([409, 'conflict']);
    const revoked = await ok<KeyView>(call('POST', `/keys/${key.id}/revoke`));
    expect(revoked.status).toBe('revoked');
    expect(await ok<KeyView>(call('POST', `/keys/${key.id}/revoke`))).toEqual(revoked);
    await vi.waitFor(async () => expect((await chat(secret)).status).toBe(401));
    expect(await problem(call('PUT', `/keys/${key.id}`, settings))).toEqual([404, 'not_found']);
    await ok(call('DELETE', `/teams/${team.id}`), 204);
    expect(await problem(call('DELETE', `/teams/${team.id}`))).toEqual([404, 'not_found']);
  });

  it.each([
    ['/teams', { name: '' }],
    ['/teams', { name: 'x', rpmLimit: 0 }],
    ['/keys', { teamId: 'x', name: 'x' }],
    ['/keys', { teamId: '019b0000-0000-7000-8000-000000000000', name: 'x' }],
  ])('refuse %s with %j', async (path, body) => {
    expect(await problem(call('POST', path, body))).toEqual([400, 'invalid_request']);
  });
});

describe('providers and routes', () => {
  const list = async () => ok<ProviderView[]>(call('GET', '/providers'));
  const byName = async (name: string) =>
    (await list()).find((provider) => provider.name === name) ?? expect.fail(name);

  it('never show the name of a secret, only whether it is present', async () => {
    const input = { kind: 'openai_compatible', baseUrl: 'https://api.example.com/v1' };
    const create = (name: string, apiKeyRef: string | null) =>
      ok<ProviderView>(call('POST', '/providers', { ...input, name, apiKeyRef }), 201);
    expect((await create('with-key', 'PRESENT_API_KEY')).secretPresent).toBe(true);
    expect((await create('without-key', 'MISSING_API_KEY')).secretPresent).toBe(false);
    expect((await create('needs-none', null)).secretPresent).toBeNull();
    expect(await (await call('GET', '/providers')).text()).not.toContain('_API_KEY');

    const { id } = await byName('with-key');
    const update = { ...input, name: 'with-key', enabled: false };
    const updated = await ok<ProviderView>(call('PUT', `/providers/${id}`, update));
    expect(updated).toMatchObject({ enabled: false, secretPresent: true });
    const refused = call('PUT', `/providers/${id}`, { ...update, apiKeyRef: 'SESSION_SECRET' });
    expect(await problem(refused)).toEqual([400, 'invalid_request']);
    for (const name of ['with-key', 'without-key', 'needs-none']) {
      await ok(call('DELETE', `/providers/${(await byName(name)).id}`), 204);
    }
  });

  it('can be tested', async () => {
    const { id } = await byName('mock-a');
    const test = () => ok<ProviderTestResult>(call('POST', `/providers/${id}/test`));
    expect(await test()).toMatchObject({ ok: true, model: 'mock-model', error: null });
    await gateway.control('mock-a', { status: 401 });
    const failed = await test();
    expect(failed.ok).toBe(false);
    expect(failed.error).toBeTruthy();
    await gateway.reset();
    const openai = await byName('openai');
    const noModel = call('POST', `/providers/${openai.id}/test`);
    expect(await problem(noModel)).toEqual([400, 'invalid_request']);
  });

  it('apply changes to requests at once', async () => {
    const provider = await byName('mock-b');
    const withModel = await ok<ProviderView>(
      call('POST', `/providers/${provider.id}/models`, { upstreamModel: 'big' }),
      201,
    );
    const model = withModel.models.find((item) => item.upstreamModel === 'big')!;
    const targets = [{ modelId: model.id }];
    const route = await ok<RouteView>(
      call('POST', '/routes', { alias: 'relay/big', targets }),
      201,
    );
    expect(route.targets).toMatchObject([{ provider: 'mock-b', upstreamModel: 'big', weight: 1 }]);
    const upstream = async () =>
      (await chat(gateway.keys.web!, 'relay/big')).headers.get('x-relay-upstream-model');
    expect(await upstream()).toBe('big');

    const duplicate = call('POST', '/routes', { alias: 'relay/big' });
    expect(await problem(duplicate)).toEqual([409, 'conflict']);
    const twice = call('PUT', `/routes/${route.id}`, { targets: [...targets, ...targets] });
    expect(await problem(twice)).toEqual([400, 'invalid_request']);

    const changed = { upstreamModel: 'bigger', inputPriceMicroPerMtok: 1_000_000 };
    await ok(call('PUT', `/models/${model.id}`, changed));
    const [target] = await ok<PreviewTarget[]>(
      call('POST', `/routes/${route.id}/preview`, { promptTokens: 1000, completionTokens: 1 }),
    );
    expect(target).toEqual({
      provider: 'mock-b',
      upstreamModel: 'bigger',
      estimatedCostMicro: 1000,
      averageTtftMs: null,
      circuit: 'closed',
      available: true,
    });

    await ok(call('DELETE', `/models/${model.id}`), 204);
    expect((await chat(gateway.keys.web!, 'relay/big')).status).toBe(503);
    await ok(call('DELETE', `/routes/${route.id}`), 204);
    expect((await chat(gateway.keys.web!, 'relay/big')).status).toBe(404);
  });

  it('reach other instances through Redis', async () => {
    const [row] = await gateway.db.select().from(providers).where(eq(providers.name, 'mock-a'));
    expect(gateway.registry.resolve('mock-a/mock-model')).toBeDefined();
    const messages: string[] = [];
    const subscriber = gateway.redis.duplicate();
    await subscriber.subscribe('config:changed');
    subscriber.on('message', (channel) => messages.push(channel));
    const { id, apiKeyRef: _ref, createdAt: _createdAt, ...settings } = row!;
    await ok(call('PUT', `/providers/${id}`, { ...settings, enabled: false }));
    expect(gateway.registry.resolve('mock-a/mock-model')).toBeUndefined();
    await vi.waitFor(() => expect(messages).toEqual(['config:changed']));
    await ok(call('PUT', `/providers/${id}`, settings));
    subscriber.disconnect();
  });
});
