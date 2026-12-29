import type { ProviderHealth, ProviderView, Timeseries, UsageSummary } from '@relay/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ShareBar, StackedBars, type Share } from '../components/charts.js';
import { CacheBadge, CIRCUITS, StatusBadge } from '../components/status.js';
import { Badge, Empty, Loaded, Page, Panel, Select, Table } from '../components/ui.js';
import { api } from '../lib/api.js';
import { formatCount, formatMoney, formatMs, formatShare, formatTime } from '../lib/format.js';
import { useLive } from '../lib/live.js';
import {
  isRange,
  providerColors,
  RANGES,
  toParams,
  toRows,
  totalsByGroup,
  type RangeName,
} from '../lib/usage.js';

const REFRESH_MS = 10_000;

const CACHE_SERIES = [
  { key: 'exact', label: 'Exact cache', color: 'var(--good)' },
  { key: 'semantic', label: 'Semantic cache', color: 'var(--good-2)' },
  { key: 'none', label: 'Not cached', color: 'var(--neutral)' },
];

function useSeries(range: RangeName, metric: string, groupBy: string, interval?: string) {
  return useQuery({
    queryKey: ['timeseries', range, metric, groupBy, interval],
    queryFn: () =>
      api<Timeseries>('/usage/timeseries', {
        params: {
          ...toParams(range),
          metric,
          groupBy,
          interval: interval ?? RANGES[range].interval,
        },
      }),
    refetchInterval: REFRESH_MS,
    placeholderData: keepPreviousData,
  });
}

export default function Overview() {
  const [params, setParams] = useSearchParams();
  const wanted = params.get('range');
  const range = isRange(wanted) ? wanted : 'day';
  const summary = useQuery({
    queryKey: ['summary', range],
    queryFn: () => api<UsageSummary>('/usage/summary', { params: toParams(range) }),
    refetchInterval: REFRESH_MS,
    placeholderData: keepPreviousData,
  });
  return (
    <Page
      title="Overview"
      actions={
        <Select
          aria-label="Time range"
          className="w-auto"
          value={range}
          onChange={(event) => setParams({ range: event.target.value }, { replace: true })}
        >
          {Object.entries(RANGES).map(([name, { label }]) => (
            <option key={name} value={name}>
              {label}
            </option>
          ))}
        </Select>
      }
    >
      <Loaded query={summary}>
        {(data) =>
          data.requests === 0 ? (
            <Panel title="No requests in this time range">
              <Empty
                action={
                  <Link className="text-good underline underline-offset-4" to="/playground">
                    Open the playground
                  </Link>
                }
              >
                Send a request with one of your keys, and this page shows where the answer came
                from, what it cost and how long it took.
              </Empty>
            </Panel>
          ) : (
            <>
              <Sources summary={data} range={range} />
              <Numbers summary={data} />
              <Charts range={range} />
            </>
          )
        }
      </Loaded>
      <Health />
      <LiveTraffic />
    </Page>
  );
}

function useProviders() {
  return useQuery({
    queryKey: ['providers'],
    queryFn: () => api<ProviderView[]>('/providers'),
  });
}

/** Where answers came from: the first thing to know about a gateway. */
function Sources({ summary, range }: { summary: UsageSummary; range: RangeName }) {
  const requests = useSeries(range, 'requests', 'provider', 'day');
  const errors = useSeries(range, 'errors', 'provider', 'day');
  const providers = useProviders();
  return (
    <Panel title="Where answers came from">
      <Loaded query={requests}>
        {(series) => {
          const failed = errors.data ? totalsByGroup(errors.data) : new Map<string, number>();
          const colorOf = providerColors(providers.data ?? []);
          const shares: Share[] = [
            { label: 'Exact cache', value: summary.cacheHitsExact, color: 'var(--good)' },
            { label: 'Semantic cache', value: summary.cacheHitsSemantic, color: 'var(--good-2)' },
            ...[...totalsByGroup(series)]
              .filter(([name]) => name !== '')
              .map(([name, value]) => ({
                label: name,
                value: value - (failed.get(name) ?? 0),
                color: colorOf(name),
              })),
            { label: 'Rejected', value: summary.rejected, color: 'var(--warn)' },
            { label: 'Failed', value: summary.errors, color: 'var(--bad)' },
          ];
          return <ShareBar shares={shares} total={shares.reduce((sum, s) => sum + s.value, 0)} />;
        }}
      </Loaded>
    </Panel>
  );
}

function Numbers({ summary }: { summary: UsageSummary }) {
  const { requests, cacheHitsExact, cacheHitsSemantic, errors } = summary;
  const items: [label: string, value: ReactNode, note?: string][] = [
    ['Requests', formatCount(requests)],
    ['Cost', formatMoney(summary.costMicro)],
    [
      'Saved by cache',
      <span key="saved" className="text-good">
        {formatMoney(summary.savedMicro)}
      </span>,
    ],
    [
      'Cache hits',
      formatShare(cacheHitsExact + cacheHitsSemantic, requests),
      `${formatShare(cacheHitsExact, requests)} exact, ${formatShare(cacheHitsSemantic, requests)} semantic`,
    ],
    [
      'Failed',
      <span key="failed" className={errors > 0 ? 'text-bad' : ''}>
        {formatShare(errors, requests)}
      </span>,
    ],
    ['Overhead, p95', formatMs(summary.overheadP95Ms), 'time spent in Relay'],
  ];
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-5 px-4 py-3 sm:grid-cols-3 lg:grid-cols-6">
      {items.map(([label, value, note]) => (
        <div key={label} className="flex flex-col">
          <dt className="text-dim">{label}</dt>
          <dd className="font-mono text-2xl tracking-tight">{value}</dd>
          {note && <dd className="text-xs text-dim">{note}</dd>}
        </div>
      ))}
    </dl>
  );
}

