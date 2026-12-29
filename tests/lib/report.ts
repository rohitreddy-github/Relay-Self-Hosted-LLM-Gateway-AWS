import { mkdirSync, writeFileSync } from 'node:fs';

export const today = () => new Date().toISOString().slice(0, 10);

export function writeReport(name: string, content: string): void {
  mkdirSync('reports', { recursive: true });
  writeFileSync(`reports/${name}`, content);
  console.log(`reports/${name} written`);
}

export function table(head: string[], rows: (string | number)[][]): string {
  return [head, head.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`).join('\n');
}

/** Nearest-rank percentile. */
export function percentile(values: number[], share: number): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] ?? NaN;
}

export const ms = (value: number) => `${value.toFixed(value < 100 ? 1 : 0)} ms`;
export const percent = (part: number, total: number) =>
  total === 0 ? '–' : `${((part / total) * 100).toFixed(1)}%`;
