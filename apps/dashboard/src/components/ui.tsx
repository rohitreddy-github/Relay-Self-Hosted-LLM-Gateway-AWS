import {
  useEffect,
  useId,
  useRef,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from 'react';
import { IconX } from '@tabler/icons-react';

const BUTTON = {
  primary: 'bg-good text-on-good hover:brightness-110',
  plain: 'border border-control hover:bg-raised',
  danger: 'border border-bad text-bad hover:bg-bad/10',
  quiet: 'text-dim hover:bg-raised hover:text-text',
};

export function Button({
  look = 'plain',
  busy = false,
  className = '',
  ...props
}: ComponentProps<'button'> & { look?: keyof typeof BUTTON; busy?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      disabled={props.disabled || busy}
      aria-busy={busy}
      className={`inline-flex min-h-8 items-center justify-center gap-1.5 rounded px-3 font-medium transition disabled:opacity-50 ${BUTTON[look]} ${className}`}
    />
  );
}

export function IconButton({
  label,
  className = '',
  ...props
}: ComponentProps<'button'> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...props}
      className={`inline-flex size-8 shrink-0 items-center justify-center rounded text-dim transition hover:bg-raised hover:text-text disabled:opacity-40 ${className}`}
    />
  );
}

export function Panel({
  title,
  aside,
  children,
  className = '',
}: {
  title?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`min-w-0 rounded-md border border-line bg-panel ${className}`}>
      {(title ?? aside) && (
        <header className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line px-4 py-2">
          <h2>{title}</h2>
          {aside}
        </header>
      )}
      {children}
    </section>
  );
}

const TONES = {
  good: 'text-good border-good/40 bg-good/10',
  warn: 'text-warn border-warn/40 bg-warn/10',
  bad: 'text-bad border-bad/40 bg-bad/10',
  plain: 'text-dim border-line',
};
export type Tone = keyof typeof TONES;

export function Badge({ tone = 'plain', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-sm border px-1.5 text-xs whitespace-nowrap ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}

const CONTROL =
  'min-h-8 rounded border border-control bg-bg px-2.5 placeholder:text-dim aria-invalid:border-bad';

/** Connects a label, a hint and an error to one control. */
export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  children: (props: {
    id: string;
    'aria-describedby': string | undefined;
    'aria-invalid': boolean;
  }) => ReactElement;
}) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className="grid content-start gap-1">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {children({
        id,
        'aria-describedby': note ? `${id}-note` : undefined,
        'aria-invalid': error !== undefined,
      })}
      {note && (
        <p id={`${id}-note`} className={error ? 'text-bad' : 'text-dim'}>
          {note}
        </p>
      )}
    </div>
  );
}

export function Input({ className = 'w-full', ...props }: ComponentProps<'input'>) {
  return <input {...props} className={`${CONTROL} ${className}`} />;
}

export function Textarea({ className = 'w-full', ...props }: ComponentProps<'textarea'>) {
  return <textarea {...props} className={`${CONTROL} py-2 ${className}`} />;
}

export function Select({ className = 'w-full', ...props }: ComponentProps<'select'>) {
  return <select {...props} className={`${CONTROL} ${className}`} />;
}

export function Checkbox({
  label,
  hint,
  ...props
}: Omit<ComponentProps<'input'>, 'type'> & { label: string; hint?: string }) {
  return (
    <label className="flex items-start gap-2">
      <input type="checkbox" {...props} className="mt-0.5 size-4 accent-good" />
      <span>
        {label}
        {hint && <span className="block text-dim">{hint}</span>}
      </span>
    </label>
  );
}

export function Switch({
  checked,
  label,
  onChange,
  disabled,
}: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-5 w-9 shrink-0 rounded-full border transition disabled:opacity-50 ${checked ? 'border-good bg-good' : 'border-control bg-raised'}`}
    >
      <span
        className={`absolute top-0.5 left-0.5 size-3.5 rounded-full transition ${checked ? 'translate-x-4 bg-on-good' : 'bg-dim'}`}
      />
    </button>
  );
}

/** A modal window. Escape and the close button both call `onClose`. */
export function Dialog({
  title,
  children,
  onClose,
  side = false,
}: {
  title: ReactNode;
  children: ReactNode;
  onClose: () => void;
  /** Fills the right edge instead of the middle. */
  side?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  const place = side
    ? 'ml-auto h-dvh max-h-dvh w-full max-w-lg border-l'
    : 'm-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-xl rounded-md border';
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (side && event.target === ref.current) onClose();
      }}
      className={`flex-col overflow-hidden border-line bg-panel text-text open:flex ${place}`}
    >
      <header className="flex items-center justify-between gap-4 border-b border-line py-2 pr-2 pl-4">
        <h2 id={titleId}>{title}</h2>
        <IconButton label="Close" onClick={onClose}>
          <IconX size={18} />
        </IconButton>
      </header>
      <div className="overflow-y-auto p-4">{children}</div>
    </dialog>
  );
}

export function ErrorNote({ error, retry }: { error: unknown; retry?: () => void }) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : 'Something went wrong.';
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded border border-bad/50 bg-bad/10 px-3 py-2"
    >
      <span>{message}</span>
      {retry && <Button onClick={retry}>Try again</Button>}
    </div>
  );
}

export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="grid justify-items-start gap-3 px-4 py-8">
      <p className="max-w-prose text-dim">{children}</p>
      {action}
    </div>
  );
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading" className="grid gap-3 p-4">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="h-5 animate-pulse rounded bg-raised" />
      ))}
    </div>
  );
}

/** Shows a skeleton, an error or the content of a query. */
export function Loaded<T>({
  query,
  rows,
  children,
}: {
  query: { data: T | undefined; error: unknown; refetch: () => unknown };
  rows?: number;
  children: (data: T) => ReactNode;
}) {
  if (query.data !== undefined) return children(query.data);
  if (query.error) {
    return (
      <div className="p-4">
        <ErrorNote error={query.error} retry={() => void query.refetch()} />
      </div>
    );
  }
  return <Skeleton {...(rows && { rows })} />;
}

export function Page({
  title,
  intro,
  actions,
  children,
}: {
  title: string;
  intro?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto grid max-w-7xl gap-4 p-4 md:p-6">
      <title>{`${title} – Relay`}</title>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1>{title}</h1>
          {intro && <p className="max-w-prose text-dim">{intro}</p>}
        </div>
        {actions}
      </div>
      {children}
    </div>
  );
}

/** Scrolls sideways on narrow screens instead of squeezing the columns. */
export function Table({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full border-collapse [&_td]:px-3 [&_td]:py-2 [&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th]:px-3 [&_th]:py-2 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4">
        <thead>
          <tr className="border-b border-line whitespace-nowrap">
            {head.map((cell, index) => (
              <th key={index} scope="col">
                {cell || <span className="sr-only">Actions</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="[&>tr]:border-b [&>tr]:border-line [&>tr:last-child]:border-0">
          {children}
        </tbody>
      </table>
    </div>
  );
}
