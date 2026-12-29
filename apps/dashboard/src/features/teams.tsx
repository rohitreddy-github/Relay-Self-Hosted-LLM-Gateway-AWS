import type { TeamView } from '@relay/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Budget } from '../components/budget.js';
import { ConfirmDialog, FormDialog, LimitFields } from '../components/forms.js';
import { Button, Empty, Field, Input, Loaded, Page, Panel, Table } from '../components/ui.js';
import { api } from '../lib/api.js';
import { formatCount } from '../lib/format.js';
import { fromLimitValues, toLimitValues } from '../lib/limits.js';
import { useChange } from '../lib/mutations.js';

type Open = { view: 'form'; team?: TeamView } | { view: 'delete'; team: TeamView };

export default function Teams() {
  const teams = useQuery({ queryKey: ['teams'], queryFn: () => api<TeamView[]>('/teams') });
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const create = (
    <Button look="primary" onClick={() => setOpen({ view: 'form' })}>
      Create team
    </Button>
  );
  return (
    <Page
      title="Teams"
      intro="Keys belong to a team and share its budget. Days and months are counted in UTC."
      actions={create}
    >
      <Panel>
        <Loaded query={teams}>
          {(items) =>
            items.length === 0 ? (
              <Empty action={create}>There are no teams yet. Every key needs one.</Empty>
            ) : (
              <Table head={['Name', 'Active keys', 'Today', 'This month', 'Limits per minute', '']}>
                {items.map((team) => (
                  <tr key={team.id}>
                    <td className="font-medium">{team.name}</td>
                    <td className="font-mono">{team.activeKeys}</td>
                    <td>
                      <Budget spent={team.spentTodayMicro} budget={team.dailyBudgetMicro} />
                    </td>
                    <td>
                      <Budget spent={team.spentMonthMicro} budget={team.monthlyBudgetMicro} />
                    </td>
                    <td className="whitespace-nowrap text-dim">
                      {describeLimit(team.rpmLimit, 'requests')},{' '}
                      {describeLimit(team.tpmLimit, 'tokens')}
                    </td>
                    <td className="text-right whitespace-nowrap">
                      <Button look="quiet" onClick={() => setOpen({ view: 'form', team })}>
                        Edit
                      </Button>
                      <Button look="quiet" onClick={() => setOpen({ view: 'delete', team })}>
                        Delete
                      </Button>
                    </td>
                  </tr>
                ))}
              </Table>
            )
          }
        </Loaded>
      </Panel>
      {open?.view === 'form' && <TeamForm team={open.team} onClose={close} />}
      {open?.view === 'delete' && <DeleteTeam team={open.team} onClose={close} />}
    </Page>
  );
}

const describeLimit = (limit: number | null, unit: string) =>
  limit === null ? `unlimited ${unit}` : `${formatCount(limit)} ${unit}`;

function TeamForm({ team, onClose }: { team: TeamView | undefined; onClose: () => void }) {
  const change = useChange('teams');
  const [name, setName] = useState(team?.name ?? '');
  const [limits, setLimits] = useState(toLimitValues(team));
  return (
    <FormDialog
      title={team ? `Edit ${team.name}` : 'Create team'}
      submit={team ? 'Save team' : 'Create team'}
      busy={change.isPending}
      error={change.error}
      onClose={onClose}
      onSubmit={() =>
        change.mutate(
          {
            path: team ? `/teams/${team.id}` : '/teams',
            method: team ? 'PUT' : 'POST',
            body: { name, ...fromLimitValues(limits) },
            done: team ? 'Team saved' : 'Team created',
          },
          { onSuccess: onClose },
        )
      }
    >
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
      <LimitFields values={limits} hint="Empty fields mean no limit." onChange={setLimits} />
    </FormDialog>
  );
}

function DeleteTeam({ team, onClose }: { team: TeamView; onClose: () => void }) {
  const change = useChange('teams');
  return (
    <ConfirmDialog
      title={`Delete ${team.name}?`}
      confirm="Delete team"
      busy={change.isPending}
      error={change.error}
      onClose={onClose}
      onConfirm={() =>
        change.mutate(
          { path: `/teams/${team.id}`, method: 'DELETE', done: 'Team deleted' },
          { onSuccess: onClose },
        )
      }
    >
      Its revoked keys are deleted as well. The request log keeps its entries, but without the names
      of the team and its keys.
    </ConfirmDialog>
  );
}
