import {
  PROVIDER_KINDS,
  type HealthEvent,
  type ModelView,
  type ProviderHealth,
  type ProviderTestResult,
  type ProviderView,
} from '@relay/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ConfirmDialog, FormDialog } from '../components/forms.js';
import { CIRCUITS, CircuitBadge } from '../components/status.js';
import {
  Badge,
  Button,
  Checkbox,
  ErrorNote,
  Field,
  Input,
  Loaded,
  Page,
  Panel,
  Select,
  Switch,
  Table,
} from '../components/ui.js';
import { api } from '../lib/api.js';
import {
  formatDateTime,
  formatMoney,
  formatMs,
  inputToMicro,
  microToInput,
} from '../lib/format.js';
import { toHealthSegments } from '../lib/health.js';
import { useChange } from '../lib/mutations.js';

type Open =
  | { view: 'provider'; provider?: ProviderView }
  | { view: 'model'; provider: ProviderView; model?: ModelView }
  | { view: 'delete-provider'; provider: ProviderView }
  | { view: 'delete-model'; model: ModelView };

export default function Providers() {
  const providers = useQuery({
    queryKey: ['providers'],
    queryFn: () => api<ProviderView[]>('/providers'),
    refetchInterval: 10_000,
  });
  const health = useQuery({
    queryKey: ['health'],
    queryFn: () => api<ProviderHealth[]>('/health/providers'),
    refetchInterval: 10_000,
  });
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  return (
    <Page
      title="Providers"
      intro="The services that answer requests, with their models and prices."
      actions={
        <Button look="primary" onClick={() => setOpen({ view: 'provider' })}>
          Add provider
        </Button>
      }
    >
      <Loaded query={providers} rows={8}>
        {(items) =>
          items
            .toSorted((a, b) => Number(b.enabled) - Number(a.enabled))
            .map((provider) => (
              <ProviderPanel
                key={provider.id}
                provider={provider}
                health={health.data?.find((item) => item.provider === provider.name)}
                onOpen={setOpen}
              />
            ))
        }
      </Loaded>
      {open?.view === 'provider' && <ProviderForm provider={open.provider} onClose={close} />}
      {open?.view === 'model' && (
        <ModelForm provider={open.provider} model={open.model} onClose={close} />
      )}
      {open?.view === 'delete-provider' && (
        <Delete
          name={open.provider.name}
          path={`/providers/${open.provider.id}`}
          what="provider"
          onClose={close}
        />
      )}
      {open?.view === 'delete-model' && (
        <Delete
          name={open.model.upstreamModel}
          path={`/models/${open.model.id}`}
          what="model"
          onClose={close}
        />
      )}
    </Page>
  );
}

function ProviderPanel({
  provider,
  health,
  onOpen,
}: {
  provider: ProviderView;
  health: ProviderHealth | undefined;
  onOpen: (open: Open) => void;
}) {
  const queries = useQueryClient();
  const change = useChange('providers');
  const test = useMutation({
    mutationFn: () =>
      api<ProviderTestResult>(`/providers/${provider.id}/test`, { method: 'POST', body: {} }),
  });
  const { id, models, circuit, secretPresent, ...settings } = provider;

  /** The switch moves at once, and moves back if saving fails. */
  const setEnabled = (enabled: boolean) => {
    const before = queries.getQueryData<ProviderView[]>(['providers']);
    queries.setQueryData<ProviderView[]>(['providers'], (items) =>
      items?.map((item) => (item.id === id ? { ...item, enabled } : item)),
    );
    change.mutate(
      {
        path: `/providers/${id}`,
        method: 'PUT',
        body: { ...settings, enabled },
        done: `${provider.name} ${enabled ? 'enabled' : 'disabled'}`,
      },
      { onError: () => queries.setQueryData(['providers'], before) },
    );
  };

  return (
    <Panel
      title={
        <span className="flex flex-wrap items-center gap-2">
          {provider.name}
          {provider.enabled ? <CircuitBadge state={circuit} /> : <Badge>Disabled</Badge>}
          {secretPresent === false && <Badge tone="warn">API key not set</Badge>}
        </span>
      }
      aside={
        <span className="flex items-center gap-1">
          <Button look="quiet" busy={test.isPending} onClick={() => test.mutate()}>
            Test connection
          </Button>
          <Button look="quiet" onClick={() => onOpen({ view: 'provider', provider })}>
            Edit
          </Button>
          <Button look="quiet" onClick={() => onOpen({ view: 'delete-provider', provider })}>
            Delete
          </Button>
          <span className="pl-2">
            <Switch
              label={`Use ${provider.name}`}
              checked={provider.enabled}
              disabled={change.isPending}
              onChange={setEnabled}
            />
          </span>
        </span>
      }
    >
      <div className="grid gap-3 px-4 py-3">
        <p className="break-all text-dim">{provider.baseUrl}</p>
        <ErrorNote error={change.error ?? test.error} />
        {test.data && (
          <p role="status" className={test.data.ok ? 'text-good' : 'text-bad'}>
            {test.data.ok
              ? `${test.data.model} answered after ${formatMs(test.data.latencyMs)}.`
              : `The test failed: ${test.data.error}`}
          </p>
        )}
        {health && provider.enabled && <Timeline health={health} />}
      </div>
      {models.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-3">
          <p>Add a model with its prices, so that routes can send requests to it.</p>
          <Button onClick={() => onOpen({ view: 'model', provider })}>Add model</Button>
        </div>
      ) : (
        <>
          <Table head={['Model', 'Input per 1M tokens', 'Output per 1M tokens', 'First token', '']}>
            {models.map((model) => {
              const stats = health?.models.find(
                (item) => item.upstreamModel === model.upstreamModel,
              );
              return (
                <tr key={model.id}>
                  <td className="font-mono">
                    {model.upstreamModel} {!model.enabled && <Badge>Disabled</Badge>}
                  </td>
                  <td className="font-mono">{formatMoney(model.inputPriceMicroPerMtok)}</td>
                  <td className="font-mono">{formatMoney(model.outputPriceMicroPerMtok)}</td>
                  <td className="font-mono" title={`${stats?.samples ?? 0} measurements`}>
                    {formatMs(stats?.averageTtftMs ?? null)}
                  </td>
                  <td className="text-right whitespace-nowrap">
                    <Button
                      look="quiet"
                      aria-label={`Edit ${model.upstreamModel}`}
                      onClick={() => onOpen({ view: 'model', provider, model })}
                    >
                      Edit
                    </Button>
                    <Button
                      look="quiet"
                      aria-label={`Delete ${model.upstreamModel}`}
                      onClick={() => onOpen({ view: 'delete-model', model })}
                    >
                      Delete
                    </Button>
                  </td>
                </tr>
              );
            })}
          </Table>
          <div className="border-t border-line px-2 py-1">
            <Button look="quiet" onClick={() => onOpen({ view: 'model', provider })}>
              Add model
            </Button>
          </div>
        </>
      )}
    </Panel>
  );
}

