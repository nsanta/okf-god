---
type: Service
title: Settlement Scheduler
description: "Opens and closes settlement cutoff windows on schedule so the Settlement Worker assembles and submits batches at the right times."
tags: [payments, settlement, scheduling]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2025-12-09" }
---

# Settlement Scheduler

## Overview

The Settlement Scheduler is the clock of the settlement pipeline. It decides when cutoff windows open and close for each currency and rail, marks the due windows on the settlement batch records, and lets the Settlement Worker do the actual assembly and submission. It holds no durable state of its own: the schedule is configuration, the batch records live on the ledger, and a restarted scheduler simply re-derives what is due.

Payments Core owns the scheduler alongside the rest of the settlement pipeline. It has no public API surface, no database, and no bank connectivity; its whole job is to fire windows at the right time and to be observable when it does not. Keeping the clock separate from the worker means timing policy changes (a rail moving its cutoff, a new currency) never touch the code that moves money.

## Architecture

The scheduler runs a single loop on a fixed cadence:

1. Load the cutoff configuration for every currency and rail from the Config Service, falling back to the last known good values when the config service is unreachable.
2. Compare each cutoff against the current time in the cutoff's own time zone.
3. For every window that has come due and is not yet marked, mark the window due on the batch records the worker watches.
4. Emit schedule metrics: window fired, marking latency, and any window that passed its grace period unmarked.

The loop is idempotent: marking a due window twice is a no-op because the batch record already carries the mark, so a scheduler restart or a temporarily duplicated pod cannot double-fire a cutoff. A window that fails its grace period pages the Payments Core rotation, because a silently missed cutoff turns into a merchant-visible settlement delay within hours.

Cutoff configuration example:

```yaml
cutoffs:
  - currency: USD
    rail: ach
    close: "16:00"
    tz: America/New_York
    grace_minutes: 5
  - currency: EUR
    rail: sepa_credit_transfer
    close: "10:00"
    tz: Europe/Amsterdam
    grace_minutes: 5
```

## Dependencies

- [Settlement Worker](settlement-worker.md "{type: depends_on}") -- assembles and submits whatever the scheduler marks due; the split keeps timing policy separate from money movement.
- [Config Service](config-service.md "{type: depends_on}") -- cutoff windows, grace periods and the kill switches that pause scheduling for a currency.

## SLOs and capacity

| Indicator | Target | Window |
| --- | --- | --- |
| Window marking punctuality | 99.9% of windows marked within their grace period | calendar month |
| Loop cadence | marks due windows at least once per minute | continuous |
| Config staleness | falls back rather than firing on unknown config; staleness alarm at one hour | continuous |

The scheduler is small by design: one to two pods, no horizontal scaling story, and load that grows with the number of currencies and rails, not with payment volume. Capacity reviews rarely touch it; the interesting scaling question is how many currencies the platform settles in, and that grows slowly.

## Failure modes

| Failure | Detection | Impact | First response |
| --- | --- | --- | --- |
| Config Service unreachable | Config staleness alarm | Schedule continues on last known good cutoffs | Usually transient; page Platform on-call if staleness passes the alarm window |
| Scheduler pod loss | Liveness probes | Due windows pause until the pod reschedules | Kubernetes restarts the pod; missed windows are marked on the next pass |
| Clock drift | NTP offset monitoring | Windows fire late or early relative to bank cutoffs | Alert on offset; hosts run automated clock checks |
| Duplicate window marking | Batch record conflict metrics | None; marking is idempotent | Investigate only if conflicts repeat |
| Kill switch left engaged | Switch state metric | A currency's windows stop firing | Reset the switch; replay missed windows with the worker runbook's coordination steps |

## Runbooks

The scheduler has no dedicated runbook. Batch and replay incidents are handled from the settlement batch runbook, which covers the Settlement Worker and coordinates any manual replay with this service's kill switches.

## Ownership

The scheduler is owned by Payments Core and paged on the same weekly PagerDuty rotation as the worker and the rest of the settlement pipeline. Cutoff configuration changes follow the [change management](../playbooks/change-management.md) playbook, because a cutoff change is a merchant-visible behavior change even though no code deploys.
