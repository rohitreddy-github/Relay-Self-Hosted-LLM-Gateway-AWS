import {
  CACHE_RESULTS,
  REQUEST_STATUSES,
  type KeyView,
  type ProviderView,
  type RequestPage,
  type RequestView,
  type RouteView,
  type TeamView,
} from '@relay/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { CacheBadge, StatusBadge } from '../components/status.js';
import {
  Button,
  Dialog,
  Empty,
  Field,
  Loaded,
  Page,
  Panel,
  Select,
  Table,
} from '../components/ui.js';
import { Waterfall } from '../components/waterfall.js';
import { api } from '../lib/api.js';
import { formatCount, formatDateTime, formatMoney, formatMs } from '../lib/format.js';
import { isRange, RANGES, toParams } from '../lib/usage.js';

const FILTERS = ['keyId', 'teamId', 'route', 'provider', 'status', 'cache'] as const;

export default function Requests() {
  const [params, setParams] = useSearchParams();
  const [selected, setSelected] = useState<RequestView>();
  const wanted = params.get('range');
  const range = isRange(wanted) ? wanted : 'day';
  const filters = Object.fromEntries(FILTERS.map((name) => [name, params.get(name)]));
  const isFiltered = FILTERS.some((name) => params.has(name));

  const requests = useInfiniteQuery({
    queryKey: ['requests', range, filters],
    // All pages use the range of the first one, so that nothing shifts in between.
    initialPageParam: { cursor: null as string | null, ...toParams(range) },
    queryFn: ({ pageParam }) => {
      const time = pageParam.cursor ? pageParam : { ...toParams(range), cursor: null };
      return api<RequestPage>('/requests', { params: { ...filters, ...time } });
    },
    getNextPageParam: ({ nextCursor }, _pages, previous) =>
      nextCursor ? { ...previous, cursor: nextCursor } : undefined,
  });

  const set = (name: string, value: string) =>
    setParams(
      (current) => {
        if (value) current.set(name, value);
        else current.delete(name);
        return current;
      },
      { replace: true },
    );

  return (
    <Page
      title="Requests"
      intro="Every request with its cost and timing. Questions and answers are not stored."
      actions={<Button onClick={() => void requests.refetch()}>Refresh</Button>}
    >
      <Panel>
        <Filters params={params} range={range} set={set} />
        <Loaded query={{ ...requests, data: requests.data?.pages }} rows={10}>
          {(pages) => {
            const items = pages.flatMap((page) => page.items);
            if (items.length === 0) {
              return (
                <Empty
                  action={
                    isFiltered && (
                      <Button onClick={() => setParams({ range })}>Remove filters</Button>
                    )
                  }
                >
                  {isFiltered
                    ? 'No request in this time range matches the filters.'
                    : 'There were no requests in this time range.'}
                </Empty>
              );
            }
            return (
              <Table
                head={[
                  'Time',
                  'Key',
                  'Route',
                  'Answered by',
                  'Cache',
                  'Status',
                  'Tokens',
                  'Duration',
                  'Cost',
                ]}
              >
                {items.map((item) => (
                  <tr key={item.id} className="relative whitespace-nowrap hover:bg-raised">
                    <td className="font-mono">
                      <button
                        type="button"
                        className="after:absolute after:inset-0"
                        onClick={() => setSelected(item)}
                      >
                        {formatDateTime(item.createdAt)}
                      </button>
                    </td>
                    <td>{item.keyName ?? 'deleted key'}</td>
                    <td>{item.routeAlias || '–'}</td>
                    <td>{item.providerName ?? '–'}</td>
                    <td>
                      <CacheBadge cache={item.cache} />
                    </td>
                    <td>
                      <StatusBadge {...item} />
                    </td>
                    <td className="font-mono">
                      {formatCount(item.promptTokens + item.completionTokens)}
                    </td>
                    <td className="font-mono">{formatMs(item.latencyMs)}</td>
                    <td className="font-mono">{formatMoney(item.costMicro)}</td>
                  </tr>
                ))}
              </Table>
            );
          }}
        </Loaded>
        {requests.hasNextPage && (
          <div className="border-t border-line p-3 text-center">
            <Button
              busy={requests.isFetchingNextPage}
              onClick={() => void requests.fetchNextPage()}
            >
              Show more
            </Button>
          </div>
        )}
      </Panel>
      {selected && <Details request={selected} onClose={() => setSelected(undefined)} />}
    </Page>
  );
}

