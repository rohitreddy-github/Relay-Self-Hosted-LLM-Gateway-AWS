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

P0 to P3 are pushed. "Partial" means the code is finished and its tests pass, but the container checks below are still open.

## Open issue: Docker does not start on the development machine

Status on 2026-12-29: waiting for a restart of the machine.

- Symptom: Docker Desktop stays on "starting" and then reports that it is unresponsive. `wsl` commands hang as well.
- Cause: the WSL virtual machine that Docker runs in is stuck. It had been up for more than two days, with a load average of 258.
- Tried without success: restarting Docker Desktop, terminating its WSL distribution, and `wsl --shutdown`, which never finishes.
- Not used: `wsl --shutdown --force`, because it can cause data loss.
- Fix: restart Windows with "Restart". "Shut down" is not enough while Fast Startup is on, because it restores the old system state.

## Next steps

1. Check that Docker and WSL respond.
2. Build the mock provider image, start Compose, and commit the Dockerfile, `.dockerignore` and Compose services. They exist only on the development machine so far.
3. Run migrations, seed and the gateway against the real PostgreSQL and Redis containers.
4. Mark P1 to P3 as done and start P4.

## Not verified yet

- P1: the mock provider's Dockerfile and Compose services have not been built.
- P2: migrations and seed pass against PGlite, but have not run against the PostgreSQL container.
- P2: the Redis client is tested against a mock and an unreachable server, not a real one.
- P3: the request path and usage writer pass end to end with the official OpenAI SDK, the mock providers and PGlite, but not yet with the containers.
- P3: provider fixtures are written from the public API formats, not recorded. The real providers are first called in P14.

## Still to build outside the phase list

- `POST /v1/embeddings` is a goal without a step of its own. It is planned together with the embedding work in P7.

## Deviations

- Turborepo is replaced by pnpm workspace scripts (D-002).
