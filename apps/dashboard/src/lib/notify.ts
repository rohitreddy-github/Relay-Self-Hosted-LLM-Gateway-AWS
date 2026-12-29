import { useSyncExternalStore } from 'react';

const SHOWN_MS = 4000;
let message = '';
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function show(next: string): void {
  message = next;
  for (const listener of listeners) listener();
}

/** Confirms at the bottom of the page that something has been done. */
export function notify(next: string): void {
  clearTimeout(timer);
  show(next);
  timer = setTimeout(() => show(''), SHOWN_MS);
}

export function useNotice(): string {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => message,
  );
}
