import {
  STRATEGIES,
  type PreviewTarget,
  type ProviderView,
  type RouteTargetView,
  type RouteView,
} from '@relay/shared';
import { IconChevronDown, IconChevronUp, IconGripVertical, IconTrash } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ConfirmDialog, FormDialog } from '../components/forms.js';
import { CircuitBadge } from '../components/status.js';
import {
  Badge,
  Button,
  Checkbox,
  Empty,
  Field,
  IconButton,
  Input,
  Loaded,
  Page,
  Panel,
  Select,
} from '../components/ui.js';
import { api } from '../lib/api.js';
import { formatMoney, formatMs, inputToNumber } from '../lib/format.js';
import { useChange } from '../lib/mutations.js';
import { move } from '../lib/order.js';

const STRATEGY_TEXTS = {
  priority: [
    'In this order',
    'The first target gets all requests. The others step in when it fails.',
  ],
  weighted: ['By weight', 'Requests are divided among the targets.'],
  cheapest: ['Cheapest first', 'Compares the expected cost of each request.'],
  lowest_latency: ['Fastest first', 'Compares the average time to the first token.'],
} as const;

type Open = { view: 'form'; route?: RouteView } | { view: 'delete'; route: RouteView };

export default function RoutesPage() {
  const routes = useQuery({ queryKey: ['routes'], queryFn: () => api<RouteView[]>('/routes') });
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const create = (
    <Button look="primary" onClick={() => setOpen({ view: 'form' })}>
      Create route
    </Button>
  );
  return (
    <Page
      title="Routes"
      intro="Applications use the name of a route as the model. The route decides who answers."
      actions={create}
    >
      <Loaded query={routes} rows={6}>
        {(items) =>
          items.length === 0 ? (
            <Panel>
              <Empty action={create}>
                There are no routes yet. A route names one or more models that can replace each
                other.
              </Empty>
            </Panel>
          ) : (
            items.map((route) => <RoutePanel key={route.id} route={route} onOpen={setOpen} />)
          )
        }
      </Loaded>
      {open?.view === 'form' && <RouteForm route={open.route} onClose={close} />}
      {open?.view === 'delete' && <DeleteRoute route={open.route} onClose={close} />}
    </Page>
  );
}

function RoutePanel({ route, onOpen }: { route: RouteView; onOpen: (open: Open) => void }) {
  const [label] = STRATEGY_TEXTS[route.strategy];
  return (
    <Panel
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-mono">{route.alias}</span>
          <Badge>{label}</Badge>
          {!route.cacheable && <Badge>Not cached</Badge>}
          {route.globalCache && <Badge tone="warn">Cache shared by all teams</Badge>}
        </span>
      }
      aside={
        <span>
          <Button look="quiet" onClick={() => onOpen({ view: 'form', route })}>
            Edit
          </Button>
          <Button look="quiet" onClick={() => onOpen({ view: 'delete', route })}>
            Delete
          </Button>
        </span>
      }
    >
      <div className="grid gap-4 p-4 md:grid-cols-2">
        <div className="grid content-start gap-2">
          {route.description && <p className="text-dim">{route.description}</p>}
          {route.targets.length === 0 ? (
            <p className="text-warn">
              This route has no targets, so every request fails. Edit it to add one.
            </p>
          ) : (
            <ol className="grid gap-1.5">
              {route.targets.map((target) => (
                <li key={target.modelId} className="flex items-center gap-2">
                  <span className="font-medium">{target.provider}</span>
                  <span className="font-mono text-dim">{target.upstreamModel}</span>
                  {route.strategy === 'weighted' && (
                    <span className="font-mono">{weightShare(route.targets, target)}</span>
                  )}
                  {!target.enabled && <Badge>Disabled</Badge>}
                </li>
              ))}
            </ol>
          )}
        </div>
        <Preview route={route} />
      </div>
    </Panel>
  );
}

function weightShare(targets: RouteTargetView[], target: RouteTargetView): string {
  const total = targets.reduce((sum, { weight, enabled }) => sum + (enabled ? weight : 0), 0);
  return total === 0 || !target.enabled ? '0%' : `${Math.round((target.weight / total) * 100)}%`;
}

