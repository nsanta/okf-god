---
type: Research
title: Payout routing optimization
description: "How payouts could be routed across rails and destination banks to cut failures and cost, and what the orchestrator would need to decide it."
tags: [payouts, routing, research]
status: draft
generated: { by: "northwind-docs/payments-core", at: "2026-06-04" }
---

# Payout routing optimization

Today every payout follows the rail chosen when the merchant's bank
account was registered, and the orchestrator executes it. That is simple
and auditable, and it leaves value on the table: rails differ in cost per
transfer, failure rate for particular destination banks, and settlement
timing. This note surveys what it would take for the
[Payout Orchestrator](../services/payout-orchestrator.md) to choose a rail
per payout instead of per merchant; nothing changes until a decision says
so.

## Where the losses come from

The stuck-transfer pipeline starts with the rail. A transfer the rail
rejects late - accepted at submission, rejected after settlement closed -
is the expensive kind: the payout has already told the merchant it was on
its way, and reconciliation unwinds a provisional state. The failure
signals the orchestrator records, and the handling for transfers that
never reach a terminal state, are in
[Payout transfers stuck in processing](../runbooks/payout-stuck-transfers.md).

Three signals are visible today and unused for routing. Failure rate by
destination bank is computable from the transfer logs, which already name
the receiving bank, without new instrumentation. Cost by rail is
commercial data finance already holds; the gap is plumbing it into a
decision. Settlement timing - when funds actually arrive - is invisible
in the payout lifecycle until it shows up in support volume.

## The routing decision

A routing decision happens before rate locking and before risk gating,
and must respect the constraints the orchestrator already enforces:

1. **Eligibility.** The rail must support the destination account and
   currency. Account details that would fail at the rail are the subject
   of the verification work sketched in
   [Bank account verification](../guides/bank-account-verification.md),
   which this proposal depends on but does not include.
2. **Risk.** Whatever rail is chosen, the payout passes the same risk
   gate; routing never bypasses gating. A cheaper rail is not a safer
   rail.
3. **Rate locking.** Cross-currency payouts lock an exchange rate at
   submission through the [FX Rate Service](../services/fx-rate-service.md).
   Routing must happen before the lock: the lock is rail-specific, and
   re-locking after a reroute exposes the platform to the rate move.
4. **Auditability.** The chosen rail and the reason are recorded on the
   payout, so any dispute can answer "why this way" without archaeology.

## The cost of switching rails mid-flight

The expensive scenario is the retry. When a transfer fails and the
orchestrator retries, the retry could take a different rail - and the
merchant's experience of the payout is then two narratives, not one. The
current retry handling keeps the same rail for a bounded window, which keeps
the story coherent. Rerouting on retry is defensible only when the
failure signature names the rail, not the destination account: a bad bank
detail retried elsewhere fails again, polluting the failure profile of
both rails with one bad account.

That is the deepest dependency here: routing quality is bounded by
destination data quality, and rail-level routing without reliable account
verification learns the wrong lessons from its own failures. Verification
is sequenced first for exactly that reason.

## Recommendation

Sequence the work in three steps. First, ship the routing decision as an
observation-only shadow: choose a rail per payout, record it, act on
nothing, and evaluate after a full month whether the chosen rail
outperforms the registered one on failure rate and cost. Second, land destination
account verification so eligibility rests on checked data.
Third, enable routing for the currency pairs where the shadow data shows
a stable gap, and leave the rest on the registered rail. Each step is
independently reversible: the rollback for a bad rule is reverting to the
registered rail, kept to a one-line config change.

## Open questions

- Whether rail fees belong in the orchestrator's decision or in finance's
  monthly settlement of routing incentives.
- How settlement timing is priced in, and whether merchants may choose
  speed over cost.
- Whether the shadow phase needs a review of the payouts it would have
  routed differently.

## Related

- [Payout Orchestrator](../services/payout-orchestrator.md) - the execution path and its constraints.
- [Settlement Worker](../services/settlement-worker.md) - where conversion meets routing.
- [Payout](../reference/payout.md) - the lifecycle the decision sits above.
- [Integrating payouts](../guides/integrating-payouts.md) - what merchants see of this.
