import type { CircuitState, RequestView } from '@relay/shared';
import { Badge, type Tone } from './ui.js';

export const CIRCUITS: Record<CircuitState, { label: string; tone: Tone; color: string }> = {
  closed: { label: 'Healthy', tone: 'good', color: 'var(--good)' },
  half_open: { label: 'Testing', tone: 'warn', color: 'var(--warn)' },
  open: { label: 'Paused', tone: 'bad', color: 'var(--bad)' },
};

export function CircuitBadge({ state }: { state: CircuitState }) {
  const { label, tone } = CIRCUITS[state];
  return <Badge tone={tone}>{label}</Badge>;
}

export function CacheBadge({ cache }: { cache: RequestView['cache'] }) {
  if (cache === 'none') return <span className="text-dim">–</span>;
  return <Badge tone="good">{cache}</Badge>;
}

export function StatusBadge({ status, errorCode }: Pick<RequestView, 'status' | 'errorCode'>) {
  if (status === 'ok') return <Badge>ok</Badge>;
  return <Badge tone={status === 'error' ? 'bad' : 'warn'}>{errorCode ?? status}</Badge>;
}
