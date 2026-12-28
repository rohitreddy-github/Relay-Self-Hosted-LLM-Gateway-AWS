# Decisions

## D-001: Technology stack

Date: 2026-12-28 · Phase: P0
Context: the gateway spends its time on streaming I/O, needs atomic counters, and needs vector search without another service to run.
Decision: TypeScript on Node.js with Fastify, PostgreSQL 16 with pgvector, Redis 7, a React dashboard and AWS CDK.
Consequences: one language across the gateway, dashboard and infrastructure. CPU-heavy work such as embeddings must stay off the event loop.

## D-002: pnpm workspace scripts instead of Turborepo

Date: 2026-12-28 · Phase: P0
Context: the Turborepo binary for Windows is unsigned, and Smart App Control blocks it on the development machine.
Decision: use `pnpm -r run`, which already runs packages in dependency order.
Consequences: no task cache, which matters little for a workspace this small. No security setting has to be weakened.

## D-003: Node.js 22 as the target, TypeScript pinned to 5.9

Date: 2026-12-28 · Phase: P0
Context: the development machine has Node.js 24, and TypeScript 7 is current, but `typescript-eslint` 8 supports TypeScript below 6.1 only.
Decision: containers and CI run Node.js 22, `engines` accepts 22.22.1 or later, and TypeScript stays on 5.9.
Consequences: type-aware linting works. CI covers the target runtime while local runs use a newer one.

## D-004: Git hooks through simple-git-hooks

Date: 2026-12-28 · Phase: P0
Context: hooks must be installed automatically by `pnpm install`.
Decision: `simple-git-hooks` runs from `prepare` and calls the scripts in `scripts/hooks`, so there is no separate install script.
Consequences: one less script to maintain. `gitleaks` must be installed for commits to go through.

## D-005: Repository name and pushing after each phase

Date: 2026-12-28 · Phase: P0
Context: the repository already exists as `Relay-Self-Hosted-LLM-Gateway-AWS`.
Decision: use that name in documentation and in the AWS deploy role, and push `main` at the end of every phase.
Consequences: CI starts running as soon as the workflow is added in P13.

## D-006: PGlite for database unit tests

Date: 2026-12-29 · Phase: P2
Context: unit tests need real SQL, pgvector and the actual migrations, without waiting for a container.
Decision: unit tests run on PGlite, which is PostgreSQL compiled to WebAssembly. Integration tests still use the real PostgreSQL and Redis containers.
Consequences: schema and query mistakes show up in seconds. Concurrency and performance can only be judged in the integration tests.

## D-007: Provider secrets are limited to `*_API_KEY` names

Date: 2026-12-29 · Phase: P2
Context: a provider entry names the environment variable that holds its key, and entries can be edited in the dashboard.
Decision: only names ending in `_API_KEY` resolve.
Consequences: a provider entry cannot be used to send `SESSION_SECRET` or `DATABASE_URL` to another server.

## D-008: Additions to the data model

Date: 2026-12-29 · Phase: P2
Context: team limits, per-route cache settings and the timing waterfall need columns that the first table list did not have.
Decision: `teams` has default limits and budgets, `routes` has `global_cache` and `semantic_threshold`, and `requests` has a `timings` JSON column.
Consequences: these features need no later migration. `usage_daily.provider_name` is empty instead of null when no provider was called, because key columns cannot be null.