const HOURS = 24;

function Timeline({ health }: { health: ProviderHealth }) {
  const segments = toHealthSegments(health.events, health.circuit, HOURS * 3_600_000);
  return (
    <div className="grid gap-1.5">
      <div className="flex h-3 gap-px overflow-hidden rounded-sm" aria-hidden>
        {segments.map(({ state, startShare, share, from }) => (
          <span
            key={startShare}
            title={`${CIRCUITS[state].label} since ${formatDateTime(from)}`}
            style={{ flexGrow: share, flexBasis: 0, background: CIRCUITS[state].color }}
            className="min-w-0.5"
          />
        ))}
      </div>
      <details>
        <summary className="w-fit cursor-pointer text-dim hover:text-text">
          Health in the last {HOURS} hours
        </summary>
        <Events events={health.events} />
      </details>
    </div>
  );
}

function Events({ events }: { events: HealthEvent[] }) {
  if (events.length === 0) return <p className="py-2 text-dim">No interruptions recorded.</p>;
  return (
    <ul className="mt-2 grid max-h-56 gap-1.5 overflow-y-auto">
      {events.map((event) => (
        <li key={`${event.createdAt}${event.state}`} className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-dim">{formatDateTime(event.createdAt)}</span>
          <CircuitBadge state={event.state} />
          {event.reason}
        </li>
      ))}
    </ul>
  );
}

