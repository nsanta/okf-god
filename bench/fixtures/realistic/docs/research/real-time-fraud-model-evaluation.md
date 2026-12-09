---
type: Research
title: Real-time fraud model evaluation
description: "The running evaluation of candidate fraud scoring models against the deployed baseline, and the criteria a candidate must clear to be promoted."
tags: [fraud, models, risk]
status: draft
generated: { by: "northwind-docs/risk", at: "2026-06-03" }
---

# Real-time fraud model evaluation

This note tracks the current evaluation of candidate models for real-time
fraud scoring. It is a working document: the numbers here are evaluation
numbers, they change as the evaluation windows roll, and nothing here
promotes anything. The model currently serving scoring traffic, and its
deployment date, are recorded on the
[Fraud Scoring](../services/fraud-scoring.md) service page.

## The candidate under evaluation

The current candidate is `fraud-score-v4.3-rc1`, a retrained variant of the
deployed baseline with a wider feature window and a new velocity feature
group. It entered the pipeline in May 2026 and is in the shadow phase: it
scores live authorization traffic alongside the deployed model and records
its decisions without the gateway reading them. Shadow mode answers what
the candidate does under real traffic distribution and real feature
availability.

The candidate has cleared the offline gate. On labeled outcomes from the
preceding two quarters it improves recall in the review band while holding
the decline-band false-positive rate flat: catch more fraud without pushing
more good traffic into analyst queues.

## The evaluation pipeline

Candidates move through four phases, and each phase has a written exit
criterion before the next one can start:

1. **Offline training and backtest.** Trained on labeled outcomes; evaluated
   on a holdout the training process never saw. Exit: the candidate beats
   the deployed baseline on the pre-agreed metric set, and its calibration
   curve is monotonic in every band.
2. **Feature parity review.** Every feature the candidate reads must be
   computable on the scoring path within the latency budget, with a fallback
   when its source is degraded. Exit: the feature table is signed off by the
   feature cache owner.
3. **Shadow traffic.** The candidate scores without deciding. Exit: a full
   evaluation window with decision distributions inside the bands the
   offline phase predicted, and no p99 latency regression from the feature
   set.
4. **Promotion review.** The change record is written, the Risk team reviews
   the metrics monthly, and promotion follows the
   [Change management](../playbooks/change-management.md) process. Exit: a
   promotion decision, after which the service page - not this note -
   records what serves traffic.

### What the shadow window showed so far

The partial window is consistent with the offline numbers. Decision
distribution per band sits within two points of the offline prediction every
day so far, and feature latency adds only a small tail that the async
scoring path absorbs; the flag that moves scoring off the authorization path
is described on the service page. One gap is being fixed before the
candidate can exit shadow: under a provider-degradation replay, two velocity
features fell back to stale values instead of their defined fallbacks, which
would have widened the review band exactly where the fallback matters most.

## Criteria a promotion must clear

The promotion review holds the candidate against the baseline on:

- **Recall in the review band**, at flat false-positive rate in the decline
  band. Improvement that only comes from pushing volume into the analyst
  queue is not improvement.
- **Stability under drift.** Replayed against the last known distribution
  shift, the candidate's band boundaries must not need retuning within the
  review cadence.
- **Latency and fallback behavior on the scoring path**, because a model
  that cannot be served inside the budget will be bypassed under load.
- **Explainability.** Every score carries reason codes the analyst queue
  already consumes; a candidate whose reasons the queue cannot render is
  rejected.

## Open questions

- Whether the velocity feature group should be versioned separately from the
  model, so a feature fix does not require a full retraining cycle.
- Whether shadow windows can be shortened for candidates that retrain the
  deployed architecture rather than introduce a new one. The answer is no:
  both bad promotions in the program's history came from shortened windows.
- How late-arriving outcomes - chargebacks that resolve after the window
  closes - should be treated, and whether the labeled set should be frozen
  at review time or allowed to backfill.

## Related

- [Fraud Scoring](../services/fraud-scoring.md) - the service, the deployed model and the async flag.
- [Fraud scoring latency burn](../runbooks/fraud-scoring-latency.md) - what on-call does when the path burns.
- [SLO definitions](../reference/slo-definitions.md) - the measurement model behind the budget.
