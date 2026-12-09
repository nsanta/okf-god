---
type: Runbook
title: Fraud scoring latency burn
description: "Responds to latency burn on the fraud scoring path before authorization latency is at risk."
tags: [fraud, latency, on-call]
status: stable
generated: { by: "northwind-docs/risk", at: "2026-05-21" }
---

# Fraud scoring latency burn

Runbook for the Fraud Scoring. [Fraud Scoring](../services/fraud-scoring.md "{type: runbook_for}") scores every authorization the gateway submits and keeps the feature cache that makes scoring fast. This runbook covers latency burn: the scoring path running hot against its SLO until gateway authorization latency is at risk.

## Symptoms

Multi-window burn alerts fire on the scoring latency panel. The gateway dashboard shows authorization p99 climbing while its error rate stays flat - slow checkouts, not declined payments. The fraud feature cache hit ratio drops, which turns every score into a pile of feature fetches. Merchant complaints arrive as "checkout hangs", never as "we were blocked".

### Burn-rate thresholds

| Window | Burn threshold | Response |
| --- | --- | --- |
| 5 minutes against the 1 hour baseline | above 14.4 | Page the Risk on-call now |
| 30 minutes against the 6 hour baseline | above 6 | Page if it fires twice in a shift |
| 6 hours against the 3 day baseline | above 3 | Ticket for the morning review |

The absolute latency targets live on the Fraud Scoring page; this runbook reacts to burn against them, not to raw milliseconds on one panel.

## Impact

Scoring sits in the authorization path in the default posture, so its latency is the gateway's latency: burn here becomes abandoned checkouts at merchant sites within minutes. In the async posture the gateway pays only a queueing cost and scoring runs beside the path, trading a small delay in risk decisions for authorization speed. Which posture a segment runs in is set by a policy flag, and the two postures fail differently.

## Diagnosis

Check the fraud_score_async_mode flag first; when it is off, scoring blocks the authorization path.

That single check splits the diagnosis in two. Flag off: gateway latency and scoring latency are the same number, and the fix is capacity, cache warmth or a recent rollout. Flag on: scoring burn is a background concern and the gateway's own burn has a different cause - route to the gateway's 5xx runbook once scoring itself is healthy.

```bash
# Which mode is each region scoring in?
nwp flags get fraud_score_async_mode --region all

# Scoring health: pod age, queue depth, per-request score times
kubectl -n risk get pods -l app=fraud-scoring
kubectl -n risk logs deploy/fraud-scoring --since=15m | grep -E 'score_ms|queue_depth'

# Was the production model rolled recently? A fresh rollout runs cold.
nwp releases list --service fraud-scoring --last 3

# Feature cache behavior: hits, misses, evictions, hot keys
redis-cli -h fraud-feature-cache.rr.svc --hotkeys | head -20
redis-cli -h fraud-feature-cache.rr.svc info stats | grep -E 'keyspace_hits|evicted'
```

A cache miss storm after a failover or an eviction sweep is the most common shape: scoring is healthy, the cache is cold, and every authorization pays full feature fetches until the cache warms. A fresh rollout of the scoring service is the second most common shape; the new pods run cold until the model and its feature lookups warm, and the burn curve shows a step at the deploy time.

## Mitigation

Work the order below; each step is cheaper than the next.

```bash
# Scale scoring out if pods are saturated
kubectl -n risk scale deploy/fraud-scoring --replicas=10

# Warm the feature cache from a sample of recent authorizations
nwp fraud cache warm --sample 4000 --window 30m
```

Do not restart scoring pods to fix latency; restarts throw away warm caches and make the burn worse before it gets better. If a specific merchant segment's traffic shape changed and capacity cannot catch up, enabling async mode for that segment through the config service is a policy change, not an ops move: it needs the Risk team lead's sign-off in the flag change reason, and it should be revisited in the risk review once the burn clears.

## Recovery

Burn should fall inside two alert windows after the right mitigation. Before closing, confirm the async flag sits in the posture the Risk team intends - flipping it during an incident is a mitigation, not a cleanup step, and leaving it flipped silently changes risk policy. Record the episode in #risk-oncall with the top latency contributors; the weekly risk review reads them.

## Escalation

| Situation | Escalate to | Channel |
| --- | --- | --- |
| Burn past the 5 minute threshold twice in a shift | Risk staff engineer | #risk-oncall |
| Suspected bad model rollout | Risk team lead | #risk-models |
| Gateway failing authorizations, not just slowing | Payments Core on-call | #payments-oncall |
| Feature cache unavailable or evicting hard | Platform on-call | #platform-oncall |

## Related

- [Fraud Scoring](../services/fraud-scoring.md) - the scoring architecture, the cache and the production model's deployment history.
- [Payment Gateway 5xx spike](../runbooks/payment-gateway-5xx-spike.md) - when the gateway is failing rather than merely slow.
- [Config Service](../services/config-service.md) - where the async flag lives and how flag changes propagate.
- [SLO definitions](../reference/slo-definitions.md) - the burn-rate math the alerts use.
