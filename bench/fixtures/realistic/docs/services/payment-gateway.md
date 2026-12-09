---
type: Service
title: Payment Gateway
description: "The public payments API of Northwind Payments: it authorizes, captures and refunds payments and keeps client retries safe with idempotency keys."
tags: [payments, api, gateway, idempotency]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-03-11" }
---

# Payment Gateway

## Overview

The Payment Gateway is the front door of the Northwind Payments platform. Every authorization, capture and refund a merchant moves over the public API at `https://api.northwindpayments.example` enters the platform here, on the current `/v2` path. The gateway accepts the request, checks it against fraud scoring, records the money movement on the ledger and publishes the events that settlement, webhooks and the data pipeline consume. The callers are merchant backends rather than browsers, so the API is designed for programmatic retries, explicit idempotency and predictable, machine-readable failures.

The service is written in Go. It runs on Kubernetes (EKS) in `us-east-1` with a stateless replica set in `us-west-2`, and it keeps working state in Postgres. Merchants authenticate with OAuth2 client credentials or an API key (`sk_test_` prefix in the sandbox, `sk_live_` in production); bearer tokens are JWTs with a one-hour TTL. The core endpoints:

| Endpoint | Purpose | Notes |
| --- | --- | --- |
| `POST /v2/payments` | Authorize a payment | Requires an `Idempotency-Key` header |
| `POST /v2/payments/{id}/capture` | Capture an authorization | Full or partial capture |
| `POST /v2/payments/{id}/refunds` | Refund a captured payment | Multiple partial refunds are allowed |
| `GET /v2/payments/{id}` | Read one payment | Strongly consistent read |
| `GET /v2/payments` | List payments | Cursor pagination |

Requests and responses are JSON over TLS. Errors use the platform error code taxonomy, and every mutating endpoint honors the `Idempotency-Key` header described in the Idempotency section below.

## Architecture

An authorization crosses five hops inside the platform:

1. The edge load balancer terminates TLS and enforces the client rate limits. The gateway does not own those numbers; it applies whatever the rate limit decision publishes (see Dependencies), so a limit change is a decision change rather than a gateway deploy.
2. The auth middleware validates the OAuth2 client credentials or API key against the Identity Service and checks the JWT bearer token.
3. The risk middleware calls Fraud Scoring synchronously, so scoring latency sits inside the authorization latency budget. The gateway waits rather than skips the check when scoring is slow.
4. The core authorization step reserves funds and asks the ledger to post the corresponding entries synchronously, before the response is built.
5. The gateway publishes an event on the `payments.authorizations` Kafka topic for downstream consumers.

Captures and refunds reuse hops 2 through 5 with different entry templates on the ledger. Provider routing, meaning which acquiring partner handles a given card range, is configured through the Config Service and cached locally; a cache miss falls back to the last known good values instead of failing the request, and a `config_fallback_active` gauge in Grafana shows when a shard is running on stale routing.

Example authorization request:

```json
POST /v2/payments
Idempotency-Key: 7d9c1f2a-4b8e-4f6a-9c2d-8e1b7a3f5c6d

{
  "amount": 12950,
  "currency": "USD",
  "merchant_account": "acct_5f2b91c8",
  "payment_method": { "type": "card", "token": "pm_9a1f84c2" },
  "capture": "automatic"
}
```

The response carries the platform payment id, the resulting state and the ledger entry references the reservation created:

```json
{
  "id": "pay_3f8a21de",
  "state": "authorized",
  "amount": 12950,
  "currency": "USD",
  "risk_score": 12,
  "ledger_entries": ["le_71c0ab39", "le_71c0ab3a"],
  "created_at": "2026-05-04T09:31:22Z"
}
```

## Idempotency

Every mutating endpoint honors an `Idempotency-Key` header. The gateway stores the key together with the first response it produced; a retry that presents the same key receives the stored response, with the same status code and body, instead of executing the mutation a second time. Idempotency keys are retained for 48 hours after the first response is stored. Once that window passes, the key is forgotten and the same key would execute as a fresh request, so batch jobs that replay older work must generate new keys rather than reuse them.

