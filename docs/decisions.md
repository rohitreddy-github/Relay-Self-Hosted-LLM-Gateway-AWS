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

## D-009: Relay always streams from providers

Date: 2026-12-29 · Phase: P3
Context: failover and hedging depend on the time to the first token, also for clients that want the whole answer at once.
Decision: adapters implement only `chatStream`. For clients that do not stream, Relay collects the events and sends one response.
Consequences: one code path per provider. Models that cannot stream are not supported.

## D-010: Tool calls only on OpenAI-compatible providers

Date: 2026-12-29 · Phase: P3
Context: tool calls only need basic forwarding, and Gemini and Anthropic use different formats for them.
Decision: those two adapters refuse requests with tools, with an error that lets another target answer.
Consequences: routes for tool calls need at least one OpenAI-compatible target.

## D-011: Direct model names must be allowed by name

Date: 2026-12-29 · Phase: P3
Context: `provider/model` names bypass the configured routes and their strategy.
Decision: a key can use such a name only if its `allowed_routes` lists it. An empty list allows all routes but no direct names.
Consequences: failover rules cannot be bypassed by accident.

## D-012: Usage rows are written once

Date: 2026-12-29 · Phase: P3
Context: a batch can be saved while its confirmation gets lost, and it is then sent again.
Decision: a batch inserts requests and daily totals in one transaction, and only rows that were new count towards the totals.
Consequences: retries are safe. Records can still be lost if the database stays down for more than 10,000 requests or the process is killed.

## D-013: Limits when Redis is unavailable

Date: 2026-12-29 · Phase: P4
Context: rate limits and budgets are counted in Redis, which can be down.
Decision: rate limits fail open, with a warning and a metric. Keys with a budget, their own or their team's, are refused with 503.
Consequences: a Redis outage does not stop traffic, but it cannot cause unlimited spending either.

## D-014: Budgets reserve the estimated cost before the call

Date: 2026-12-29 · Phase: P4
Context: checking the spent amount first and adding the cost afterwards lets parallel requests exceed a budget together.
Decision: one script checks and reserves the estimate for the most expensive target. The real cost replaces it after the call.
Consequences: a budget cannot be exceeded by parallel requests, apart from answers that cost more than their estimate. A request can be refused although its real cost would have fitted. Counters live only in Redis, so they start at zero when Redis loses its data.

## D-015: Requests are validated before they are limited

Date: 2026-12-29 · Phase: P4
Context: the token limit needs the prompt length and `max_tokens`, which are only known after parsing.
Decision: parsing and route selection run before the limits, and both buckets are checked in one step.
Consequences: invalid requests do not use up a limit. A refused request takes nothing from either bucket.

## D-016: Integration tests live next to the code

Date: 2026-12-29 · Phase: P4
Context: integration tests need the gateway's internals to start several instances and change keys.
Decision: files named `*.int.test.ts` in `apps/gateway/src` run with `pnpm test:int` against PostgreSQL and Redis containers.
Consequences: `tests/` holds only suites that treat the system as a black box.

## D-017: What counts as personal data

Date: 2026-12-29 · Phase: P5
Context: patterns alone produce many false findings, for example every long number looks like a card.
Decision: cards, Aadhaar numbers and IBANs must pass their checksum. UPI ids must end in a known handle. The longest finding wins, then the more specific type.
Consequences: names, addresses and other free text are not detected. A ten-digit number that starts with 6 to 9 is treated as a phone number even if it is an order number.

## D-018: Placeholders typed by the client

Date: 2026-12-29 · Phase: P5
Context: a prompt can already contain text such as `⟦EMAIL_1⟧`.
Decision: such names are skipped when Relay numbers its own placeholders.
Consequences: an answer never shows a value where the client had written a placeholder.

## D-019: Tool calls are masked and restored as well

Date: 2026-12-29 · Phase: P5
Context: tool call arguments and tool results contain the same kind of data as messages.
Decision: they are masked like message text. Restored values are escaped, because arguments are JSON inside a string.
Consequences: tools receive the real values. Tool definitions are not masked, because they are parameters and not messages.

## D-020: Cached answers must fit the token limit of the new request

Date: 2026-12-29 · Phase: P6
Context: requests with similar `max_tokens` share a cache key, so a cut-off answer could be served to a request that allows a longer one.
Decision: a cut-off answer is reused only for exactly the same limit. A complete answer is reused if it is short enough for the new limit.
Consequences: slightly fewer hits, but never a wrongly shortened answer.

## D-021: Cache hits are free for limits and budgets

Date: 2026-12-29 · Phase: P6
Context: a hit uses no provider tokens and costs nothing.
Decision: the reserved tokens and money are given back. The request itself still counts towards the requests per minute.
Consequences: clients that repeat questions reach their token limit later. The response still reports the usage of the original answer.

## D-022: Unmasked requests never use the global cache

Date: 2026-12-29 · Phase: P6
Context: a key can switch masking off, and a route can share its cache between teams.
Decision: requests from keys without masking always use the cache of their own team.
Consequences: personal data cannot reach another team through a shared answer.

## D-023: Similarity threshold and guard of the semantic cache

