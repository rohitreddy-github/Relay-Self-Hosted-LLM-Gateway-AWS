import { createServer, type Server } from 'node:http';
import { collectDefaultMetrics, Counter, Histogram, Registry } from 'prom-client';
import type { RequestRecord } from '../pipeline/record.js';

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

const requestsTotal = new Counter({
  name: 'relay_requests_total',
  help: 'Authenticated requests',
  labelNames: ['route', 'provider', 'status', 'cache'],
  registers: [metricsRegistry],
});

const requestDuration = new Histogram({
  name: 'relay_request_duration_seconds',
  help: 'Time from the start of a request to the end of its answer',
  labelNames: ['route', 'cache'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
  registers: [metricsRegistry],
});

const requestOverhead = new Histogram({
  name: 'relay_request_overhead_seconds',
  help: 'The part of the duration that was not spent waiting for a provider',
  buckets: [0.001, 0.0025, 0.005, 0.01, 0.015, 0.025, 0.05, 0.1, 0.25],
  registers: [metricsRegistry],
});

export function observeRequest(record: RequestRecord): void {
  const { routeAlias: route, providerName, status, cache = 'none' } = record;
  requestsTotal.inc({ route, provider: providerName ?? '', status, cache });
  if (status !== 'ok') return;
  requestDuration.observe({ route, cache }, record.latencyMs / 1000);
  requestOverhead.observe(record.overheadMs / 1000);
}

/** Runs on a port of its own, so that the numbers are not reachable from the internet. */
export function createMetricsServer(): Server {
  collectDefaultMetrics({ register: metricsRegistry });
  return createServer((request, response) => {
    if (request.url !== '/metrics') {
      response.writeHead(404).end();
      return;
    }
    metricsRegistry.metrics().then(
      (text) => response.writeHead(200, { 'content-type': metricsRegistry.contentType }).end(text),
      () => response.writeHead(500).end(),
    );
  });
}
