import type { ReactNode } from 'react';
import { Button, Dialog, ErrorNote, Field, Input } from './ui.js';

export function FormDialog({
  title,
  submit,
  busy,
  error,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  submit: string;
  busy: boolean;
  error: unknown;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        {children}
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" look="primary" busy={busy}>
            {submit}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function ConfirmDialog({
  title,
  confirm,
  busy,
  error,
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  confirm: string;
  busy: boolean;
  error: unknown;
  onConfirm: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="grid gap-4">
        <p className="max-w-prose">{children}</p>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button look="danger" busy={busy} onClick={onConfirm}>
            {confirm}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export interface LimitValues {
  rpm: string;
  tpm: string;
  daily: string;
  monthly: string;
}

const LIMITS = [
  ['rpm', 'Requests per minute', 1],
  ['tpm', 'Tokens per minute', 1],
  ['daily', 'Daily budget in USD', 'any'],
  ['monthly', 'Monthly budget in USD', 'any'],
] as const;

export function LimitFields({
  values,
  hint,
  onChange,
}: {
  values: LimitValues;
  /** What an empty field means. */
  hint: string;
  onChange: (values: LimitValues) => void;
}) {
  return (
    <fieldset className="grid gap-3">
      <legend className="mb-2">
        <span className="font-medium">Limits</span> <span className="text-dim">{hint}</span>
      </legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {LIMITS.map(([name, label, step]) => (
          <Field key={name} label={label}>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={step === 1 ? 1 : 0.000001}
                step={step}
                value={values[name]}
                onChange={(event) => onChange({ ...values, [name]: event.target.value })}
              />
            )}
          </Field>
        ))}
      </div>
    </fieldset>
  );
}
