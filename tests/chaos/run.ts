/**
 * Sends a steady stream of requests while one of two providers fails in different ways, and
 * checks that clients hardly notice. Run it with `pnpm test:chaos`. It takes about 4 minutes.
 */
import type { ProviderHealth, UsageSummary } from '@relay/shared';
import { percentile, table, today, writeReport } from '../lib/report.ts';
import {
  Admin,
  controlMock,
  describeMachine,
  GATEWAY_URL,
  resetMock,
  sleep,
  startStack,
  waitFor,
} from '../lib/stack.ts';
import { clock, timeline } from '../lib/timeline.ts';

const RATE = 20;
const SECONDS = 180;
const MAX_ERROR_RATE = 0.01;
/**
 * The default is 15 seconds, and the pause doubles with every failed trial. The outage would then
 * end while the circuit is still open, and the run would end before the recovery.
 */
const CIRCUIT_OPEN_MS = 5000;

const PHASES = [
  { second: 30, label: '60% errors', scenario: { fail_rate: 0.6 } },
  { second: 60, label: 'Down', scenario: { fail_rate: 0, down: true } },
  { second: 105, label: 'Back', scenario: { down: false } },
  { second: 135, label: 'First token after 6 s', scenario: { ttft_ms: 6000 } },
];

interface Outcome {
  startedAt: number;
  latencyMs: number;
  provider: string | null;
  attempts: number;
  error: string | null;
}

const outcomes: Outcome[] = [];

