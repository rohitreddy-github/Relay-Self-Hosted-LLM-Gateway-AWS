import type { ProviderView, Timeseries } from '@relay/shared';

export const RANGES = {
  hour: { label: 'Last hour', ms: 3_600_000, interval: 'minute' },
  day: { label: 'Last 24 hours', ms: 86_400_000, interval: 'hour' },
  week: { label: 'Last 7 days', ms: 7 * 86_400_000, interval: 'day' },
  month: { label: 'Last 30 days', ms: 30 * 86_400_000, interval: 'day' },
} as const;
export type RangeName = keyof typeof RANGES;
export const isRange = (value: string | null): value is RangeName =>
  value !== null && value in RANGES;

/** Computed at the time of each request, so that a page that stays open keeps up. */
export function toParams(range: RangeName, now = Date.now()) {
  return {
    from: new Date(now - RANGES[range].ms).toISOString(),
    to: new Date(now).toISOString(),
  };
}

export interface ChartRow {
  time: string;
  [group: string]: number | string;
}

const STEP_MS = { minute: 60_000, hour: 3_600_000, day: 86_400_000 };

/** One row per interval, with zeros where nothing happened. */
export function toRows({ from, to, interval, points }: Timeseries, groups: string[]): ChartRow[] {
  const step = STEP_MS[interval];
  const rows = new Map<number, ChartRow>();
  for (let time = Math.floor(Date.parse(from) / step) * step; time < Date.parse(to); time += step) {
    rows.set(time, {
      time: new Date(time).toISOString(),
      ...Object.fromEntries(groups.map((group) => [group, 0])),
    });
  }
  for (const { time, group, value } of points) {
    const row = rows.get(Date.parse(time));
    if (row) row[group] = value;
  }
  return [...rows.values()];
}

export function totalsByGroup({ points }: Timeseries): Map<string, number> {
  const totals = new Map<string, number>();
  for (const { group, value } of points) totals.set(group, (totals.get(group) ?? 0) + value);
  return totals;
}

const CATEGORY_COLORS = [
  'var(--cat-1)',
  'var(--cat-2)',
  'var(--cat-3)',
  'var(--cat-4)',
  'var(--cat-5)',
];
export const OTHER_COLOR = 'var(--neutral)';

/**
 * Gives each provider a colour that stays the same on all charts and in all ranges. Providers
 * with models come first, because only they can get traffic.
 */
export function providerColors(providers: ProviderView[]): (name: string) => string {
  const names = providers
    .toSorted((a, b) => Number(b.models.length > 0) - Number(a.models.length > 0))
    .map((provider) => provider.name);
  return (name) => CATEGORY_COLORS[names.indexOf(name)] ?? OTHER_COLOR;
}
