---
type: Service
title: Fraud Scoring
description: "Scores card authorizations for fraud risk and returns an approve, review or decline decision to the gateway."
tags: [fraud, risk, scoring]
status: stable
generated: { by: "northwind-docs/risk", at: "2026-03-20" }
---

# Fraud Scoring

## Overview

Fraud Scoring evaluates every card authorization on the platform and returns a decision: approve, review or decline. The decision is one input to the [Payment Gateway](../services/payment-gateway.md) authorization flow, alongside limits and static rules; the gateway makes the final call. A review decision routes the authorization into the analyst queue, where a person approves or declines it and the outcome feeds back into model training.

Scoring runs in two modes. By default it runs synchronously inside the authorization flow: the gateway waits for the score before it responds to the merchant. In asynchronous mode, authorizations proceed without waiting and the score is attached afterward for the review queue. Which mode is in force is controlled by the `fraud_score_async_mode` flag on the [Config Service](../services/config-service.md).

The service is written in Python and is owned by the Risk team, which also trains and evaluates its models. Platform contributes to the dashboards, the alerts and the operational runbook, because scoring sits directly on the authorization path and its latency is the gateway's problem too.

## Architecture

Scoring is deployed as two pieces: the scoring API, which assembles features and returns decisions, and the model server, which turns a feature vector into a score. Both run in us-east-1 and us-west-2; the feature cache is regional and warms independently in each.

- **Scoring API.** The gateway calls the scoring endpoint with the authorization context and gets a decision back inside the scoring budget. The endpoint is stateless and scales horizontally; decisions are logged with the feature vector so any score can be explained later.
- **Feature cache.** Velocity and device features are precomputed from the `payments.authorizations` Kafka topic by the `fraud-scoring-features` consumer group and held in the Redis feature cache. Cache misses fall through to on-demand computation, which costs latency, not correctness.
- **Model server.** Holds the current model artifact and scores feature vectors. Artifacts are built by the training pipeline, evaluated offline, then promoted through shadow traffic and a canary before they take live traffic.
- **Decision bands.** The raw score is mapped to approve, review or decline by thresholds per merchant segment. Thresholds come from configuration and change without a deploy; a promotion re-tunes them so the review rate stays inside its target band.

The score response carries the decision, the band and reason codes that both the analyst queue and the dispute flow read:

```json
{
  "authorization_id": "auth_9f31c2",
  "score": 0.17,
  "decision": "approve",
  "band": "low",
  "reason_codes": ["velocity_card_normal", "device_known"],
  "latency_ms": 38
}
```

## Models

### Production model

The model in production is fraud-score-v4.2, deployed on 2026-03-14. It replaced the previous major version after a four-week shadow run in which both models scored the same live traffic without the candidate deciding anything, and the thresholds were re-tuned at promotion so the review rate stayed inside its target band. The artifact is pinned in the model registry; rolling back means redeploying the previous artifact, which stays published until the next promotion has settled.

### Feature families

| Family | Examples | Source |
| --- | --- | --- |
| Velocity | Card, merchant and IP attempt counts over sliding windows | Feature cache |
| Device | Fingerprint reputation, first-seen age | Feature cache |
| History | Chargebacks, prior declines, payout returns | Warehouse extracts loaded nightly |
| Transaction | Amount, currency, merchant category, instrument age | Request context |

Feature families are versioned together with the model that consumes them. A model artifact names the feature set it expects, and the scoring API refuses to serve with an artifact whose feature set is not registered, which makes a mismatched promotion impossible rather than merely unlikely.

### Evaluation and rollouts

Candidate models are evaluated offline on labeled outcomes, then in shadow traffic where they score without deciding. Promotion follows the change management process, and the current offline evaluation is tracked in [Real-time fraud model evaluation](../research/real-time-fraud-model-evaluation.md). The Risk team reviews model metrics monthly: decision rates per band, review-queue load, dispute outcomes and drift in the feature distributions. A drift finding does not roll a model back by itself, but it opens a change record.

## Dependencies

- [Config Service](../services/config-service.md "{type: depends_on}") - operating mode, per-segment thresholds and feature toggles are read from configuration, with last-known values cached for when it is unreachable.
- [Identity Service](../services/identity.md "{type: depends_on}") - calls to the scoring API authenticate with identity-issued service tokens; the model server accepts internal traffic only.

## SLOs and capacity

The scoring p99 is 120 ms measured at the scoring endpoint, of which feature assembly is the largest single component. Model inference must stay under half the budget; when the model server cannot answer in time, the authorization falls back to the static rules engine and the miss is recorded for the model review.

| Indicator | Target | Notes |
| --- | --- | --- |
| Scoring p99 | 120 ms | At the scoring endpoint, including features |
| Scoring p50 | 40 ms | Cache hit path |
| Model server p99 | 45 ms | Inference only |
| Feature cache hit rate | above 98% | Measured per region |
| Availability, synchronous path, 30 days | 99.99% | Excludes fallback windows |

Peak load is 1500 scores per second on settlement days. The API scales horizontally; the model server is sized so that losing one region moves the whole load to the other without breaching the latency budget.

## Failure modes

| Failure | Behaviour | On-call action |
| --- | --- | --- |
| Feature cache degraded | Hits fall through to on-demand computation; latency rises before errors do | Watch the burn-rate alerts; sustained burn is covered by the runbook below |
| Model server timeout | Score falls back to the static rules engine for that authorization | Inspect the most recent artifact promotion, then the model server dashboards |
| Consumer group lag | Feature freshness drops; the cache hit rate falls with it | Scale the consumer group; replay is safe |
| Config unreachable | Last-known thresholds and mode stay in force | Bring configuration back; thresholds never reset to defaults |

Latency is the failure mode that pages most often, because the synchronous path turns slow scoring into slow authorizations. Sustained latency burn has its own runbook; short breaches inside the error budget are left to burn down on their own, and the regular operational review looks at burn trends rather than individual breaches.

## Runbooks

[Fraud scoring latency burn](../runbooks/fraud-scoring-latency.md) covers sustained latency burn on the synchronous scoring path: how the burn-rate alerts page, how to tell feature assembly from model inference, and the load-shedding steps in order.

## Ownership

- **Team**: Risk. Scoring pages route to the Risk on-call.
- **Escalation**: PagerDuty service `risk-fraud-scoring`; incidents are classified with the [severity definitions](../decisions/severity-levels.md).
- **Dashboards**: Grafana `fraud-scoring / scoring`; alerts `FraudScoringLatencyBurn` and `FraudFeatureCacheHitRate` fire to PagerDuty.
- **Code**: `risk/fraud-scoring` for the service, `risk/fraud-models` for training pipelines and artifacts.
