# Routing

A route is a name such as `relay/fast` that clients use as the model. It has a list of targets, each one a model at a provider.

## Which target comes first

| Strategy         | Order                                                                                                                                              |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `priority`       | By position.                                                                                                                                       |
| `weighted`       | The first target is drawn by weight. The others follow by weight.                                                                                  |
| `cheapest`       | By the expected cost of this request.                                                                                                              |
| `lowest_latency` | By the average time to the first token. Recent requests count more. Targets with fewer than 10 measurements come first, so that they get measured. |

Targets whose provider has an open circuit are left out. If that applies to all of them, Relay tries the one whose circuit opened first.

## When a provider fails

- **Failover:** if a call fails before the first token, Relay tries the next target. This covers connection problems, timeouts, HTTP 408, 429 and 5xx, and also 401 and 403, because a wrong key affects only one provider. Other 4xx answers go to the client as `upstream_error`, because the request itself is wrong.
- **Hedging:** if the first token takes longer than the provider's `ttft_timeout_ms`, Relay calls the next target as well and keeps the first call running. The first one to answer wins, and the other is cancelled. This happens at most once per request.
- **Limits:** a request makes at most 3 attempts (`MAX_ATTEMPTS`) and spends at most 20 seconds (`TOTAL_RETRY_BUDGET_MS`) looking for a provider that answers.
- **Busy providers:** a provider handles at most `max_concurrency` calls at the same time. A request waits up to 2 seconds for a free slot and then moves on to the next target.

## Circuit breakers

Every provider has a circuit, and every gateway instance decides about it on its own.

| State       | Behaviour                                                                                                                                                   |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `closed`    | Normal operation. Opens after 5 failures in a row, or when at least half of 10 or more requests failed within 30 seconds. HTTP 401 and 403 open it at once. |
| `open`      | No calls for 15 seconds (`CIRCUIT_OPEN_MS`).                                                                                                                |
| `half_open` | One trial request at a time. Two successes close the circuit. A failure opens it again for twice as long, up to 2 minutes.                                  |

A missing first token counts as a failure. A client that leaves does not. Changes are published on the Redis channel `circuit:events` and stored in `provider_health_events`.

## Known limitation: failures in the middle of an answer

Once the client has received the first token, Relay cannot switch to another provider without mixing two answers. If the provider breaks off then, the stream ends with an error event and `[DONE]`:

```
data: {"error":{"code":"upstream_interrupted", ...}}

data: [DONE]
```

Clients that did not ask for a stream get HTTP 502 with the same code. The request is logged with the tokens received so far.