async function send(index: number, key: string, start: number): Promise<void> {
  const began = performance.now();
  const outcome: Outcome = {
    startedAt: began - start,
    latencyMs: 0,
    provider: null,
    attempts: 0,
    error: null,
  };
  try {
    const response = await fetch(`${GATEWAY_URL}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: 'relay/fast',
        // Every second request is streamed. The seed keeps the caches out of the way.
        stream: index % 2 === 0,
        seed: index,
        max_tokens: 20,
        messages: [{ role: 'user', content: `Question ${index}` }],
      }),
    });
    outcome.provider = response.headers.get('x-relay-provider');
    outcome.attempts = Number(response.headers.get('x-relay-attempts') ?? 0);
    const text = await response.text();
    if (!response.ok) outcome.error = `HTTP ${response.status}`;
    else if (index % 2 === 0 && !text.trimEnd().endsWith('data: [DONE]')) {
      outcome.error = 'incomplete answer';
    }
  } catch (error) {
    outcome.error = error instanceof Error ? error.message : String(error);
  }
  outcome.latencyMs = performance.now() - began;
  outcomes.push(outcome);
}

await startStack({ CIRCUIT_OPEN_MS: String(CIRCUIT_OPEN_MS) });
const admin = await Admin.signIn();
const { teamId, keyId, secret } = await admin.createTeamKey(`chaos-${Date.now()}`);
const startedAt = new Date();
const start = performance.now();
const elapsed = () => performance.now() - start;

const schedule = PHASES.map(async ({ second, label, scenario }) => {
  await sleep(second * 1000 - elapsed());
  await controlMock('mock-a', scenario);
  console.log(`${clock(second)} mock-a: ${label}`);
});

const running: Promise<void>[] = [];
for (let index = 0; index < RATE * SECONDS; index += 1) {
  // Requests start on time, even if earlier ones are still waiting.
  await sleep((index * 1000) / RATE - elapsed());
  running.push(send(index, secret, start));
}
await Promise.all([...running, ...schedule]);
await resetMock('mock-a');

const sent = outcomes.length;
const usage = () => admin.call<UsageSummary>(`/usage/summary?keyId=${keyId}`);
// The log is written in batches.
await waitFor(async () => (await usage()).requests >= sent).catch(() => undefined);
const logged = (await usage()).requests;
const health = await admin.call<ProviderHealth[]>('/health/providers');
const changes = (health.find(({ provider }) => provider === 'mock-a')?.events ?? [])
  .map(({ state, reason, createdAt }) => ({
    state,
    reason,
    second: (Date.parse(createdAt) - startedAt.getTime()) / 1000,
  }))
  .filter(({ second }) => second >= 0)
  .reverse();
await admin.deleteTeam(teamId);
await startStack();

const errors = outcomes.filter(({ error }) => error !== null);
const errorRate = errors.length / sent;
const state = (second: number) =>
  changes.filter((change) => change.second <= second).at(-1)?.state ?? 'closed';
const opened = (from: number, to: number) =>
  changes.some(({ state, second }) => state === 'open' && second >= from && second < to);
const checks = [
  [`Fewer than ${MAX_ERROR_RATE * 100}% of the requests failed`, errorRate < MAX_ERROR_RATE],
  ['The gateway logged every request', logged === sent],
  ['The circuit was closed while mock-a was healthy', state(30) === 'closed'],
  ['It opened while mock-a returned errors', opened(30, 60)],
  ['It stayed open or tested mock-a during the outage', state(105) !== 'closed'],
  [
    'It closed after mock-a had come back',
    changes.some((c) => c.state === 'closed' && c.second >= 105 && c.second < 135),
  ],
  ['It opened again when mock-a became too slow', opened(135, Infinity)],
] as const;
for (const [text, passed] of checks) console.log(`${passed ? 'ok    ' : 'FAILED'} ${text}`);

report();
if (checks.some(([, passed]) => !passed)) process.exitCode = 1;

function report(): void {
  const date = today();
  const perSecond = (matches: (outcome: Outcome) => boolean) => {
    const values = new Array<number>(SECONDS).fill(0);
    for (const outcome of outcomes.filter(matches)) {
      const second = Math.min(SECONDS - 1, Math.floor(outcome.startedAt / 1000));
      values[second] = (values[second] ?? 0) + 1;
    }
    return values;
  };
  const answeredBy = (name: string) => (o: Outcome) => o.error === null && o.provider === name;
  const chart = timeline({
    title: 'Who answered while mock-a was failing',
    yLabel: 'Requests per second, by the second in which they started.',
    series: [
      { name: 'mock-a', color: '#257de0', values: perSecond(answeredBy('mock-a')) },
      { name: 'mock-b', color: '#ee7fac', values: perSecond(answeredBy('mock-b')) },
      { name: 'Failed', color: '#191919', values: perSecond((o) => o.error !== null) },
    ],
    phases: PHASES,
  });

  const bounds = [0, ...PHASES.map(({ second }) => second), SECONDS];
  const rows = ['Healthy', ...PHASES.map(({ label }) => label)].map((label, index) => {
    const from = bounds[index] ?? 0;
    const to = bounds[index + 1] ?? SECONDS;
    const part = outcomes.filter((o) => o.startedAt >= from * 1000 && o.startedAt < to * 1000);
    const latencies = part.filter((o) => o.error === null).map((o) => o.latencyMs);
    return [
      `${clock(from)} to ${clock(to)}`,
      label,
      part.length,
      part.filter((o) => o.error !== null).length,
      part.filter(answeredBy('mock-a')).length,
      part.filter(answeredBy('mock-b')).length,
      part.filter((o) => o.attempts > 1).length,
      `${Math.round(percentile(latencies, 0.5))} ms`,
      `${Math.round(percentile(latencies, 0.95))} ms`,
    ];
  });
  const kinds = [...new Set(errors.map(({ error }) => error))];

  writeReport(`chaos-${date}.svg`, chart);
  writeReport(
    `chaos-${date}.md`,
    `# Provider failures, ${date}

Environment: ${describeMachine()}, gateway and mock providers in Docker Compose. No real provider was involved.

![Requests per second by provider](./chaos-${date}.svg)

## Result

${sent} requests were sent, ${RATE} per second for ${SECONDS / 60} minutes, to the route \`relay/fast\`. It prefers \`mock-a\` and falls back to \`mock-b\`. **${errors.length} requests failed (${(errorRate * 100).toFixed(2)}%).** The gateway logged ${logged} requests.${kinds.length ? ` Errors: ${kinds.join(', ')}.` : ''}

${table(['Time', 'State of mock-a', 'Requests', 'Failed', 'By mock-a', 'By mock-b', 'More than one attempt', 'p50', 'p95'], rows)}

The times are measured by the client and include the whole answer of 20 tokens.

## Checks

${checks.map(([text, passed]) => `- ${passed ? 'Passed' : '**Failed**'}: ${text}.`).join('\n')}

## Circuit of mock-a

${table(
  ['Time', 'Changed to', 'Reason'],
  changes.map(({ second, state, reason }) => [clock(second), `\`${state}\``, reason]),
)}

## Method

- Half of the requests were streamed. All of them bypassed the caches, so every one needed a provider.
- Requests started on schedule, no matter how long the earlier ones took.
- \`CIRCUIT_OPEN_MS\` was ${CIRCUIT_OPEN_MS} instead of the default 15000. The pause doubles with every failed trial, so with the default the run would end before the recovery.
- Answers that break off in the middle cannot be repeated with another provider. This run does not cause any. See [docs/routing.md](../docs/routing.md).
`,
  );
}