Date: 2026-12-29 · Phase: P7
Context: "Delhi to Mumbai" and "Mumbai to Delhi" have a similarity of 0.99, so no threshold alone is safe. Without a guard, 16% of the near-misses in the evaluation were taken for the same question at the threshold that was first considered.
Decision: a hit needs a similarity of at least 0.89 and the same critical details: numbers, negation, names, quoted words, identifiers, units, opposites and direction. The guard was adjusted on one half of the data. That half suggested 0.88, which missed the target of 1% false hits on the other half, so the threshold was raised to 0.89.
Consequences: about a quarter of the paraphrases are not recognised and go to the provider. Details are in `reports/`. Routes that need more care can set a higher threshold of their own.

## D-024: Embeddings run inside the gateway

Date: 2026-12-29 · Phase: P7
Context: the semantic cache needs an embedding for each question that the exact cache does not know.
Decision: a quantized MiniLM model runs in two worker threads. On the development laptop, a short question took 2.4 ms (p50) and 3.8 ms (p95), a text of 200 words 24 ms and 42 ms. Computing and searching may take 50 ms each. Beyond that, the request goes on without the semantic cache.
Consequences: no provider sees questions only for caching, and there is no cost. The model is part of the image.

## D-025: Vector search with filters

Date: 2026-12-29 · Phase: P7
Context: pgvector applies filters after it has picked the nearest neighbours, so entries of a small team could stay hidden behind those of a large one.
Decision: connections use `hnsw.iterative_scan = strict_order`, which continues the search until enough rows pass the filter. This replaces the planned higher `ef_search`.
Consequences: needs pgvector 0.8 or newer.

## D-026: A wrong provider key leads to failover

Date: 2026-12-29 · Phase: P8
Context: the plan was to return HTTP 401 and 403 from a provider to the client, like other 4xx errors.
Decision: they open the circuit at once, and the request goes on to the next provider.
Consequences: an expired key at one provider stays invisible to clients. It shows up as an open circuit and in the log.

## D-027: Every gateway decides about its own circuits

Date: 2026-12-29 · Phase: P8
Context: changes are published in Redis, so other instances could follow them.
Decision: the messages are only for display. An instance does not open a circuit because of another one.
Consequences: a gateway with a broken network cannot switch off a provider for all others. Each instance needs a few failures of its own to notice an outage.

## D-028: Last-resort requests do not prolong the pause

Date: 2026-12-29 · Phase: P8
Context: when all circuits are open, every request tries one of the providers. If each failure doubled the pause, it would reach its maximum within seconds.
Decision: a failed last-resort request changes nothing. A successful one counts as the first of two successful trials.
Consequences: recovery is noticed early, and an outage still leads to pauses of the planned length.

## D-029: Failures after the first token count for the circuit

Date: 2026-12-29 · Phase: P8
Context: a provider that starts every answer and then breaks off would look healthy.
Decision: an answer that breaks off counts as a failure in addition to its successful start.
Consequences: a provider that breaks off half of its answers or more is left out after a few requests.

## D-030: Sessions are tied to the password

Date: 2026-12-29 · Phase: P9
Context: a signed session cookie stays valid until it expires, even after the password has changed.
Decision: the cookie contains a fingerprint of the password hash, which is compared on every request.
Consequences: changing the password signs out all other browsers. Each admin request needs one more database query.

## D-031: Trusted proxies are listed by address

Date: 2026-12-29 · Phase: P9
Context: login attempts are limited per client address, which a proxy passes on in `x-forwarded-for`. Trusting a fixed number of proxies lets clients who reach the gateway directly invent their address.
Decision: `TRUST_PROXY` lists the addresses or ranges of proxies. By default none is trusted.
Consequences: behind a load balancer, the setting must contain its address range. Otherwise all clients share one limit.

## D-032: Analytics read the request log

Date: 2026-12-29 · Phase: P9
Context: percentiles and minute-by-minute charts cannot be calculated from daily totals.
Decision: the usage endpoints read `requests`. The daily totals are used for budgets and spending.
Consequences: exact numbers for any filter. For millions of rows, long ranges will become slow and need a table with totals per hour.

## D-033: The dashboard uses React 19

Date: 2026-12-29 · Phase: P10
Context: the plan named React 18, which only gets security fixes now. All chosen libraries support React 19.
Decision: use React 19.
Consequences: fewer helpers such as `forwardRef`, and no upgrade right after the first release.

## D-034: The dashboard and the gateway share one origin

Date: 2026-12-29 · Phase: P10
Context: the plan had a `DASHBOARD_ORIGIN` setting that allows cross-origin requests from the dashboard. The session cookie is `SameSite=Strict`, and CloudFront will serve both parts under one address.
Decision: Vite in development, nginx in Docker and CloudFront on AWS forward `/admin` and `/v1`. The gateway sends no CORS headers, and the setting is removed.
Consequences: browsers refuse requests from all other websites. A dashboard on another domain would need CORS support first.

## D-035: Playground questions stand alone

Date: 2026-12-29 · Phase: P10
Context: the caches look at the whole conversation, so a repeated question inside a longer chat is a new request.
Decision: the playground sends each question without the earlier ones.
Consequences: asking twice, or in other words, shows the caches at work. The playground cannot hold a conversation.

## D-036: The chaos run uses a shorter circuit pause

Date: 2026-12-29 · Phase: P11
Context: a circuit stays open for 15 seconds at first, and twice as long after every failed trial. In a run of 3 minutes, the provider would be back long before the next trial.
Decision: the run sets `CIRCUIT_OPEN_MS=5000`. The report says so. The default stays at 15 seconds.
Consequences: the run shows failure and recovery. With the default, recovery from a long outage takes up to 2 minutes.
