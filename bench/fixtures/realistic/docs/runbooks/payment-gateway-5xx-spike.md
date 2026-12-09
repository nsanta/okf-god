---
type: Runbook
title: Payment Gateway 5xx spike
description: "Triage for a sudden rise in 5xx responses from the public Payments API."
tags: [api, gateway, on-call]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-04-28" }
---

# Payment Gateway 5xx spike

Runbook for the Payment Gateway. [Payment Gateway](../services/payment-gateway.md "{type: runbook_for}") fronts the public Payments API at `https://api.northwindpayments.example/v2` and calls the ledger, identity and fraud scoring on every authorization. This runbook covers a sudden rise in 5xx responses.

## Symptoms

The 5xx rate panel for the API edge crosses its alert band and keeps climbing. Client engineers report failed authorizations, not merely slow ones. The status page component for the API degrades automatically once the rate is sustained. Support tickets arrive with `500`, `502`, `503` and `504` mixed together, which usually means a dependency, while a single dominant status usually means a gateway fault.

### 5xx classes and first looks

| Status | Usual meaning at the gateway | First look |
| --- | --- | --- |
| 500 | Unhandled error in a handler | Rollout recency, error hash in logs |
| 502 | A downstream closed early or answered garbage | Ledger and identity health |
| 503 | Load shedding or an open circuit | Circuit panel, edge counters |
| 504 | A downstream exceeded its deadline | Fraud scoring latency, ledger latency |

## Impact

Authorization failures block checkouts across every merchant at once, so impact scales with the spike's width, not just its length. Clients that send idempotency keys can retry safely: the gateway deduplicates those retries for the key retention window documented on the Payment Gateway page. Clients that do not send keys may double-submit on retry, and support should say so plainly when a spike lasts long enough for clients to write retry loops.

## Diagnosis

Split by status class first, then by route, then by rollout recency.

```bash
# Error mix by status and route
nwp gateway errors --window 15m --group status,route

# Rollout recency: most 500 spikes follow a deploy
kubectl -n payments rollout history deploy/payment-gateway | tail -5
kubectl -n payments logs deploy/payment-gateway --since=15m | grep 'level=error' | head -40

# Downstream health in one pass: ledger, identity, fraud scoring
nwp ledger health --region primary
nwp identity health
nwp fraud stats --window 15m

# Reproduce from outside with a canary key
curl -sS -o /dev/null -w '%{http_code} %{time_total}\n' \
  -H "Authorization: Bearer $(nwp ops token mint --key sk_live_canary_01)" \
  https://api.northwindpayments.example/v2/payment_intents?limit=1

# Error counts by status and code from the gateway's request log tables
kubectl -n payments exec deploy/pg-gateway -- psql -d gateway -c "
SELECT response_status, error_code, count(*) AS hits
FROM gateway_requests
WHERE occurred_at > now() - interval '15 minutes'
  AND response_status >= 500
GROUP BY 1, 2
ORDER BY hits DESC
LIMIT 15;"
```

Read the mix. A 500 spike right after a deploy is a bad rollout: roll back first and diagnose the diff later. A 502 or 504 spike follows a downstream - check ledger and identity health, then fraud scoring, and follow whichever runbook owns the failing dependency. A 503 spike is the gateway protecting itself: find which circuit opened and why, and check the edge's rate limiting counters; the limits themselves are specified in the rate limit decision, not here.

## Mitigation

In order: roll back a bad deploy, hold flapping circuits open deliberately, shed load only with the duty lead's approval.

```bash
# Roll the gateway back to the previous revision
kubectl -n payments rollout undo deploy/payment-gateway

# Hold an open circuit steady while the downstream is repaired
nwp gateway circuit set ledger --state open --ttl 10m --reason "INC-2455"
```

If the spike traces to a fraud scoring rollout, the Risk on-call owns the fix; coordinate rather than scaling or restarting scoring pods from the gateway side, because their cache warmth is the difference between burn and recovery for the whole authorization path.

## Recovery

The spike is over when the 5xx rate holds inside its band for two consecutive windows and the canary probe returns a 2xx. Expect a retry tail afterward: clients replay failed requests, the gateway deduplicates keyed retries for the window documented on the Payment Gateway page, and the tail shows up as elevated traffic without elevated errors. If customer impact crossed the severity bar in the severity definitions, open the incident review before the trail fades.

## Escalation

| Situation | Escalate to | Channel |
| --- | --- | --- |
| 5xx rate above the page band | Payments Core on-call | #payments-oncall |
| Ledger circuit open beyond 15 minutes | Ledger tech lead | #ledger-alerts |
| Fraud scoring driving 504s | Risk on-call | #risk-oncall |
| Edge or rate limiter misbehaving | Platform on-call | #platform-oncall |

## Related

- [Payment Gateway](../services/payment-gateway.md) - architecture, idempotency behavior and raw API log retention.
- [Fraud scoring latency burn](../runbooks/fraud-scoring-latency.md) - the 504 path and its own first checks.
- [Identity token issuance failures](../runbooks/identity-token-outage.md) - when 5xx masks an auth failure.
- [Error codes](../reference/error-codes.md) - the public error taxonomy to quote to client engineers.
- [API rate limits (v2)](../decisions/api-rate-limits-v2.md) - the current edge limits behind any 503.
