/** Access to the local Docker Compose stack for end-to-end, chaos and load tests. */
import { spawnSync } from 'node:child_process';
import { cpus } from 'node:os';
import type { CreatedKey, KeyInput, TeamView } from '@relay/shared';

export const GATEWAY_URL = 'http://127.0.0.1:8080';
export const DASHBOARD_URL = 'http://127.0.0.1:5173';
export const ADMIN = { email: 'admin@relay.local', password: 'relay-dev-password' };
export const MOCK_URLS = { 'mock-a': 'http://127.0.0.1:4001', 'mock-b': 'http://127.0.0.1:4002' };
type MockName = keyof typeof MOCK_URLS;

/** Runs `docker compose`, with extra settings for the containers it creates. */
export function compose(args: string[], env: Record<string, string> = {}): string {
  const result = spawnSync('docker', ['compose', ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) {
    throw new Error(`docker compose ${args.join(' ')} failed:\n${result.stderr}`);
  }
  return result.stdout;
}

/** Starts the stack, or the parts of it that are missing, and waits until it answers. */
export async function startStack(env?: Record<string, string>): Promise<void> {
  compose(['up', '--detach', 'gateway', 'dashboard', 'mock-a', 'mock-b'], env);
  await waitFor(async () => (await fetch(`${GATEWAY_URL}/readyz`)).ok, 90_000);
  await Promise.all([resetMock('mock-a'), resetMock('mock-b')]);
}

/** The tests sign in more often than the limit of 10 times in 15 minutes allows. */
export function forgetSignIns(): void {
  const redis = ['exec', '--no-TTY', 'redis', 'redis-cli'];
  const counters = compose([...redis, '--scan', '--pattern', 'login:*'])
    .split('\n')
    .filter(Boolean);
  if (counters.length > 0) compose([...redis, 'del', ...counters]);
}

export async function waitFor(check: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check().catch(() => false))) {
    if (Date.now() > deadline) throw new Error(`Gave up waiting after ${timeoutMs} ms`);
    await sleep(250);
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

async function post(url: string, body: unknown): Promise<void> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${url} answered with HTTP ${response.status}`);
}

/** Changes how a mock provider behaves, for example `{ down: true }`. */
export const controlMock = (name: MockName, scenario: Record<string, unknown>) =>
  post(`${MOCK_URLS[name]}/__control`, scenario);
export const resetMock = (name: MockName) => post(`${MOCK_URLS[name]}/__reset`, {});

/** A signed-in client of the admin API. */
export class Admin {
  readonly #cookie: string;

  private constructor(cookie: string) {
    this.#cookie = cookie;
  }

  static async signIn(): Promise<Admin> {
    forgetSignIns();
    const response = await fetch(`${GATEWAY_URL}/admin/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-relay-admin': '1' },
      body: JSON.stringify(ADMIN),
    });
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    if (!cookie) throw new Error(`Signing in failed with HTTP ${response.status}`);
    return new Admin(cookie);
  }

  async call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const response = await fetch(`${GATEWAY_URL}/admin${path}`, {
      method,
      headers: {
        cookie: this.#cookie,
        'x-relay-admin': '1',
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status} ${text}`);
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** Creates a team with one key, so that a test starts with empty caches and clean numbers. */
  async createTeamKey(name: string, input: Partial<KeyInput> = {}) {
    const team = await this.call<TeamView>('/teams', 'POST', { name });
    const { secret, key } = await this.call<CreatedKey>('/keys', 'POST', {
      teamId: team.id,
      name,
      ...input,
    });
    return { teamId: team.id, keyId: key.id, secret };
  }

  /** Revokes the keys of a team and deletes it. Its requests stay in the log. */
  async deleteTeam(teamId: string): Promise<void> {
    const keys = await this.call<{ id: string; teamId: string; status: string }[]>('/keys');
    for (const key of keys) {
      if (key.teamId === teamId && key.status === 'active') {
        await this.call(`/keys/${key.id}/revoke`, 'POST');
      }
    }
    await this.call(`/cache?namespace=${teamId}`, 'DELETE');
    await this.call(`/teams/${teamId}`, 'DELETE');
  }
}

export const describeMachine = () =>
  `local, ${cpus()[0]?.model.trim() ?? 'unknown processor'}, ${process.platform === 'win32' ? 'Windows' : process.platform}`;
