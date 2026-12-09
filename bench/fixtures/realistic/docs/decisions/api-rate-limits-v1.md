---
type: Decision
title: API rate limits (v1)
description: "The retired flat request budget for the v1-era API; kept for history and for clients still migrating."
tags: [api, rate-limits, v1]
status: deprecated
superseded_by: ./api-rate-limits-v2.md
generated: { by: "northwind-docs/platform", at: "2025-11-04" }
---

# API rate limits (v1)

This decision is retired; the current decision is [API rate limits (v2)](./api-rate-limits-v2.md).

## Context

The v1 API served a small set of clients with predictable, interactive
traffic. A single flat budget per client was enough to protect the gateway,
and nobody needed per-endpoint granularity. The budget was enforced with plain
per-minute counting at the gateway, and a throttled response said nothing
about when the client could come back.

Every authenticated request counted against the same budget, retries included,
and there were no headers, no reset semantics, and no per-endpoint
differentiation. Reporting was a single daily counter per client, which was
enough to catch abuse and not enough to explain to a merchant why their export
job failed at nine in the morning while their dashboard worked fine.

## Decision

The default rate limit is 1000 requests per minute per client. The budget
applied uniformly to every endpoint and every authenticated client, measured
as plain request counts per minute at the gateway. Enforcement was fixed-
window counting with no burst absorption: a client that sent more than the
budget in one minute was throttled for the remainder of that minute regardless
of how quiet the next one was, and there was no distinction between
interactive and batch traffic. Throttled requests received HTTP 429 with a
bare body and no headers:

```json
{ "error": "rate limited" }
```

## Consequences

- Interactive clients rarely felt the limit; the first batch jobs did, and
  they felt it at exactly the wrong time of day.
- The bare 429 gave callers nothing to act on, which produced tight retry
  loops and made pile-ups worse instead of better.
- Client libraries shipped for v1 treated the bare 429 as a generic error, so
  integrations retried on their own timers, and the flat budget looked worse
  than it was.
- Per-endpoint costs differ enough that a flat budget is either too loose or
  too tight everywhere; that realization is what drove the v2 policy.

## Status

Deprecated in April 2026 when [API rate limits (v2)](./api-rate-limits-v2.md)
replaced it. The v1 measurement is no longer enforced; clients migrating off
v1 should read their headers-driven budget from the v2 policy instead of
assuming the old flat figure carried over. The v2 budget is enforced by a
token bucket rather than fixed-window counting, so pacing code written
against this policy will behave differently even at the same nominal volume,
and the response headers, not this document, are the contract.
