# Progress

| Phase | Scope                                       | Status  |
| ----- | ------------------------------------------- | ------- |
| P0    | Repository, tooling, authorship guard       | Done    |
| P1    | Shared package and mock provider            | Done    |
| P2    | Gateway skeleton, config, database          | Done    |
| P3    | Providers and the basic proxy path          | Done    |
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

## Verified against the containers

On 2026-12-29, on the development machine with Docker Compose:

- Both images build, and the stack starts from an empty database.
- Migrations and seed run against PostgreSQL 16 with pgvector and can be repeated safely.
- The daily totals match the sum of the single requests.
- Stopping the gateway in the middle of a stream lets the stream finish, saves its usage and exits with code 0.

## Not verified yet

- Provider fixtures are written from the public API formats, not recorded. The real providers are first called in P14.

## Still to build outside the phase list

- `POST /v1/embeddings` is a goal without a step of its own. It is planned together with the embedding work in P7.

## Deviations

- Turborepo is replaced by pnpm workspace scripts (D-002).
