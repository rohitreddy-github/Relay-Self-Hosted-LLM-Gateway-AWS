import type { AddressInfo } from 'node:net';
import { afterAll, expect, it } from 'vitest';
import { createMetricsServer, observeRequest } from './metrics.js';

const server = createMetricsServer();
afterAll(() => server.close());

it('serves metrics in the Prometheus format and nothing else', async () => {
  observeRequest({
    id: 'x',
    apiKeyId: 'x',
    teamId: 'x',
    routeAlias: 'relay/fast',
    providerName: 'mock-a',
    status: 'ok',
    httpStatus: 200,
    stream: false,
    latencyMs: 120,
    overheadMs: 4,
    timings: {},
    createdAt: new Date(),
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const text = await (await fetch(`${url}/metrics`)).text();
  expect(text).toContain(
    'relay_requests_total{route="relay/fast",provider="mock-a",status="ok",cache="none"} 1',
  );
  expect(text).toContain('relay_request_overhead_seconds_bucket{le="0.005"} 1');
  expect(text).toContain('process_resident_memory_bytes');
  expect((await fetch(`${url}/`)).status).toBe(404);
});
