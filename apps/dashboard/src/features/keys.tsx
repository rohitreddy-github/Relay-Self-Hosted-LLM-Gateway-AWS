import {
  CACHE_MODES,
  PII_MODES,
  type CreatedKey,
  type KeyView,
  type RouteView,
  type TeamView,
} from '@relay/shared';
import { IconCopy } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Budget } from '../components/budget.js';
import { ConfirmDialog, FormDialog, LimitFields } from '../components/forms.js';
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  Empty,
  Field,
  Input,
  Loaded,
  Page,
  Panel,
  Select,
  Table,
} from '../components/ui.js';
import { api } from '../lib/api.js';
import { formatAgo, formatDateTime } from '../lib/format.js';
import { fromLimitValues, toLimitValues } from '../lib/limits.js';
import { useChange } from '../lib/mutations.js';
import { notify } from '../lib/notify.js';
import { rememberKey } from '../lib/playground.js';

const PII_TEXTS = {
  off: 'personal data sent',
  mask: 'personal data masked',
  block: 'personal data refused',
};
const CACHE_TEXTS = { off: 'no cache', exact: 'exact cache', semantic: 'semantic cache' };

type Open =
  | { view: 'form'; key?: KeyView }
  | { view: 'created'; created: CreatedKey }
  | { view: 'revoke'; key: KeyView };

