---
type: Playbook
title: Vendor escalation
description: "Escalates bank and FX provider incidents through the right tier fast."
tags: [vendors, escalation, contacts]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-02-03" }
---

# Vendor escalation

When a bank rail or an FX provider degrades, the meter that matters is the merchant's, so escalation is tiered by blast radius rather than by politeness. This playbook says who to contact at which trigger and what to have ready; the contacts file says who, exactly, and on which number.

## When to escalate to a vendor

Escalate when the evidence points outbound: transfers acknowledged late or not at all across multiple merchants, FX quotes failing or drifting from their usual bands, or a provider status page contradicting what the panels show. Do not escalate on a single slow transfer; that is the payout runbook's ticket queue, not a vendor conversation, and a premature tier 2 call spends credibility the next real incident needs.

## Escalation tiers

| Tier | Trigger | Route | Expected first response |
| --- | --- | --- | --- |
| Tier 1 | One merchant, one delayed transfer | Support portal ticket to the provider | Same day |
| Tier 2 | Multiple merchants stuck, rail degraded | Named account manager, by phone | Within one hour |
| Tier 3 | Rail or provider outage affecting settlements | Around-the-clock escalation bridge | 15 minutes |

Have ready at every tier: the rail or provider account id, the transfer ids or quote request ids affected, the first and last observation timestamps, and what you have already ruled out on our side. A tier 3 call without those facts is a call that gets repeated.

```text
Vendor escalation call script:
- Who: <name, role, calling on behalf of Northwind Payments on-call>
- What: <rail or provider, account id, degradation observed>
- When: <first observation, last observation, current state>
- Evidence: <transfer or quote ids, dashboards already checked>
- Ask: <the specific action wanted, and the callback commitment>
```

## Bank partners

Meridian Clearing carries the domestic rails; Harborview Trust carries the cross-border wires. Both expect escalations from a named engineer, not from a group alias, so the Payments Core on-call places the call and the duty lead joins. Treasury operations owns the commercial relationship; keep them on tier 2 and above from the first call, because the technical and contractual conversations share a timeline whether we plan for it or not.

## FX providers

The FX Rate Service buys from the primary rate provider and fails over to the secondary on sustained quote failures. Provider-side degradation usually shows as quote latency or widened bands before it shows as errors, so the FX Rate Service's own dashboards are the escalation evidence. Rate disputes after an incident go to treasury operations with the quote logs attached; they are a commercial matter, not an on-call one.

## The contacts file

The named contacts, phone trees and the out-of-hours bridges for every tier live in the reference file at [Bank and FX provider emergency contacts](../reference/bank-contacts.md). Vendor management owns that file and updates it after every contract change; if a tier 2 call lands on a voice that no longer covers the account, say so in #platform-oncall so the file gets fixed the same day.

## Related

- [Payout transfers stuck in processing](../runbooks/payout-stuck-transfers.md) - the runbook that decides when a vendor call is warranted.
- [FX Rate Service](../services/fx-rate-service.md) - the quote health that evidences provider degradation.
- [Settlement Worker](../services/settlement-worker.md) - the batch flow a stalled rail delays.
