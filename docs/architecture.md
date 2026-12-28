# Architecture

Relay sits between applications and LLM providers and speaks the OpenAI-compatible API. Each request passes through these stages:

1. Authentication
2. Rate limits and budgets
3. Validation and normalisation
4. PII masking
5. Exact cache, then semantic cache
6. Routing with circuit breakers and failover
7. Provider call
8. PII restore and response
9. Usage, cost and cache writes, after the response

PostgreSQL with pgvector stores configuration, usage and the semantic cache. Redis holds the exact cache, rate-limit buckets and budgets.
