---
type: Decision
title: API rate limits (v2)
description: "The current per-client request budget for the Northwind Payments API and how clients are throttled."
tags: [api, rate-limits, policy]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-04-08" }
---

# API rate limits (v2)

## Context

The [previous policy](./api-rate-limits-v1.md) set a single flat budget per
client. It worked when traffic was interactive, but batch jobs - statement
exports, reconciliation pulls, sandbox sweeps - began colliding with
merchant-facing traffic, and 429s spiked during the busiest hours. The old
policy also said nothing about how a client should behave when throttled, so
callers treated 429 as an ordinary error and hammered the gateway with tight
retry loops, which made the pile-ups worse.

## Decision

The default rate limit is 5000 requests per minute per client. The budget is
enforced per client, not per endpoint: a client is the API key or the OAuth2
client that the request authenticated with, and all of that client's traffic
shares one bucket.

Enforcement is a token bucket. Steady traffic at or under the budget is never
throttled; short bursts above it are absorbed while tokens last; a sustained
overrun earns 429s. A small number of endpoints carry tighter budgets because
of their cost, and those budgets are returned in the response headers on every
call, so clients never need to hard-code them.

### What counts as a request

Every authenticated call counts, including failed ones: a 400 and a 200 cost
the same, because the budget protects the gateway from work, not from
mistakes. Retries count individually, which is the intended incentive - a
client that backs off properly spends less budget than one that does not.
Requests rejected before enforcement, such as unauthenticated ones, cost
nothing, so the budget describes authenticated traffic only.

### Throttling behavior

A throttled request returns HTTP 429 with an error envelope whose `retryable`
flag is true, plus a `Retry-After` header carrying the number of seconds after
which the budget allows another request. Treat `Retry-After` as authoritative:
do not retry earlier, and do not retry in a tight loop. The pacing signals are
the same on every endpoint:

| Header | Meaning |
| --- | --- |
| RateLimit-Limit | The budget that applies to the authenticated client |
| RateLimit-Remaining | Requests left in the current window |
| RateLimit-Reset | Seconds until the window resets |
| Retry-After | Present on 429 only; when to try again |

## Consequences

- Clients should read the headers and pace themselves rather than discovering
  the budget through 429s; the recommended backoff pattern is in
  [Errors and retries](../guides/errors-and-retries.md).
- Batch jobs get their own client credentials where possible, so a statement
  export cannot starve checkout traffic.
- Tighter per-endpoint budgets, when introduced, are announced in the API
  changelog and surfaced through the same headers, never through documentation
  alone.
- 429 handling is part of every client library we ship, so integrations that
  use the libraries inherit correct behavior for free.
- Support runs on the headers: a merchant asking why they were throttled gets
  the answer from their own logs, because the budget and the remaining tokens
  were visible on every response.

```json
{
  "error": {
    "type": "rate_limited",
    "code": "too_many_requests",
    "message": "The client exceeded its request budget.",
    "retryable": true
  },
  "request_id": "req_7HbNvR2kQs"
}
```

## Status

Accepted in April 2026, replacing the retired v1 policy
([API rate limits (v1)](./api-rate-limits-v1.md)). The default budget and the
enforcement mechanism have been stable since adoption; per-endpoint tightening
remains the planned evolution path.
