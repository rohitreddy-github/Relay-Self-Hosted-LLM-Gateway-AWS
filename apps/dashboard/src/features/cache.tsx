import type { CacheStats, PurgeResult, RouteView } from '@relay/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ConfirmDialog } from '../components/forms.js';
import { Button, Empty, Loaded, Page, Panel, Table } from '../components/ui.js';
import { api } from '../lib/api.js';
import { formatAgo, formatCount, formatMoney, formatShare } from '../lib/format.js';
import { useChange } from '../lib/mutations.js';

/** Without a namespace and route, the whole cache. */
interface Purge {
  name: string;
  namespace?: string;
  route?: string;
}

const teamLabel = ({ namespace, teamName }: { namespace: string; teamName: string | null }) =>
  namespace === 'global' ? 'all teams' : (teamName ?? 'deleted team');

export default function Cache() {
  const stats = useQuery({
    queryKey: ['cache'],
    queryFn: () => api<CacheStats>('/cache/stats'),
  });
  const routes = useQuery({ queryKey: ['routes'], queryFn: () => api<RouteView[]>('/routes') });
  const [purge, setPurge] = useState<Purge>();
  return (
    <Page
      title="Cache"
      intro="Repeated questions are answered without a provider. Personal data in stored questions is masked."
      actions={
        <Button look="danger" onClick={() => setPurge({ name: 'the whole cache' })}>
          Empty cache
        </Button>
      }
    >
      <Loaded query={stats} rows={8}>
        {({ last24h, groups, top, defaultThreshold }) => (
          <>
            <dl className="grid grid-cols-2 gap-6 px-4 py-3 sm:grid-cols-4">
              {(
                [
                  ['Answered by exact cache', formatShare(last24h.exact, last24h.requests)],
                  ['Answered by semantic cache', formatShare(last24h.semantic, last24h.requests)],
                  ['Saved', formatMoney(last24h.savedMicro)],
                  ['Requests', formatCount(last24h.requests)],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="flex flex-col">
                  <dt className="text-dim">{label}</dt>
                  <dd className="font-mono text-2xl tracking-tight">{value}</dd>
                  <dd className="text-xs text-dim">last 24 hours</dd>
                </div>
              ))}
            </dl>
            <Panel title="Most used questions">
              {top.every((entry) => entry.hits === 0) ? (
                <Empty>No stored question has been asked again yet.</Empty>
              ) : (
                <Table head={['Question', 'Team', 'Route', 'Hits', 'Last hit']}>
                  {top
                    .filter((entry) => entry.hits > 0)
                    .map((entry) => (
                      <tr key={entry.id}>
                        <td className="max-w-lg min-w-64 break-words">{entry.queryText}</td>
                        <td>{teamLabel(entry)}</td>
                        <td className="whitespace-nowrap">{entry.routeAlias}</td>
                        <td className="font-mono">{formatCount(entry.hits)}</td>
                        <td className="whitespace-nowrap">{formatAgo(entry.lastHitAt)}</td>
                      </tr>
                    ))}
                </Table>
              )}
            </Panel>
            <div className="grid gap-4 lg:grid-cols-2">
              <Panel title="Stored questions by team">
                {groups.length === 0 ? (
                  <Empty>The semantic cache is empty.</Empty>
                ) : (
                  <Table head={['Team', 'Route', 'Questions', 'Hits', '']}>
                    {groups.map((group) => {
                      const { namespace, routeAlias, entries, hits } = group;
                      const team = teamLabel(group);
                      return (
                        <tr key={namespace + routeAlias}>
                          <td>{team}</td>
                          <td>{routeAlias}</td>
                          <td className="font-mono">{formatCount(entries)}</td>
                          <td className="font-mono">{formatCount(hits)}</td>
                          <td className="text-right">
                            <Button
                              look="quiet"
                              onClick={() =>
                                setPurge({
                                  name: `${routeAlias} for ${team}`,
                                  namespace,
                                  route: routeAlias,
                                })
                              }
                            >
                              Empty
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </Table>
                )}
              </Panel>
              <Panel title="Similarity needed for a hit">
                <Loaded query={routes}>
                  {(items) => (
                    <Table head={['Route', 'Similarity']}>
                      {items.map((route) => (
                        <tr key={route.id}>
                          <td>{route.alias}</td>
                          <td>
                            {route.cacheable ? (
                              <>
                                <span className="font-mono">
                                  {(route.semanticThreshold ?? defaultThreshold).toFixed(2)}
                                </span>{' '}
                                {route.semanticThreshold === null && (
                                  <span className="text-dim">default</span>
                                )}
                              </>
                            ) : (
                              <span className="text-dim">not cached</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </Table>
                  )}
                </Loaded>
              </Panel>
            </div>
          </>
        )}
      </Loaded>
      {purge && <PurgeDialog purge={purge} onClose={() => setPurge(undefined)} />}
    </Page>
  );
}

function PurgeDialog({ purge, onClose }: { purge: Purge; onClose: () => void }) {
  const change = useChange<PurgeResult>('cache');
  const { name, ...params } = purge;
  const query = new URLSearchParams({ ...params }).toString();
  return (
    <ConfirmDialog
      title={`Empty ${name}?`}
      confirm="Empty cache"
      busy={change.isPending}
      error={change.error}
      onClose={onClose}
      onConfirm={() =>
        change.mutate(
          { path: `/cache${query && `?${query}`}`, method: 'DELETE', done: 'Cache emptied' },
          { onSuccess: onClose },
        )
      }
    >
      The next time these questions come up, a provider answers them again.
    </ConfirmDialog>
  );
}
