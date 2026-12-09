---
type: Service
title: Notification Service
description: "Turns platform events into merchant-facing and internal notifications across email, SMS and push channels."
tags: [notifications, platform, events]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-04-14" }
---

# Notification Service

## Overview

The Notification Service converts platform events into messages that reach the right recipient on the right channel. Merchants receive payment confirmations, payout status changes, settlement summaries and compliance notices; internal recipients receive reconciliation exceptions, settlement anomalies and the daily operational digest. Three channels are supported: email through the external email provider, SMS through the messaging aggregator, and push notifications into the merchant dashboard. An in-app inbox is on the roadmap and is explicitly out of scope for the current design.

The service is written in TypeScript and runs on Kubernetes in us-east-1 and us-west-2. It has no public API surface: work arrives as events on the platform event backbone and as internal calls from the dashboard backend. Priorities are tri-level: critical messages such as compliance notices and payout failures go out ahead of everything else, standard messages follow, and digests are batched to a quiet hour in the recipient's time zone.

## Architecture

Events are consumed from the `ledger.events` and `payments.authorizations` topics by the `notification-service-events` consumer group. Processing is a straight pipeline:

1. **Route.** The event is matched against subscription rules to decide recipient, channel and priority. Unmatched events are dropped; silence is the default for anything a merchant has not subscribed to.
2. **Render.** The template renderer fills the versioned template for the recipient's locale. Templates are key-value substitutions with no user-written logic, so a render can only fail on missing variables or a bad version.
3. **Deliver.** The channel adapter authenticates to the provider, hands off the message and records the attempt together with the provider's reference.

State is durable and replicated across two zones: template versions, delivery attempts, suppression entries and per-recipient preferences all survive the loss of an availability zone. Failover between the two regions is automatic, and either region can carry the full event load on its own.

Delivery is idempotent per event. The triple of event id, recipient and channel is the dedupe key, and duplicates inside the dedupe window are dropped rather than re-sent. Replaying an old topic partition after an incident is therefore safe: it refreshes state without double-sending.

Templates are versioned YAML checked into the service repository and promoted through the normal deploy checklist. A template version is pinned per notification type, so a rollback is a redeploy of the previous version, never an edit in place:

```yaml
# templates/payout/settled/v3.yaml
id: payout.settled
version: 3
channel: email
priority: standard
locales: [en, de, fr]
subject: "Payout {{payout_id}} has settled"
body_ref: payout_settled_v3.html
variables: [payout_id, amount, currency, settled_at]
```

## Dependencies

The service has two runtime dependencies:

- [Identity Service](../services/identity.md "{type: depends_on}") - service-to-service calls carry identity-issued tokens. Channel adapters exchange credentials at boot and refresh them before expiry; a refresh failure stops handoffs for that channel only.
- [Config Service](../services/config-service.md "{type: depends_on}") - channel toggles, per-event throttles and suppression behaviour are read from the configuration service. When it is unreachable, the last-known values stay in force; toggles never flip on stale data.

Provider credentials live in the secrets manager and are injected by Helm at deploy time. They are rotated on the platform credential schedule and are not part of the configuration service state.

## SLOs and capacity

| Indicator | Target | Where it is measured |
| --- | --- | --- |
| Event-to-handoff p99 latency | under 5 s | `notification_handoff_seconds` in Grafana |
| Template render p99 | under 50 ms | `notification_render_seconds` |
| Provider handoff success, rolling 30 days | 99.9% | `notification_handoff_success` |
| Internal API availability, rolling 30 days | 99.95% | Prometheus blackbox probe |

The deployment is sized for 500 events per second at peak, with headroom for settlement-day spikes; autoscaling runs between 6 and 20 pods on consumer lag. Render capacity is deliberately overprovisioned relative to handoff capacity, because a slow provider must never cause templates to queue behind renders.

## Failure modes

| Failure | Behaviour | On-call action |
| --- | --- | --- |
| Email provider outage | Handoffs queue with backoff; alerts page on sustained queue growth | Consult the provider status page; throttle non-priority channels |
| Template render error | The event is parked in the failure stream with the render error attached | Roll back the template version, then replay from the failure stream |
| Config Service unreachable | Last-known toggles and throttles stay in force | Bring configuration back; no toggles change on stale data |
| Duplicate event | Dropped on the dedupe key | None; duplicates are expected during replays |

There is deliberately no automatic channel fallback. Moving a critical notification from email to SMS is a product decision, not a resilience behaviour, and stays behind the `notifications_sms_fallback` flag in the configuration service until product signs off. The failure stream is replayed with the tooling in the service repository; replay is idempotent for the same reason live delivery is, and a replayed batch never overrides a newer successful delivery.

## Runbooks

No dedicated runbook exists for this service. Paging and escalation follow the standard Platform rotation, and the handoff checklist lives in [On-call handoff](../playbooks/on-call-handoff.md). Provider-side incidents that need a human at the vendor go through [Vendor escalation](../playbooks/vendor-escalation.md).

## Ownership

- **Team**: Platform. The service follows the Platform weekly on-call rotation.
- **Escalation**: PagerDuty service `platform-notifications`; incidents are classified with the [severity definitions](../decisions/severity-levels.md).
- **Dashboards**: Grafana `notification-service / delivery`; alerts `NotificationHandoffSuccess` and `NotificationQueueGrowth` fire to PagerDuty.
- **Code**: `platform/notification-service` in the monorepo; templates under `platform/notification-service/templates` and changed only through the deploy checklist.