function Filters({
  params,
  range,
  set,
}: {
  params: URLSearchParams;
  range: string;
  set: (name: string, value: string) => void;
}) {
  const keys = useQuery({ queryKey: ['keys'], queryFn: () => api<KeyView[]>('/keys') });
  const teams = useQuery({ queryKey: ['teams'], queryFn: () => api<TeamView[]>('/teams') });
  const routes = useQuery({ queryKey: ['routes'], queryFn: () => api<RouteView[]>('/routes') });
  const providers = useQuery({
    queryKey: ['providers'],
    queryFn: () => api<ProviderView[]>('/providers'),
  });
  const same = (values: readonly string[]) => values.map((value) => [value, value] as const);
  const options: [name: string, label: string, options: (readonly [string, string])[]][] = [
    ['teamId', 'Team', (teams.data ?? []).map((team) => [team.id, team.name])],
    ['keyId', 'Key', (keys.data ?? []).map((key) => [key.id, key.name])],
    ['route', 'Route', same((routes.data ?? []).map((route) => route.alias))],
    ['provider', 'Provider', same((providers.data ?? []).map((provider) => provider.name))],
    ['status', 'Status', same(REQUEST_STATUSES)],
    ['cache', 'Cache', same(CACHE_RESULTS)],
  ];
  return (
    <div className="grid grid-cols-2 gap-3 border-b border-line p-4 sm:grid-cols-4 xl:grid-cols-7">
      <Field label="Time range">
        {(props) => (
          <Select {...props} value={range} onChange={(event) => set('range', event.target.value)}>
            {Object.entries(RANGES).map(([name, { label }]) => (
              <option key={name} value={name}>
                {label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {options.map(([name, label, values]) => (
        <Field key={name} label={label}>
          {(props) => (
            <Select
              {...props}
              value={params.get(name) ?? ''}
              onChange={(event) => set(name, event.target.value)}
            >
              <option value="">All</option>
              {values.map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ))}
    </div>
  );
}

function Details({ request, onClose }: { request: RequestView; onClose: () => void }) {
  const facts: [string, ReactNode][] = [
    ['Time', formatDateTime(request.createdAt)],
    ['Team and key', `${request.teamName ?? 'deleted team'}, ${request.keyName ?? 'deleted key'}`],
    ['Route', request.routeAlias || '–'],
    ['Model', request.upstreamModel ?? '–'],
    [
      'Answered by',
      request.cache === 'none'
        ? (request.providerName ?? '–')
        : `${request.cache} cache${request.cacheSimilarity ? ` with similarity ${request.cacheSimilarity.toFixed(3)}` : ''}`,
    ],
    [
      'Attempts',
      `${request.attempts}${request.failover ? ', moved to another provider after a failure' : ''}`,
    ],
    [
      'Tokens',
      `${request.promptTokens} in, ${request.completionTokens} out${request.tokensEstimated ? ' (estimated)' : ''}`,
    ],
    ['Cost', formatMoney(request.costMicro)],
    ['Saved', formatMoney(request.savedMicro)],
    ['Masked values', request.piiMaskedCount],
    ['HTTP status', request.httpStatus],
    ['Streamed', request.stream ? 'yes' : 'no'],
    ['Time spent in Relay', formatMs(request.overheadMs)],
    [
      'Request ID',
      <span key="id" className="font-mono break-all">
        {request.id}
      </span>,
    ],
  ];
  return (
    <Dialog side title="Request details" onClose={onClose}>
      <div className="grid gap-6">
        <div>
          <StatusBadge {...request} />
        </div>
        <section className="grid gap-3">
          <h3 className="font-medium">Timing</h3>
          <Waterfall request={request} />
        </section>
        <dl className="grid grid-cols-[9.5rem_1fr] gap-x-2 gap-y-2">
          {facts.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-dim">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Dialog>
  );
}
