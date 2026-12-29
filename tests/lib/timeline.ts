export interface TimelineSeries {
  name: string;
  color: string;
  /** One value per second. */
  values: number[];
}

const WIDTH = 900;
const HEIGHT = 400;
const PLOT = { left: 48, right: 884, top: 112, bottom: 344 };

/** Stacked bars per second as SVG, drawn on white so that they are readable in every theme. */
export function timeline(options: {
  title: string;
  yLabel: string;
  series: TimelineSeries[];
  /** What happens from a second on. */
  phases: { second: number; label: string }[];
}): string {
  const { title, yLabel, series, phases } = options;
  const seconds = Math.max(...series.map(({ values }) => values.length));
  const totals = Array.from({ length: seconds }, (_, second) =>
    series.reduce((sum, { values }) => sum + (values[second] ?? 0), 0),
  );
  const top = Math.ceil(Math.max(...totals, 1) / 5) * 5;
  const x = (second: number) => round(PLOT.left + (second / seconds) * (PLOT.right - PLOT.left));
  const y = (value: number) => round(PLOT.bottom - (value / top) * (PLOT.bottom - PLOT.top));

  const grid = Array.from({ length: 6 }, (_, index) => (index * top) / 5).map(
    (value) =>
      `<line x1="${PLOT.left}" x2="${PLOT.right}" y1="${y(value)}" y2="${y(value)}" stroke="${value ? '#e7e7e7' : '#c2c2c2'}"/>` +
      `<text x="${PLOT.left - 8}" y="${y(value) + 4}" text-anchor="end">${value}</text>`,
  );
  const labels = Array.from({ length: Math.floor(seconds / 30) + 1 }, (_, index) => index * 30).map(
    (second) =>
      `<text x="${x(second)}" y="${PLOT.bottom + 20}" text-anchor="middle">${clock(second)}</text>`,
  );
  const legend = series.map(
    ({ name, color }, index) =>
      `<rect x="${PLOT.left + index * 130}" y="46" width="12" height="12" rx="2" fill="${color}"/>` +
      `<text x="${PLOT.left + 18 + index * 130}" y="56">${name}</text>`,
  );
  const base = new Array<number>(seconds).fill(0);
  const bars = series.map(({ color, values }) => {
    const path = values.map((value, second) => {
      const from = base[second] ?? 0;
      base[second] = from + value;
      if (value === 0) return '';
      // A small gap between the seconds.
      return `M${x(second)} ${y(from)}V${y(from + value)}H${round(x(second + 1) - 0.8)}V${y(from)}Z`;
    });
    return `<path fill="${color}" d="${path.join('')}"/>`;
  });
  const marks = phases.map(
    ({ second, label }) =>
      `<line x1="${x(second)}" x2="${x(second)}" y1="${PLOT.top - 24}" y2="${PLOT.bottom}" stroke="#191919" stroke-dasharray="4 3"/>` +
      `<text x="${x(second) + 5}" y="${PLOT.top - 14}" fill="#191919">${label}</text>`,
  );

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" width="${WIDTH}" height="${HEIGHT}" role="img" aria-label="${title}" font-family="system-ui, sans-serif" font-size="12" fill="#666666">
<rect width="${WIDTH}" height="${HEIGHT}" fill="#ffffff"/>
<text x="${PLOT.left}" y="28" font-size="16" font-weight="600" fill="#191919">${title}</text>
${[...legend, ...grid, ...labels, ...bars, ...marks].join('\n')}
<text x="${(PLOT.left + PLOT.right) / 2}" y="${HEIGHT - 14}" text-anchor="middle">Time since the start. ${yLabel}</text>
</svg>
`;
}

export const clock = (second: number) =>
  `${Math.floor(second / 60)}:${String(Math.floor(second % 60)).padStart(2, '0')}`;

const round = (value: number) => Math.round(value * 10) / 10;
