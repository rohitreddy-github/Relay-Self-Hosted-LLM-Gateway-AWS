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
