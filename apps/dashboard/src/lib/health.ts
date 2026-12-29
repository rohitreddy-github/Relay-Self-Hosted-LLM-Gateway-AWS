import type { CircuitState, HealthEvent } from '@relay/shared';

export interface HealthSegment {
  state: CircuitState;
  from: string;
  /** Position and length as a share of the whole time. */
  startShare: number;
  share: number;
}

/** Turns changes, newest first, into the states between them. */
export function toHealthSegments(
  events: HealthEvent[],
  current: CircuitState,
  durationMs: number,
  now = Date.now(),
): HealthSegment[] {
  const start = now - durationMs;
  const inside = events.filter((event) => Date.parse(event.createdAt) > start).toReversed();
  // Before the first change in this time, the state was set by the change before it.
  const before = events[inside.length];
  const initial: CircuitState = before?.state ?? (inside.length > 0 ? 'closed' : current);
  const changes = [
    { state: initial, time: start },
    ...inside.map((event) => ({ state: event.state, time: Date.parse(event.createdAt) })),
  ];
  return changes.map(({ state, time }, index) => {
    const end = changes[index + 1]?.time ?? now;
    return {
      state,
      from: new Date(time).toISOString(),
      startShare: (time - start) / durationMs,
      share: (end - time) / durationMs,
    };
  });
}
