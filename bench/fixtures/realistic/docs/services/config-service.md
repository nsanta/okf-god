---
type: Service
title: Config Service
description: "Holds service configuration and feature flags, served through a short-lived read-through cache."
tags: [config, flags, platform]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-03-03" }
---

# Config Service

## Overview

The Config Service is the single place where operational settings and feature flags live. Services read their thresholds, endpoints, toggles and rollout state from here instead of carrying them in environment files, so a behaviour change is a configuration revision, not a deploy. It is a small, read-heavy TypeScript service: writes are rare and reviewed, while reads are constant and cached.

Every service on the platform depends on it in some way, which is why its own failure behaviour is designed for degradation rather than outage: readers keep their last-known values, and the service stays boring on purpose.

## Architecture

- **Versioned store.** Every change is a new immutable revision with an author, a reason and a rollback target. Rollback is republishing the previous revision, never an in-place edit, so the audit trail stays append-only.
- **Read path.** Reads go through a read-through cache in Redis. The cache TTL is 60 seconds, so a merged change becomes visible everywhere within one TTL without explicit invalidation. Callers that need faster propagation watch the revision feed and refresh on notification.
- **Resolution.** Values resolve through a hierarchy: global defaults, then per-service overrides, then per-region overrides. The resolved value is computed on read and cached under the key it resolved for, which keeps the resolution rules in one place.

A flag definition, as stored in the repository and published through revisions:

```yaml
flag: fraud_score_async_mode
type: boolean
default: false
owner: risk
description: Switches scoring to asynchronous mode
```

## Dependencies

None at the service level: Config Service holds its own state and calls no other Northwind service at runtime. The dependency direction points the other way - every service on the platform reads from it, which is why the failure behaviour above leans on last-known values instead of failover. Its cache runs on platform infrastructure operated alongside the service, and there are no external vendors anywhere on the read path.

## Feature flags

Flags are typed booleans, numbers or enums. Every flag has an owner team and a description, and flags are reviewed quarterly; a flag nobody can explain is removed rather than left to rot. Flags exist so behaviour changes can be turned off without a deploy - that is the whole point, and the reason every description says what the flag does rather than when it was added.

| Flag | Type | Owner | Purpose |
| --- | --- | --- | --- |
| `fraud_score_async_mode` | boolean | Risk | Switches scoring to asynchronous mode |
| `notifications_sms_fallback` | boolean | Platform | Lets critical notifications fall back to SMS when email handoffs fail |
| `fx_secondary_provider_enabled` | boolean | Platform | Enables the secondary FX provider when the primary is degraded |
| `data_pipeline_strict_schema` | boolean | Platform | Rejects events that fail schema validation instead of routing them to the dead-letter queue |
| `webhook_hmac_enforce` | boolean | Platform | Requires HMAC-SHA256 signatures on every webhook delivery |

Flag changes follow the change management process. There is no automatic revert, because a flag that flips itself is worse than a flag that waits for a person; rollback is always an explicit revision with a reason attached.

## SLOs and capacity

| Indicator | Target | Notes |
| --- | --- | --- |
| Cached read p99 | 25 ms | Served from the read-through cache |
| Uncached read p99 | 80 ms | Cache miss or freshly published revision |
| Availability, 30 days | 99.99% | Reads dominate the error budget |
| Read throughput at peak | 8000 reads/s | Per region |

Peak write volume is a handful of revisions per day, so capacity planning is entirely a read-path problem. Because every consumer caches, a Config Service incident degrades propagation speed, not availability: consumers keep serving their last-known values for as long as the failure lasts, and the revision feed replays anything they missed once it returns.

## Failure modes

| Failure | Behaviour | On-call action |
| --- | --- | --- |
| Store outage | Reads serve the last-known snapshot; writes fail | Fail over the store; change work pauses until writes return |
| Cache stampede on cold start | Requests coalesce on the first miss per key | Expected after a cache restart; no action while latency holds |
| Stale propagation | Consumers lag the revision by up to one TTL | Expected; use the revision feed for anything urgent |
| Bad revision | A wrong value is live everywhere within one TTL | Roll back to the previous revision; note the incident in the change record |

## Runbooks

No dedicated runbook exists for this service. Pages go to the Platform rotation, and the handoff checklist lives in [On-call handoff](../playbooks/on-call-handoff.md).

## Ownership

- **Team**: Platform. The service follows the Platform weekly on-call rotation.
- **Escalation**: PagerDuty service `platform-config`; incidents are classified with the [severity definitions](../decisions/severity-levels.md).
- **Dashboards**: Grafana `config-service / reads`; alerts `ConfigReadLatency` and `ConfigStoreErrors` fire to PagerDuty.
- **Code**: `platform/config-service` in the monorepo; flag definitions under `platform/config-service/flags`.
