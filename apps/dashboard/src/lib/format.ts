const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

export const formatCount = (value: number) =>
  Math.abs(value) < 10_000 ? integer.format(value) : compact.format(value);

/** Small amounts keep enough digits to be told apart from zero. */
export function formatMoney(micro: number): string {
  const dollars = micro / 1e6;
  if (dollars === 0) return '$0';
  if (Math.abs(dollars) >= 1000) return `$${compact.format(dollars)}`;
  if (Math.abs(dollars) >= 1) return `$${dollars.toFixed(2)}`;
  return `$${dollars.toFixed(6).replace(/0{1,4}$/, '')}`;
}

export function formatMs(ms: number | null): string {
  if (ms === null) return '–';
  if (ms < 10) return `${ms.toFixed(1)} ms`;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatShare(part: number, total: number): string {
  if (total === 0) return '–';
  const percent = (part / total) * 100;
  if (percent > 0 && percent < 0.1) return '<0.1%';
  return `${percent.toFixed(percent === 0 || percent === 100 ? 0 : 1)}%`;
}

const time = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium' });
const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'medium' });
export const formatTime = (iso: string) => time.format(new Date(iso));
export const formatDateTime = (iso: string) => dateTime.format(new Date(iso));

export function formatAgo(iso: string | null, now = Date.now()): string {
  if (!iso) return 'never';
  const seconds = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86_400)} d ago`;
}

/** For form fields. An empty field means that there is no limit. */
export const microToInput = (micro: number | null) => (micro === null ? '' : String(micro / 1e6));
export const inputToMicro = (text: string) =>
  text.trim() === '' ? null : Math.round(Number(text) * 1e6);
export const inputToNumber = (text: string) => (text.trim() === '' ? null : Number(text));
