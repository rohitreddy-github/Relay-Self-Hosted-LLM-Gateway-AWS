import { costMicro } from '../pricing/cost.js';
import type { Route, Target } from '../providers/registry.js';
import type { LatencyTracker } from './latency.js';

/** Expected size of a request, for comparing prices. */
export interface TokenEstimate {
  promptTokens: number;
  completionTokens: number;
}

/** The order in which the targets of a route are tried. */
export function orderTargets(
  { strategy, targets }: Route,
  estimate: TokenEstimate,
  latency: LatencyTracker,
  random: () => number = Math.random,
): Target[] {
  const byPosition = [...targets].sort((a, b) => a.position - b.position);
  switch (strategy) {
    case 'priority':
      return byPosition;
    case 'weighted':
      return weighted(byPosition, random);
    case 'cheapest':
      return sortBy(byPosition, (target) =>
        costMicro(target, estimate.promptTokens, estimate.completionTokens),
      );
    case 'lowest_latency':
      // Targets without enough samples come first, so that they get measured.
      return sortBy(byPosition, (target) => latency.averageMs(target) ?? -1);
  }
}

/** Draws the first target by weight. The others follow by weight as replacements. */
function weighted(targets: Target[], random: () => number): Target[] {
  const total = targets.reduce((sum, target) => sum + target.weight, 0);
  let ticket = random() * total;
  const first = targets.find((target) => (ticket -= target.weight) < 0) ?? targets[0];
  if (!first) return [];
  const others = targets.filter((target) => target !== first);
  return [first, ...sortBy(others, (target) => -target.weight)];
}

/** Keeps the given order for equal values. */
function sortBy(targets: Target[], value: (target: Target) => number): Target[] {
  return targets
    .map((target) => ({ target, value: value(target) }))
    .sort((a, b) => a.value - b.value)
    .map(({ target }) => target);
}
