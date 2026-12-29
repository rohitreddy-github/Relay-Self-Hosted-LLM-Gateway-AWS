import { formatMoney } from '../lib/format.js';

/** Spending as a bar towards the budget, or only as a number if there is none. */
export function Budget({ spent, budget }: { spent: number; budget: number | null }) {
  if (budget === null) return <span className="font-mono">{formatMoney(spent)}</span>;
  const share = Math.min(1, spent / budget);
  const color = share >= 1 ? 'var(--bad)' : share >= 0.8 ? 'var(--warn)' : 'var(--good)';
  return (
    <div className="grid min-w-32 gap-1">
      <span className="font-mono whitespace-nowrap">
        {formatMoney(spent)} <span className="text-dim">of {formatMoney(budget)}</span>
      </span>
      <span className="h-1.5 overflow-hidden rounded-full bg-raised">
        <span
          className="block h-full rounded-full"
          style={{ width: `${share * 100}%`, background: color }}
        />
      </span>
    </div>
  );
}