function ProviderForm({
  provider,
  onClose,
}: {
  provider: ProviderView | undefined;
  onClose: () => void;
}) {
  const change = useChange('providers');
  const [values, setValues] = useState({
    name: provider?.name ?? '',
    kind: provider?.kind ?? 'openai_compatible',
    baseUrl: provider?.baseUrl ?? '',
    apiKeyRef: '',
    timeoutMs: provider?.timeoutMs ?? 30_000,
    ttftTimeoutMs: provider?.ttftTimeoutMs ?? 4000,
    maxConcurrency: provider?.maxConcurrency ?? 64,
  });
  const numbers = [
    ['ttftTimeoutMs', 'Wait for first token (ms)', 'Then another provider is asked as well.'],
    ['timeoutMs', 'Timeout (ms)', 'Longest silence before a call is given up.'],
    ['maxConcurrency', 'Calls at the same time', undefined],
  ] as const;
  const save = () => {
    const { apiKeyRef, ...body } = values;
    change.mutate(
      {
        path: provider ? `/providers/${provider.id}` : '/providers',
        method: provider ? 'PUT' : 'POST',
        body: {
          ...body,
          enabled: provider?.enabled ?? true,
          ...(apiKeyRef && { apiKeyRef }),
        },
        done: provider ? 'Provider saved' : 'Provider added',
      },
      { onSuccess: onClose },
    );
  };
  return (
    <FormDialog
      title={provider ? `Edit ${provider.name}` : 'Add provider'}
      submit={provider ? 'Save provider' : 'Add provider'}
      busy={change.isPending}
      error={change.error}
      onSubmit={save}
      onClose={onClose}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" hint="Lowercase letters, digits and hyphens.">
          {(props) => (
            <Input
              {...props}
              required
              pattern="[a-z0-9][a-z0-9\-]*"
              value={values.name}
              onChange={(event) => setValues({ ...values, name: event.target.value })}
            />
          )}
        </Field>
        <Field label="API format">
          {(props) => (
            <Select
              {...props}
              value={values.kind}
              onChange={(event) =>
                setValues({ ...values, kind: event.target.value as ProviderView['kind'] })
              }
            >
              {PROVIDER_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {kind.replace('_', ' ')}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <Field label="Base URL">
        {(props) => (
          <Input
            {...props}
            type="url"
            required
            placeholder="https://api.example.com/v1"
            value={values.baseUrl}
            onChange={(event) => setValues({ ...values, baseUrl: event.target.value })}
          />
        )}
      </Field>
      <Field
        label="Environment variable with the API key"
        hint={
          provider
            ? 'Leave this empty to keep the current one. The key itself is never entered here.'
            : 'For example GROQ_API_KEY. The key itself is never entered here.'
        }
      >
        {(props) => (
          <Input
            {...props}
            pattern="[A-Z0-9_]+_API_KEY"
            value={values.apiKeyRef}
            onChange={(event) => setValues({ ...values, apiKeyRef: event.target.value })}
          />
        )}
      </Field>
      <div className="grid gap-3 sm:grid-cols-3">
        {numbers.map(([name, label, hint]) => (
          <Field key={name} label={label} hint={hint}>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                required
                value={values[name]}
                onChange={(event) => setValues({ ...values, [name]: Number(event.target.value) })}
              />
            )}
          </Field>
        ))}
      </div>
    </FormDialog>
  );
}

function ModelForm({
  provider,
  model,
  onClose,
}: {
  provider: ProviderView;
  model: ModelView | undefined;
  onClose: () => void;
}) {
  const change = useChange('providers');
  const [upstreamModel, setUpstreamModel] = useState(model?.upstreamModel ?? '');
  const [input, setInput] = useState(microToInput(model?.inputPriceMicroPerMtok ?? null));
  const [output, setOutput] = useState(microToInput(model?.outputPriceMicroPerMtok ?? null));
  const [enabled, setEnabled] = useState(model?.enabled ?? true);
  const prices = [
    ['Input price in USD', input, setInput],
    ['Output price in USD', output, setOutput],
  ] as const;
  return (
    <FormDialog
      title={model ? `Edit ${model.upstreamModel}` : `Add model to ${provider.name}`}
      submit={model ? 'Save model' : 'Add model'}
      busy={change.isPending}
      error={change.error}
      onClose={onClose}
      onSubmit={() =>
        change.mutate(
          {
            path: model ? `/models/${model.id}` : `/providers/${provider.id}/models`,
            method: model ? 'PUT' : 'POST',
            body: {
              upstreamModel,
              enabled,
              inputPriceMicroPerMtok: inputToMicro(input) ?? 0,
              outputPriceMicroPerMtok: inputToMicro(output) ?? 0,
            },
            done: model ? 'Model saved' : 'Model added',
          },
          { onSuccess: onClose },
        )
      }
    >
      <Field label="Model name at the provider">
        {(props) => (
          <Input
            {...props}
            required
            value={upstreamModel}
            onChange={(event) => setUpstreamModel(event.target.value)}
          />
        )}
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        {prices.map(([label, value, set]) => (
          <Field key={label} label={label} hint="Per 1 million tokens.">
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                step="any"
                value={value}
                onChange={(event) => set(event.target.value)}
              />
            )}
          </Field>
        ))}
      </div>
      <Checkbox
        label="Use this model"
        checked={enabled}
        onChange={(event) => setEnabled(event.target.checked)}
      />
    </FormDialog>
  );
}

function Delete({
  name,
  path,
  what,
  onClose,
}: {
  name: string;
  path: string;
  what: 'provider' | 'model';
  onClose: () => void;
}) {
  const change = useChange('providers');
  return (
    <ConfirmDialog
      title={`Delete ${name}?`}
      confirm={`Delete ${what}`}
      busy={change.isPending}
      error={change.error}
      onClose={onClose}
      onConfirm={() =>
        change.mutate(
          { path, method: 'DELETE', done: what === 'model' ? 'Model deleted' : 'Provider deleted' },
          { onSuccess: onClose },
        )
      }
    >
      Routes stop using this {what} at once. To pause it for a while, disable it instead.
    </ConfirmDialog>
  );
}
