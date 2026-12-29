import { formatMs } from '../lib/format.js';
import { toStages } from '../lib/waterfall.js';

const COLORS = { relay: 'var(--cat-3)', provider: 'var(--cat-1)', stream: 'var(--neutral)' };

export function Waterfall({ request }: { request: Parameters<typeof toStages>[0] }) {
  const total = request.latencyMs || 1;
  return (
    <div className="grid gap-1.5">
      <ol className="grid gap-1.5">
        {toStages(request).map(({ label, startMs, durationMs, kind }) => (
          <li key={label} className="grid grid-cols-[9.5rem_1fr_4.5rem] items-center gap-2">
            <span>{label}</span>
            <span className="h-2.5 rounded-sm bg-raised" aria-hidden>
              <span
                className="block h-full min-w-0.5 rounded-sm"
                style={{
                  marginLeft: `min(${(startMs / total) * 100}%, 100% - 2px)`,
                  width: `${(durationMs / total) * 100}%`,
                  background: COLORS[kind],
                }}
              />
            </span>
            <span className="text-right font-mono text-dim">{formatMs(durationMs)}</span>
          </li>
        ))}
      </ol>
      <p className="grid grid-cols-[1fr_4.5rem] border-t border-line pt-1.5 font-medium">
        <span>Total</span>
        <span className="text-right font-mono">{formatMs(request.latencyMs)}</span>
      </p>
    </div>
  );
}