function Preview({ route }: { route: RouteView }) {
  const [tokens, setTokens] = useState({ prompt: '500', completion: '500' });
  const body = {
    promptTokens: inputToNumber(tokens.prompt) ?? 0,
    completionTokens: inputToNumber(tokens.completion) ?? 0,
  };
  const preview = useQuery({
    queryKey: ['routes', route.id, 'preview', body],
    queryFn: () => api<PreviewTarget[]>(`/routes/${route.id}/preview`, { method: 'POST', body }),
    enabled: false,
  });
  return (
    <form
      className="grid content-start gap-3 md:border-l md:border-line md:pl-4"
      onSubmit={(event) => {
        event.preventDefault();
        void preview.refetch();
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Question tokens">
          {(props) => (
            <Input
              {...props}
              className="w-28"
              type="number"
              min={0}
              value={tokens.prompt}
              onChange={(event) => setTokens({ ...tokens, prompt: event.target.value })}
            />
          )}
        </Field>
        <Field label="Answer tokens">
          {(props) => (
            <Input
              {...props}
              className="w-28"
              type="number"
              min={0}
              value={tokens.completion}
              onChange={(event) => setTokens({ ...tokens, completion: event.target.value })}
            />
          )}
        </Field>
        <Button type="submit" busy={preview.isFetching}>
          Preview order
        </Button>
      </div>
      {preview.data?.length === 0 && <p className="text-dim">No target can be used right now.</p>}
      {preview.data && preview.data.length > 0 && (
        <ol className="grid gap-1.5" aria-label="Order of attempts">
          {preview.data.map((target, index) => (
            <li
              key={`${target.provider}/${target.upstreamModel}`}
              className={`flex flex-wrap items-center gap-2 ${target.available ? '' : 'opacity-60'}`}
            >
              <span className="font-mono text-dim">{index + 1}.</span>
              <span>{target.provider}</span>
              <span className="font-mono">{formatMoney(target.estimatedCostMicro)}</span>
              <span className="text-dim">
                {target.averageTtftMs === null
                  ? 'not measured yet'
                  : `first token after ${formatMs(target.averageTtftMs)}`}
              </span>
              {target.circuit !== 'closed' && <CircuitBadge state={target.circuit} />}
            </li>
          ))}
        </ol>
      )}
    </form>
  );
}

function RouteForm({ route, onClose }: { route: RouteView | undefined; onClose: () => void }) {
  const change = useChange('routes');
  const [values, setValues] = useState({
    alias: route?.alias ?? 'relay/',
    strategy: route?.strategy ?? 'priority',
    description: route?.description ?? '',
    cacheable: route?.cacheable ?? true,
    globalCache: route?.globalCache ?? false,
  });
  const [threshold, setThreshold] = useState(String(route?.semanticThreshold ?? ''));
  const [targets, setTargets] = useState(route?.targets ?? []);
  const save = () => {
    const { alias, ...body } = values;
    change.mutate(
      {
        path: route ? `/routes/${route.id}` : '/routes',
        method: route ? 'PUT' : 'POST',
        body: {
          ...body,
          ...(!route && { alias }),
          semanticThreshold: inputToNumber(threshold),
          targets: targets.map(({ modelId, weight, enabled }) => ({ modelId, weight, enabled })),
        },
        done: route ? 'Route saved' : 'Route created',
      },
      { onSuccess: onClose },
    );
  };
  return (
    <FormDialog
      title={route ? `Edit ${route.alias}` : 'Create route'}
      submit={route ? 'Save route' : 'Create route'}
      busy={change.isPending}
      error={change.error}
      onSubmit={save}
      onClose={onClose}
    >
      {!route && (
        <Field label="Name" hint="Applications send this as the model. It cannot be changed later.">
          {(props) => (
            <Input
              {...props}
              required
              value={values.alias}
              onChange={(event) => setValues({ ...values, alias: event.target.value })}
            />
          )}
        </Field>
      )}
      <Field label="Description">
        {(props) => (
          <Input
            {...props}
            maxLength={300}
            value={values.description}
            onChange={(event) => setValues({ ...values, description: event.target.value })}
          />
        )}
      </Field>
      <Field label="Who answers" hint={STRATEGY_TEXTS[values.strategy][1]}>
        {(props) => (
          <Select
            {...props}
            value={values.strategy}
            onChange={(event) =>
              setValues({ ...values, strategy: event.target.value as RouteView['strategy'] })
            }
          >
            {STRATEGIES.map((strategy) => (
              <option key={strategy} value={strategy}>
                {STRATEGY_TEXTS[strategy][0]}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Targets targets={targets} strategy={values.strategy} onChange={setTargets} />
      <Checkbox
        label="Answer repeated questions from the cache"
        checked={values.cacheable}
        onChange={(event) => setValues({ ...values, cacheable: event.target.checked })}
      />
      {values.cacheable && (
        <>
          <Checkbox
            label="Share cached answers between teams"
            hint="Only for questions whose answers every team may see."
            checked={values.globalCache}
            onChange={(event) => setValues({ ...values, globalCache: event.target.checked })}
          />
          <Field
            label="Similarity needed for a cached answer"
            hint="Between 0.5 and 1. Leave this empty to use the default of the gateway."
          >
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0.5}
                max={1}
                step={0.01}
                value={threshold}
                onChange={(event) => setThreshold(event.target.value)}
              />
            )}
          </Field>
        </>
      )}
    </FormDialog>
  );
}

function Targets({
  targets,
  strategy,
  onChange,
}: {
  targets: RouteTargetView[];
  strategy: RouteView['strategy'];
  onChange: (targets: RouteTargetView[]) => void;
}) {
  const providers = useQuery({
    queryKey: ['providers'],
    queryFn: () => api<ProviderView[]>('/providers'),
  });
  const [dragged, setDragged] = useState<number>();
  const unused = (providers.data ?? []).flatMap((provider) =>
    provider.models
      .filter((model) => !targets.some((target) => target.modelId === model.id))
      .map((model) => ({
        modelId: model.id,
        provider: provider.name,
        upstreamModel: model.upstreamModel,
      })),
  );
  const update = (index: number, change: Partial<RouteTargetView>) =>
    onChange(targets.map((target, i) => (i === index ? { ...target, ...change } : target)));

  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2 font-medium">Targets</legend>
      <ol className="grid gap-2">
        {targets.map((target, index) => {
          const name = `${target.provider} ${target.upstreamModel}`;
          return (
            <li
              key={target.modelId}
              draggable
              onDragStart={() => setDragged(index)}
              onDragEnd={() => setDragged(undefined)}
              onDragOver={(event) => {
                event.preventDefault();
                if (dragged === undefined || dragged === index) return;
                onChange(move(targets, dragged, index));
                setDragged(index);
              }}
              className={`flex flex-wrap items-center gap-2 rounded border border-line bg-bg py-1 pr-1 pl-2 ${dragged === index ? 'opacity-60' : ''}`}
            >
              <IconGripVertical size={16} className="cursor-grab text-dim" aria-hidden />
              <span className="flex-1">
                <span className="font-medium">{target.provider}</span>{' '}
                <span className="font-mono text-dim">{target.upstreamModel}</span>
              </span>
              {strategy === 'weighted' && (
                <label className="flex items-center gap-2">
                  <span className="sr-only">Weight of {name}</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    className="w-24 accent-good"
                    value={Math.min(100, target.weight)}
                    onChange={(event) => update(index, { weight: Number(event.target.value) })}
                  />
                  <span className="w-10 text-right font-mono">{weightShare(targets, target)}</span>
                </label>
              )}
              <IconButton
                label={`Move ${name} up`}
                disabled={index === 0}
                onClick={() => onChange(move(targets, index, index - 1))}
              >
                <IconChevronUp size={16} />
              </IconButton>
              <IconButton
                label={`Move ${name} down`}
                disabled={index === targets.length - 1}
                onClick={() => onChange(move(targets, index, index + 1))}
              >
                <IconChevronDown size={16} />
              </IconButton>
              <IconButton
                label={`Remove ${name}`}
                onClick={() => onChange(targets.filter((_, i) => i !== index))}
              >
                <IconTrash size={16} />
              </IconButton>
            </li>
          );
        })}
      </ol>
      <Select
        aria-label="Add a target"
        value=""
        disabled={unused.length === 0}
        onChange={(event) => {
          const added = unused.find((model) => model.modelId === event.target.value);
          if (added) onChange([...targets, { ...added, weight: 50, enabled: true }]);
        }}
      >
        <option value="">
          {unused.length === 0 ? 'All models are in use here' : 'Add a target…'}
        </option>
        {unused.map((model) => (
          <option key={model.modelId} value={model.modelId}>
            {model.provider} {model.upstreamModel}
          </option>
        ))}
      </Select>
    </fieldset>
  );
}

function DeleteRoute({ route, onClose }: { route: RouteView; onClose: () => void }) {
  const change = useChange('routes');
  return (
    <ConfirmDialog
      title={`Delete ${route.alias}?`}
      confirm="Delete route"
      busy={change.isPending}
      error={change.error}
      onClose={onClose}
      onConfirm={() =>
        change.mutate(
          { path: `/routes/${route.id}`, method: 'DELETE', done: 'Route deleted' },
          { onSuccess: onClose },
        )
      }
    >
      Applications that send this name as the model get an error from now on.
    </ConfirmDialog>
  );
}
