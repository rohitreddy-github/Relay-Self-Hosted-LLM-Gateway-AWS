import type { RequestView } from '@relay/shared';

export interface Stage {
  label: string;
  startMs: number;
  durationMs: number;
  kind: 'relay' | 'provider' | 'stream';
}

const STAGES = [
  ['auth', 'Check key'],
  ['limits', 'Limits and budgets'],
  ['pii', 'Mask personal data'],
  ['cache', 'Look up caches'],
] as const;

type Timed = Pick<RequestView, 'timings' | 'ttftMs' | 'latencyMs' | 'providerName' | 'cache'>;

/** Places the stages of a request one after the other, as they happened. */
export function toStages({ timings, ttftMs, latencyMs, providerName, cache }: Timed): Stage[] {
  const stages: Stage[] = [];
  let position = 0;
  const add = (label: string, end: number, kind: Stage['kind']) => {
    const durationMs = Math.max(0, end - position);
    stages.push({ label, startMs: position, durationMs, kind });
    position = Math.max(position, end);
  };
  for (const [key, label] of STAGES) {
    const duration = timings[key];
    if (duration !== undefined) add(label, position + duration, 'relay');
  }
  const embed = timings.embed;
  if (embed !== undefined) {
    add('Create embeddings', position + embed, providerName ? 'provider' : 'relay');
  } else if (cache !== 'none') {
    add('Send cached answer', latencyMs, 'stream');
  } else if (ttftMs !== null) {
    add('Wait for first token', ttftMs, 'provider');
    add('Receive answer', latencyMs, 'stream');
  } else if (providerName) {
    add('Wait for providers', latencyMs, 'provider');
  }
  return stages;
}
