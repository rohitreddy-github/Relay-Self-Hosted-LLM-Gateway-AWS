import { MIN_PASSWORD_LENGTH } from '@relay/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, ErrorNote, Field, Input, Page, Panel, Select } from '../components/ui.js';
import { api } from '../lib/api.js';
import { notify } from '../lib/notify.js';
import { setTheme, useTheme, type Theme } from '../lib/theme.js';

export default function Settings() {
  const theme = useTheme();
  return (
    <Page title="Settings">
      <Panel title="Appearance">
        <div className="max-w-xs p-4">
          <Field label="Theme">
            {(props) => (
              <Select
                {...props}
                value={theme}
                onChange={(event) => setTheme(event.target.value as Theme)}
              >
                <option value="dark">Dark</option>
                <option value="light">Light</option>
              </Select>
            )}
          </Field>
        </div>
      </Panel>
      <Password />
    </Page>
  );
}

const EMPTY = { currentPassword: '', newPassword: '', repeated: '' };

function Password() {
  const [values, setValues] = useState(EMPTY);
  const change = useMutation({
    mutationFn: ({ currentPassword, newPassword }: typeof EMPTY) =>
      api('/me/password', { method: 'POST', body: { currentPassword, newPassword } }),
    onSuccess: () => {
      setValues(EMPTY);
      notify('Password changed');
    },
  });
  const differs = values.repeated !== '' && values.repeated !== values.newPassword;
  const fields = [
    ['currentPassword', 'Current password', 'current-password', undefined, undefined],
    [
      'newPassword',
      'New password',
      'new-password',
      `At least ${MIN_PASSWORD_LENGTH} characters.`,
      undefined,
    ],
    [
      'repeated',
      'Repeat new password',
      'new-password',
      undefined,
      differs ? 'This is different from the new password.' : undefined,
    ],
  ] as const;
  return (
    <Panel title="Password">
      <form
        className="grid max-w-xs gap-4 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (values.newPassword === values.repeated) change.mutate(values);
        }}
      >
        <p className="text-dim">Changing it signs you out in all other browsers.</p>
        {fields.map(([name, label, autoComplete, hint, error]) => (
          <Field key={name} label={label} hint={hint} error={error}>
            {(props) => (
              <Input
                {...props}
                type="password"
                autoComplete={autoComplete}
                required
                minLength={name === 'currentPassword' ? 1 : MIN_PASSWORD_LENGTH}
                value={values[name]}
                onChange={(event) => setValues({ ...values, [name]: event.target.value })}
              />
            )}
          </Field>
        ))}
        <ErrorNote error={change.error} />
        <Button type="submit" look="primary" busy={change.isPending} disabled={differs}>
          Change password
        </Button>
      </form>
    </Panel>
  );
}
