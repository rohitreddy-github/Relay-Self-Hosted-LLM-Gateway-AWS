export interface Series {
  name: string;
  color: string;
  /** Percentages, one per tick of the x axis. */
  values: number[];
}

const WIDTH = 760;
const HEIGHT = 420;
const PLOT = { left: 56, right: 736, top: 84, bottom: 364 };

/** A line chart as SVG, drawn on white so that it is readable in every theme. */
export function lineChart(options: {
  title: string;
  xLabel: string;
  ticks: number[];
  series: Series[];
  marker: { tick: number; label: string };
}): string {
  const { ticks, series, marker } = options;
  const x = (index: number) =>
    round(PLOT.left + (index / (ticks.length - 1)) * (PLOT.right - PLOT.left));
  const y = (percent: number) => round(PLOT.bottom - (percent / 100) * (PLOT.bottom - PLOT.top));

  const grid = [0, 25, 50, 75, 100].map(
    (value) =>
      `<line x1="${PLOT.left}" x2="${PLOT.right}" y1="${y(value)}" y2="${y(value)}" stroke="${value ? '#e7e7e7' : '#c2c2c2'}"/>` +
      `<text x="${PLOT.left - 8}" y="${y(value) + 4}" text-anchor="end">${value}%</text>`,
  );
  const labels = ticks.flatMap((tick, index) =>
    index % 2
      ? []
      : `<text x="${x(index)}" y="${PLOT.bottom + 20}" text-anchor="middle">${tick.toFixed(2)}</text>`,
  );
  const legend = series.map(
    ({ name, color }, index) =>
      `<line x1="${PLOT.left + index * 232}" x2="${PLOT.left + 18 + index * 232}" y1="54" y2="54" stroke="${color}" stroke-width="3"/>` +
      `<text x="${PLOT.left + 24 + index * 232}" y="58">${name}</text>`,
  );
  const lines = series.map(
    ({ color, values }) =>
      `<polyline fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${values
        .map((value, index) => `${x(index)},${y(value)}`)
        .join(' ')}"/>`,
  );
  const chosen = ticks.indexOf(marker.tick);
  const dots = series.map(
    ({ color, values }) =>
      `<circle cx="${x(chosen)}" cy="${y(values[chosen] ?? 0)}" r="5" fill="${color}" stroke="#ffffff" stroke-width="2"/>`,
  );

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" width="${WIDTH}" height="${HEIGHT}" role="img" aria-label="${options.title}" font-family="system-ui, sans-serif" font-size="12" fill="#666666">
<rect width="${WIDTH}" height="${HEIGHT}" fill="#ffffff"/>
<text x="${PLOT.left}" y="28" font-size="16" font-weight="600" fill="#191919">${options.title}</text>
${[...legend, ...grid, ...labels].join('\n')}
<line x1="${x(chosen)}" x2="${x(chosen)}" y1="${PLOT.top}" y2="${PLOT.bottom}" stroke="#666666" stroke-width="1.5" stroke-dasharray="6 4"/>
<text x="${x(chosen) + 8}" y="${PLOT.top + 4}" fill="#191919">${marker.label}</text>
${[...lines, ...dots].join('\n')}
<text x="${(PLOT.left + PLOT.right) / 2}" y="${HEIGHT - 12}" text-anchor="middle">${options.xLabel}</text>
</svg>
`;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}