export default function Keys() {
  const keys = useQuery({ queryKey: ['keys'], queryFn: () => api<KeyView[]>('/keys') });
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const create = (
    <Button look="primary" onClick={() => setOpen({ view: 'form' })}>
      Create key
    </Button>
  );
  return (
    <Page title="Keys" intro="Applications use these keys to call the gateway." actions={create}>
      <Panel>
        <Loaded query={keys} rows={5}>
          {(items) =>
            items.length === 0 ? (
              <Empty action={create}>
                There are no keys yet. Create one for each application, so that you can limit and
                revoke them separately.
              </Empty>
            ) : (
              <Table
                head={['Name', 'Key', 'Team', 'Today', 'This month', 'Modes', 'Last used', '']}
              >
                {items.map((key) => (
                  <tr key={key.id} className={key.status === 'revoked' ? 'text-dim' : ''}>
                    <td>
                      <span className="font-medium whitespace-nowrap">{key.name}</span>
                      {key.allowedRoutes.length > 0 && (
                        <span className="block text-dim">only {key.allowedRoutes.join(', ')}</span>
                      )}
                    </td>
                    <td className="font-mono whitespace-nowrap">{key.prefix}…</td>
                    <td>{key.teamName}</td>
                    <td>
                      <Budget spent={key.spentTodayMicro} budget={key.dailyBudgetMicro} />
                    </td>
                    <td>
                      <Budget spent={key.spentMonthMicro} budget={key.monthlyBudgetMicro} />
                    </td>
                    <td className="min-w-52 text-dim">
                      {PII_TEXTS[key.piiMode]}, {CACHE_TEXTS[key.cacheMode]}
                    </td>
                    <td className="whitespace-nowrap" title={key.lastUsedAt ?? undefined}>
                      {formatAgo(key.lastUsedAt)}
                    </td>
                    <td className="text-right whitespace-nowrap">
                      {key.status === 'revoked' ? (
                        <span title={key.revokedAt ? formatDateTime(key.revokedAt) : undefined}>
                          <Badge>revoked</Badge>
                        </span>
                      ) : (
                        <>
                          <Button look="quiet" onClick={() => setOpen({ view: 'form', key })}>
                            Edit
                          </Button>
                          <Button look="quiet" onClick={() => setOpen({ view: 'revoke', key })}>
                            Revoke
                          </Button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </Table>
            )
          }
        </Loaded>
      </Panel>
      {open?.view === 'form' && (
        <KeyForm
          item={open.key}
          onClose={close}
          onCreated={(created) => setOpen({ view: 'created', created })}
        />
      )}
      {open?.view === 'created' && <Created created={open.created} onClose={close} />}
      {open?.view === 'revoke' && <Revoke item={open.key} onClose={close} />}
    </Page>
  );
}

function KeyForm({
  item,
  onClose,
  onCreated,
}: {
  item: KeyView | undefined;
  onClose: () => void;
  onCreated: (created: CreatedKey) => void;
}) {
  const teams = useQuery({ queryKey: ['teams'], queryFn: () => api<TeamView[]>('/teams') });
  const routes = useQuery({ queryKey: ['routes'], queryFn: () => api<RouteView[]>('/routes') });
  const change = useChange<CreatedKey | KeyView>('keys');
  const [name, setName] = useState(item?.name ?? '');
  const [teamId, setTeamId] = useState(item?.teamId ?? '');
  const [allowedRoutes, setAllowedRoutes] = useState(item?.allowedRoutes ?? []);
  const [piiMode, setPiiMode] = useState(item?.piiMode ?? 'mask');
  const [cacheMode, setCacheMode] = useState(item?.cacheMode ?? 'semantic');
  const [limits, setLimits] = useState(toLimitValues(item));
  const aliases = [
    ...new Set([...(routes.data ?? []).map((route) => route.alias), ...allowedRoutes]),
  ];

  const save = () => {
    const body = { name, allowedRoutes, piiMode, cacheMode, ...fromLimitValues(limits) };
    if (item) {
      change.mutate(
        { path: `/keys/${item.id}`, method: 'PUT', body, done: 'Key saved' },
        { onSuccess: onClose },
      );
      return;
    }
    change.mutate(
      {
        path: '/keys',
        method: 'POST',
        body: { ...body, teamId: teamId || teams.data?.[0]?.id },
        done: 'Key created',
      },
      { onSuccess: (created) => onCreated(created as CreatedKey) },
    );
  };

  return (
    <FormDialog
      title={item ? `Edit ${item.name}` : 'Create key'}
      submit={item ? 'Save key' : 'Create key'}
      busy={change.isPending}
      error={change.error}
      onSubmit={save}
      onClose={onClose}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name">
          {(props) => (
            <Input
              {...props}
              required
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field label="Team">
          {(props) => (
            <Select
              {...props}
              required
              disabled={item !== undefined}
              value={teamId || teams.data?.[0]?.id}
              onChange={(event) => setTeamId(event.target.value)}
            >
              {teams.data?.map((team) => (
                <option key={team.id} value={team.id}>
                  {team.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Personal data">
          {(props) => (
            <Select
              {...props}
              value={piiMode}
              onChange={(event) => setPiiMode(event.target.value as KeyView['piiMode'])}
            >
              {PII_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {
                    {
                      off: 'Send unchanged',
                      mask: 'Mask before sending',
                      block: 'Refuse the request',
                    }[mode]
                  }
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Cache">
          {(props) => (
            <Select
              {...props}
              value={cacheMode}
              onChange={(event) => setCacheMode(event.target.value as KeyView['cacheMode'])}
            >
              {CACHE_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {
                    {
                      off: 'Off',
                      exact: 'Same questions',
                      semantic: 'Same and similar questions',
                    }[mode]
                  }
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <fieldset className="grid gap-2">
        <legend className="mb-2">
          <span className="font-medium">Allowed routes</span>{' '}
          <span className="text-dim">None selected means all.</span>
        </legend>
        {aliases.map((alias) => (
          <Checkbox
            key={alias}
            label={alias}
            checked={allowedRoutes.includes(alias)}
            onChange={(event) =>
              setAllowedRoutes(
                event.target.checked
                  ? [...allowedRoutes, alias]
                  : allowedRoutes.filter((other) => other !== alias),
              )
            }
          />
        ))}
      </fieldset>
      <LimitFields
        values={limits}
        hint="Without them, only the limits of the team apply."
        onChange={setLimits}
      />
    </FormDialog>
  );
}

function Created({ created, onClose }: { created: CreatedKey; onClose: () => void }) {
  const { secret, key } = created;
  const navigate = useNavigate();
  return (
    <Dialog title={`Key ${key.name} created`} onClose={onClose}>
      <div className="grid gap-4">
        <p className="rounded border border-warn/50 bg-warn/10 px-3 py-2">
          Copy the key now. Relay stores only a fingerprint and cannot show it again.
        </p>
        <div className="flex items-center gap-2">
          <code
            data-testid="new-key"
            className="min-w-0 flex-1 rounded border border-line bg-bg px-3 py-2 font-mono break-all"
          >
            {secret}
          </code>
          <Button
            onClick={() =>
              void navigator.clipboard.writeText(secret).then(
                () => notify('Key copied'),
                () => notify('Copying failed. Select the key and copy it yourself.'),
              )
            }
          >
            <IconCopy size={16} aria-hidden />
            Copy
          </Button>
        </div>
        <div className="flex justify-end gap-2">
          <Button
            onClick={() => {
              rememberKey(secret);
              void navigate('/playground');
            }}
          >
            Try it in the playground
          </Button>
          <Button look="primary" onClick={onClose}>
            I have copied it
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function Revoke({ item, onClose }: { item: KeyView; onClose: () => void }) {
  const change = useChange('keys');
  return (
    <ConfirmDialog
      title={`Revoke ${item.name}?`}
      confirm="Revoke key"
      busy={change.isPending}
      error={change.error}
      onClose={onClose}
      onConfirm={() =>
        change.mutate(
          { path: `/keys/${item.id}/revoke`, method: 'POST', done: 'Key revoked' },
          { onSuccess: onClose },
        )
      }
    >
      Applications that use this key stop working within a second. This cannot be undone.
    </ConfirmDialog>
  );
}
