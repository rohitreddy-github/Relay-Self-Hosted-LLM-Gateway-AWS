import { Counter, Registry } from 'prom-client';

export const metricsRegistry = new Registry();

export const redisFailures = new Counter({
  name: 'relay_redis_failures_total',
  help: 'Redis operations that failed, by purpose',
  labelNames: ['purpose'],
  registers: [metricsRegistry],
});

export const usageDropped = new Counter({
  name: 'relay_usage_records_dropped_total',
  help: 'Usage records lost because the queue was full',
  registers: [metricsRegistry],
});

export const piiUnresolved = new Counter({
  name: 'relay_pii_placeholders_unresolved_total',
  help: 'Placeholders in answers that did not belong to the request',
  registers: [metricsRegistry],
});

export const semanticSkipped = new Counter({
  name: 'relay_semantic_cache_skipped_total',
  help: 'Semantic cache lookups that failed or took too long',
  registers: [metricsRegistry],
});

export const circuitChanges = new Counter({
  name: 'relay_circuit_changes_total',
  help: 'Changes of provider circuits, by new state',
  labelNames: ['provider', 'state'],
  registers: [metricsRegistry],
});

export const upstreamAttempts = new Counter({
  name: 'relay_upstream_attempts_total',
  help: 'Provider calls, by result',
  labelNames: ['provider', 'result'],
  registers: [metricsRegistry],
});
