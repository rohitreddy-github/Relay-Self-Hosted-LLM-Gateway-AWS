import { z } from 'zod';
import { defaultScenario } from './scenarios.js';
import { buildMockServer } from './server.js';

const env = z
  .object({
    PORT: z.coerce.number().int().default(4000),
    MOCK_NAME: z.string().default('mock'),
    TTFT_MS: z.coerce.number().min(0).default(defaultScenario.ttft_ms),
    TOKENS_PER_S: z.coerce.number().positive().default(defaultScenario.tokens_per_s),
    ALLOW_HEADER_CONTROL: z.enum(['true', 'false']).default('false'),
  })
  .parse(process.env);

const app = buildMockServer({
  name: env.MOCK_NAME,
  allowHeaderControl: env.ALLOW_HEADER_CONTROL === 'true',
  scenario: { ttft_ms: env.TTFT_MS, tokens_per_s: env.TOKENS_PER_S },
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close());
}

console.log(
  `${env.MOCK_NAME} listening on ${await app.listen({ port: env.PORT, host: '0.0.0.0' })}`,
);