function Charts({ range }: { range: RangeName }) {
  const requests = useSeries(range, 'requests', 'cache');
  // A single bar would say little, so costs show at least a week.
  const costRange = range === 'month' ? 'month' : 'week';
  const cost = useSeries(costRange, 'cost', 'provider', 'day');
  const providers = useProviders();
  const { interval } = RANGES[range];
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel title={`Requests per ${interval}`}>
        <Loaded query={requests} rows={6}>
          {(data) => {
            const totals = totalsByGroup(data);
            return (
              <StackedBars
                rows={toRows(
                  data,
                  CACHE_SERIES.map(({ key }) => key),
                )}
                series={CACHE_SERIES}
                interval={data.interval}
                format={formatCount}
                summary={`Requests: ${CACHE_SERIES.map(({ key, label }) => `${label} ${totals.get(key) ?? 0}`).join(', ')}.`}
              />
            );
          }}
        </Loaded>
      </Panel>
      <Panel
        title="Cost per day"
        aside={<span className="text-dim">{RANGES[costRange].label}</span>}
      >
        <Loaded query={cost} rows={6}>
          {(data) => {
            const colorOf = providerColors(providers.data ?? []);
            const totals = [...totalsByGroup(data)].filter(([name]) => name !== '');
            if (totals.length === 0) return <Empty>No provider has been called yet.</Empty>;
            const series = totals.map(([name]) => ({
              key: name,
              label: name,
              color: colorOf(name),
            }));
            return (
              <StackedBars
                rows={toRows(
                  data,
                  series.map(({ key }) => key),
                )}
                series={series}
                interval="day"
                format={formatMoney}
                summary={`Cost: ${totals.map(([name, value]) => `${name} ${formatMoney(value)}`).join(', ')}.`}
              />
            );
          }}
        </Loaded>
      </Panel>
    </div>
  );
}

function Health() {
  const health = useQuery({
    queryKey: ['health'],
    queryFn: () => api<ProviderHealth[]>('/health/providers'),
    refetchInterval: REFRESH_MS,
  });
  return (
    <Panel
      title="Providers"
      aside={
        <Link className="text-dim underline underline-offset-4 hover:text-text" to="/providers">
          Manage providers
        </Link>
      }
    >
      <Loaded query={health} rows={1}>
        {(providers) => {
          const enabled = providers.filter((provider) => provider.enabled);
          if (enabled.length === 0) return <Empty>No provider is enabled.</Empty>;
          return (
            <ul className="flex flex-wrap gap-3 p-4">
              {enabled.map(({ provider, circuit, models }) => {
                const measured = models.flatMap((model) => model.averageTtftMs ?? []);
                const { label, color } = CIRCUITS[circuit];
                return (
                  <li
                    key={provider}
                    className="flex items-center gap-2.5 rounded-full border border-line bg-bg py-1.5 pr-4 pl-3"
                  >
                    <span className="size-2.5 rounded-full" style={{ background: color }} />
                    <span className="font-medium">{provider}</span>
                    <span className="text-dim">{label}</span>
                    <span className="font-mono" title="Average time to the first token">
                      {formatMs(measured.length > 0 ? Math.min(...measured) : null)}
                    </span>
                  </li>
                );
              })}
            </ul>
          );
        }}
      </Loaded>
    </Panel>
  );
}

function LiveTraffic() {
  const queries = useQueryClient();
  const onCircuit = useCallback(() => {
    void queries.invalidateQueries({ queryKey: ['health'] });
    void queries.invalidateQueries({ queryKey: ['providers'] });
  }, [queries]);
  const { requests, connected } = useLive(onCircuit);
  return (
    <Panel
      title="Live traffic"
      aside={
        <Badge tone={connected ? 'good' : 'plain'}>{connected ? 'Connected' : 'Connecting'}</Badge>
      }
    >
      {requests.length === 0 ? (
        <Empty>New requests show up here as soon as they are finished.</Empty>
      ) : (
        <div className="max-h-96 overflow-y-auto">
          <Table
            head={['Time', 'Key', 'Route', 'Answered by', 'Cache', 'Status', 'Duration', 'Cost']}
          >
            {requests.map((request) => (
              <tr key={request.id} className="whitespace-nowrap">
                <td className="font-mono text-dim">{formatTime(request.createdAt)}</td>
                <td className="font-mono">{request.keyPrefix}</td>
                <td>{request.routeAlias || '–'}</td>
                <td>{request.providerName ?? '–'}</td>
                <td>
                  <CacheBadge cache={request.cache} />
                </td>
                <td>
                  <StatusBadge {...request} />
                </td>
                <td className="font-mono">{formatMs(request.latencyMs)}</td>
                <td className="font-mono">{formatMoney(request.costMicro)}</td>
              </tr>
            ))}
          </Table>
        </div>
      )}
    </Panel>
  );
}
