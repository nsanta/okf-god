---
type: Playbook
title: Deploy checklist
description: "Ships a service deploy through canary stages with a clean rollback path."
tags: [deploys, helm, process]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-04-15" }
---

# Deploy checklist

Every service deploy at Northwind goes through GitHub Actions, ships as a Helm release, and walks the canary stages below before taking full traffic. The checklist exists so that a deploy at four in the afternoon on a Friday and a deploy on a quiet Tuesday look the same; the rollback path is part of the deploy, not a reaction to it.

## Before you deploy

Confirm the change ticket exists and matches what is shipping - a deploy that outruns its ticket gets sent back. Check the team's on-call is staffed for the soak windows, and that no incident freeze is active. Announce the deploy in the team's deploy channel with the service, the release tag and the expected soak; the channel is the record the incident review reads if anything goes wrong.

```bash
# Ship a canary revision of the webhook dispatcher
helm upgrade webhook-dispatcher ./charts/webhook-dispatcher \
  --namespace platform \
  --set image.tag=2026.04.15-r3 \
  --set canary.enabled=true

# Watch the release settle, then promote or roll back
helm status webhook-dispatcher -n platform
helm rollback webhook-dispatcher -n platform --wait
```

## What the pipeline runs for you

The pipeline is not a formality; it is the checklist made executable. Every release runs linting and the unit tests, builds the image once and promotes that same digest through every stage, and refuses to start a canary if the change ticket reference is missing. Two things it deliberately does not do: it does not run your rollback, and it does not read the panels for judgment calls. Gates that need judgment stay manual on purpose, because the failure modes worth catching at a gate - a slow leak in the error budget, an odd latency shape, an alert that fired and self-resolved - are exactly the ones a fixed threshold waves through. Watch the stages live anyway; the operator who only reads the final notification learns about the incident from a merchant.

## Canary stages

| Stage | Traffic share | Soak | Gate to next stage |
| --- | --- | --- | --- |
| 1 | 1% | 15 minutes | Error panels flat |
| 2 | 10% | 30 minutes | Error budget untouched |
| 3 | 50% | 1 hour | Panels green, no new alerts |
| 4 | 100% | - | Post-deploy note in the channel |

A stage gate is automatic where a panel supports it and manual where judgment is needed; the gate condition is written into the release pipeline so the difference is visible to everyone watching. Skipping stages is a change-management decision, not an operator's prerogative - it goes through the emergency path with the duty lead's approval, and the skipped gates are named in the ticket so the record matches what actually shipped.

## Promote and verify

Promotion takes full traffic; verification does not end there. Watch the service's golden panels for one soak window past promotion - error rate, latency, saturation, and the panels of the two downstream services the deploy touches most. Then post the post-deploy note: release tag, promotion time, panels green. The note is what the next on-call handoff reads when it asks whether this week's deploys are all the way landed.

## Rollback

Roll back first and diagnose later when the canary shows new 5xx, new latency burn or a crash loop; the gateway's 5xx runbook exists for exactly this judgment call, and it is cheaper to roll back twice than to explain once why a bad revision soaked to full traffic. Rollback is `helm rollback` with `--wait`, then verify the previous release's panels recover to baseline. A rollback is not a failure - shipping a bad revision and keeping it is the failure - but it does get a line in the change ticket so the cause gets found instead of retried.

After a rollback, post the rollback note in the same thread as the deploy announcement: what rolled back, which stage caught it, and the ticket that owns the fix. If the rollback itself misbehaves - a migration that cannot reverse cleanly is the classic case - stop and escalate rather than improvising, because a second change made mid-incident is the pattern incident reviews flag most often. Stateful deploys get this treatment before the first canary: a migration is rehearsed against a shadow dataset and its reversal is written down before the release ships, never after.

## Related

- [Change management](../playbooks/change-management.md) - the ticket and approval path every deploy starts from.
- [Payment Gateway 5xx spike](../runbooks/payment-gateway-5xx-spike.md) - the signals that say roll back now.
- [Severity definitions](../decisions/severity-levels.md) - when a deploy freeze applies and when it lifts.
