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
