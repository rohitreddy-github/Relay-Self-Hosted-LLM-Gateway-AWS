import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useId } from 'react';
import type { ChartRow } from '../lib/usage.js';
import { Table } from './ui.js';

export interface Series {
  key: string;
  label: string;
  color: string;
}

interface StackedBarsProps {
  rows: ChartRow[];
  series: Series[];
  interval: 'minute' | 'hour' | 'day';
  format: (value: number) => string;
  /** One sentence with the main result, for people who cannot see the chart. */
  summary: string;
}

const HEIGHT = 220;

function formatTick(iso: string, interval: StackedBarsProps['interval']): string {
  const date = new Date(iso);
  // Days are counted in UTC, like budgets.
  if (interval === 'day') {
    return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  }
  return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

export function StackedBars({ rows, series, interval, format, summary }: StackedBarsProps) {
  const id = useId();
  return (
    <figure className="grid gap-3 p-4" aria-labelledby={id}>
      <figcaption id={id} className="sr-only">
        {summary}
      </figcaption>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-dim">
        {series.map(({ key, label, color }) => (
          <li key={key} className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm" style={{ background: color }} />
            {label}
          </li>
        ))}
      </ul>
      <div style={{ height: HEIGHT }} aria-hidden>
        <ResponsiveContainer>
          <BarChart
            accessibilityLayer={false}
            data={rows}
            margin={{ top: 4, right: 0, bottom: 0, left: 0 }}
            maxBarSize={24}
          >
            <CartesianGrid vertical={false} stroke="var(--line)" />
            <XAxis
              dataKey="time"
              tickFormatter={(time: string) => formatTick(time, interval)}
              tick={{ fill: 'var(--dim)', fontSize: 12 }}
              tickLine={false}
              axisLine={{ stroke: 'var(--line)' }}
              minTickGap={28}
            />
            <YAxis
              width={64}
              tickFormatter={format}
              tick={{ fill: 'var(--dim)', fontSize: 12 }}
              tickLine={false}
              axisLine={false}
              allowDecimals={false}
            />
            <Tooltip
              cursor={{ fill: 'var(--line)' }}
              isAnimationActive={false}
              content={({ active, payload }) => {
                const row = payload[0]?.payload as ChartRow | undefined;
                if (!active || !row) return null;
                return (
                  <div className="rounded border border-line bg-raised px-3 py-2">
                    <p className="text-dim">{formatTick(row.time, interval)}</p>
                    {series.map(({ key, label, color }) => (
                      <p key={key} className="flex items-center gap-2">
                        <span className="size-2.5 rounded-sm" style={{ background: color }} />
                        <span className="flex-1 pr-4">{label}</span>
                        <span className="font-mono">{format(Number(row[key] ?? 0))}</span>
                      </p>
                    ))}
                  </div>
                );
              }}
            />
            {series.map(({ key, label, color }) => (
              <Bar
                key={key}
                dataKey={key}
                name={label}
                stackId="all"
                fill={color}
                stroke="var(--panel)"
                strokeWidth={1}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <details>
        <summary className="w-fit cursor-pointer text-dim hover:text-text">Show as table</summary>
        <div className="mt-2 max-h-64 overflow-y-auto">
          <Table head={['Time', ...series.map(({ label }) => label)]}>
            {rows.map((row) => (
              <tr key={row.time}>
                <td>{formatTick(row.time, interval)}</td>
                {series.map(({ key }) => (
                  <td key={key} className="font-mono">
                    {format(Number(row[key] ?? 0))}
                  </td>
                ))}
              </tr>
            ))}
          </Table>
        </div>
      </details>
    </figure>
  );
}

export interface Share {
  label: string;
  value: number;
  color: string;
  note?: string;
}

/** Shows how a total is divided, as one wide bar with its legend below. */
export function ShareBar({ shares, total }: { shares: Share[]; total: number }) {
  const visible = shares.filter((share) => share.value > 0);
  return (
    <div className="grid gap-4 p-4">
      <div className="flex h-12 gap-0.5 overflow-hidden rounded" aria-hidden>
        {visible.map(({ label, value, color }) => (
          <div
            key={label}
            title={`${label}: ${value}`}
            className="min-w-1 transition-[flex-grow] duration-500"
            style={{ flexGrow: value, flexBasis: 0, background: color }}
          />
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-8 gap-y-3">
        {visible.map(({ label, value, color, note }) => (
          <li key={label} className="grid grid-cols-[auto_1fr] gap-x-2">
            <span className="mt-1.5 size-2.5 rounded-sm" style={{ background: color }} />
            <span className="text-dim">{label}</span>
            <span className="col-start-2 font-mono text-lg leading-tight">
              {((value / total) * 100).toFixed(value === total ? 0 : 1)}%
            </span>
            {note && <span className="col-start-2 text-dim">{note}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
