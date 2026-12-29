# Progress

| Phase | Scope                                       | Status  |
| ----- | ------------------------------------------- | ------- |
| P0    | Repository, tooling, authorship guard       | Done    |
| P1    | Shared package and mock provider            | Done    |
| P2    | Gateway skeleton, config, database          | Done    |
| P3    | Providers and the basic proxy path          | Done    |
| P4    | Limits and budgets                          | Done    |
| P5    | PII masking                                 | Done    |
| P6    | Exact cache                                 | Done    |
| P7    | Semantic cache                              | Done    |
| P8    | Routing, circuit breakers, failover         | Done    |
| P9    | Admin API                                   | Done    |
| P10   | Dashboard                                   | Done    |
| P11   | End-to-end and chaos tests                  | Done    |
| P12   | Benchmarks and load                         | Next    |
| P13   | Docs, examples, CI, AWS code (not deployed) | Planned |
| P14   | Deploy and real providers                   | Planned |

## Verified against the containers

On 2026-12-29, on the development machine with Docker Compose:

- Both images build, and the stack starts from an empty database.
- Migrations and seed run against PostgreSQL 16 with pgvector and can be repeated safely.
- The daily totals match the sum of the single requests.
- Stopping the gateway in the middle of a stream lets the stream finish, saves its usage and exits with code 0.
- The gateway image contains the embedding model and answers paraphrases from the semantic cache. It is 450 MB in size, and the gateway used about 315 MB of memory after a few requests.
- The dashboard works from its container: sign in, create a key, ask in the playground, see the timing and revoke the key. An automated accessibility check (axe) found nothing on any page, in both themes. No page scrolls sideways at a width of 390 pixels.
- `pnpm test:e2e` passed five times in a row. `pnpm test:chaos` sent 3600 requests while one provider failed in three ways, and none of them failed for the client. See `reports/chaos-2026-12-29.md`.

## Known issues

- The gateway unit tests stalled twice on 2026-12-29 without printing which test was running. Ten or more later runs were clean, so the cause is unknown. No test timeout fired, which points to code that blocks the thread, possibly the in-process database. The suite now prints every test, so that the next stall can be located.

## Not verified yet

- Provider fixtures are written from the public API formats, not recorded. The real providers are first called in P14.

## Deviations

- Turborepo is replaced by pnpm workspace scripts (D-002).