Keys are scoped per merchant account: the same key value presented by two different accounts creates two independent requests, and cross-account collisions are impossible by construction. While a first request with a given key is still in flight, a concurrent retry with the same key receives a conflict response instead of a duplicate execution.

Retention differs by store, and the two windows are easy to confuse. Raw API logs are retained for 90 days in the telemetry pipeline, which is much longer than the idempotency store keeps keys. The sandbox and production idempotency stores are separate, so a key used against the sandbox never collides with a production key.

## Dependencies

The gateway depends on three platform services:

- [Ledger](ledger.md "{type: depends_on}") -- every authorization, capture and refund posts balanced double-entry records synchronously before the response is built.
- [Identity Service](identity.md "{type: depends_on}") -- issues and validates the JWT bearer tokens and API credentials the gateway accepts.
- [Config Service](config-service.md "{type: depends_on}") -- supplies feature flags, provider routing weights and per-endpoint timeout budgets.

Rate limits are not configured inside the gateway. The numbers are owned by the decision below, and the edge applies exactly what that decision publishes.

- [API rate limits (v2)](../decisions/api-rate-limits-v2.md "{type: decided_by}") -- the edge load balancer enforces the client limits this decision defines.

## SLOs and capacity

The gateway is measured on availability and latency at the public edge, using the measurement conventions in the [SLO definitions](../reference/slo-definitions.md) reference.

| Indicator | Target | Window |
| --- | --- | --- |
| Availability, all `/v2` endpoints | 99.95% | calendar month |
| Authorization latency | p99 at or under 450 ms | rolling 1 hour |
| Capture and refund latency | p99 at or under 600 ms | rolling 1 hour |
| Server error rate (5xx) | under 0.1% | calendar month |

At the most recent service review the authorization endpoint's p99 is 400 ms, inside the target; p50 sits near 85 ms and p95 near 210 ms. Capture and refund run slightly behind authorization because they post to the ledger synchronously, but both hold inside their targets at current volume.

The gateway is sized for 3000 authorization requests per second per region, with tested headroom to 6000 after the last capacity review. Kafka producer partitioning for `payments.authorizations` is revisited at the quarterly capacity review alongside the rest of the platform's partition headroom. Burned error budget pages the Payments Core rotation through Prometheus alert rules.

## Failure modes

| Failure | Detection | Impact | First response |
| --- | --- | --- | --- |
| Ledger posting errors or latency | Posting error-rate and latency alerts | Authorizations fail closed rather than risk unrecorded money movement | Check the ledger dashboards; engage the Payments Core on-call if the ledger is degraded |
| Fraud Scoring latency | Risk middleware timeout counter | Authorization latency climbs; hard timeouts return a retryable error | Follow the fraud scoring latency runbook; the gateway waits rather than skips the check |
| Identity token issuance outage | Auth error-rate alert | Clients cannot mint new tokens; issued JWTs keep working until they expire | Run the identity token issuance runbook; the gateway needs no change |
| Config cache fallback | `config_fallback_active` gauge | Provider routing runs on last known good values | Usually self-heals; page Platform on-call if the gauge stays set |
| Postgres primary failover | Health probe flaps | Brief write unavailability; in-flight authorizations retry | Automated failover; verify idempotent replays still return stored responses |
| Edge rate limit breaches | 429 response rate | Clients are throttled, not failed | Point clients at the errors and retries guide |

## Runbooks

- [Payment Gateway 5xx spike](../runbooks/payment-gateway-5xx-spike.md) -- what to check first when server errors climb at the edge.

That is the only runbook that covers the gateway. Incidents that start in a dependency are run from that dependency's own runbook; the ledger keeps the reconciliation and failover runbooks on its service page, and the fraud scoring latency runbook lives on the Fraud Scoring page.

## Ownership

The gateway is owned by Payments Core. The team runs a weekly on-call rotation paged through PagerDuty, with handoffs following the [on-call handoff](../playbooks/on-call-handoff.md) playbook. Incidents are classified with the platform [severity definitions](../decisions/severity-levels.md), and review due dates follow those definitions rather than any gateway-local rule. Design proposals go through the Payments Core RFC channel; merchant-facing behavior changes are announced through the [API changelog](../reference/api-changelog.md) before they ship.
