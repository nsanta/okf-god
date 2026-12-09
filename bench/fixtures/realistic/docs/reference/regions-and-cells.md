---
type: Reference
title: Regions and cells
description: "Where the Northwind Payments platform runs: the active AWS regions, the standby-only region, and the cell layout inside each cluster."
tags: [regions, infrastructure, aws]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-03-25" }
---

# Regions and cells

The platform runs on AWS out of three regions. Two serve traffic actively;
the third exists to hold standby capacity for the stateful services that need
a second home. Each service page states its own role in this layout.

## The regions

| Region | Role | What runs there |
| --- | --- | --- |
| us-east-1 | Primary active region | The single-writer services' primaries, most Postgres primaries, the full EKS fleet |
| us-west-2 | Second active region | Every stateless service in active mode, routing steered by health checks |
| eu-west-1 | Standby-only region | Standby capacity for the stateful services that keep one |

Stateless services - the gateway's read path, identity, the dispatcher, fraud
scoring, the config service - run active in both active regions and take
traffic in whichever region is healthy. Their state lives in stores whose
primaries sit in the primary region and replicate out, so a region evacuation
is a routing change, not a data problem.

Stateful services are deliberately asymmetric. The ledger keeps a single
active writer in the primary region; the standby ledger runs in the standby
region named on the [Ledger](../services/ledger.md) page and replicates
asynchronously, and that page - not this one - is the authority on where the
standby sits and how promotion works. Which region holds which standby is a
property of each service, recorded on its own page.

## Cells

Inside a region, a service does not run as one big deployment. It runs as
cells: small, complete slices of the service, each with its own quota of
replicas, alert scopes and share of the load. A cell is the unit of blast
radius: a bad deploy rolls one cell first, a noisy tenant's traffic lands on
one cell, and a capacity mistake starves one cell before it starves the
service.

Cells are created by the Helm release tooling and pinned by the EKS node
groups they run on. Kafka partitions are spread across cells so that a cell
losing its consumer group membership pauses only its own share of each topic.
No data store is owned by more than one cell: either the store is shared and
cells are stateless against it, or the store is sharded by cell and the shard
map is stable.

## Why a standby-only region

The standby region exists because asynchronous replication needs somewhere to
go that is not also serving traffic; a regional degradation would otherwise
consume both the active and the copy at once. Keeping it free of live traffic
keeps the [Multi-region standby](../decisions/multi-region-standby.md) decision
honest: the copy is a copy, and failover into it is a deliberate act followed
through the relevant runbook, drilled quarterly.

Failover between the active regions is automatic for stateless services and
manual for everything with a single writer. The
[On-call handoff](../playbooks/on-call-handoff.md) playbook carries the
region ownership notes so the engineer holding the pager knows which region's
dashboards are theirs.

## Related

- [Multi-region standby](../decisions/multi-region-standby.md) - the decision behind the layout.
- [SLO definitions](./slo-definitions.md) - how objectives are measured across regions.
- [Capacity planning](../playbooks/capacity-planning.md) - how cell and partition headroom are reviewed.
