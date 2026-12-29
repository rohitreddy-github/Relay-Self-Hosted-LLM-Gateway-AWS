# Progress

| Phase | Scope                                       | Status  |
| ----- | ------------------------------------------- | ------- |
| P0    | Repository, tooling, authorship guard       | Done    |
| P1    | Shared package and mock provider            | Partial |
| P2    | Gateway skeleton, config, database          | Partial |
| P3    | Providers and the basic proxy path          | Partial |
| P4    | Limits and budgets                          | Next    |
| P5    | PII masking                                 | Planned |
| P6    | Exact cache                                 | Planned |
| P7    | Semantic cache                              | Planned |
| P8    | Routing, circuit breakers, failover         | Planned |
| P9    | Admin API                                   | Planned |
| P10   | Dashboard                                   | Planned |
| P11   | End-to-end and chaos tests                  | Planned |
| P12   | Benchmarks and load                         | Planned |
| P13   | Docs, examples, CI, AWS code (not deployed) | Planned |
| P14   | Deploy and real providers                   | Planned |

## Not verified yet

Docker does not start on the development machine at the moment, so these are open:

- P1: the mock provider's Dockerfile and its Compose services are written but not built, and not committed.
- P2: migrations and seed pass against PGlite, but have not run against the real PostgreSQL container.
- P2: the Redis client is tested against a mock and an unreachable server, not a real one.
- P3: the request path and usage writer pass end to end with the official OpenAI SDK, the mock providers and PGlite, but not yet with the containers.
- P3: provider fixtures are written from the public API formats, not recorded. The real providers are first called in P14.

## Still to build outside the phase list

- `POST /v1/embeddings` is a goal without a step of its own. It is planned together with the embedding work in P7.

## Deviations

- Turborepo is replaced by pnpm workspace scripts (D-002).
