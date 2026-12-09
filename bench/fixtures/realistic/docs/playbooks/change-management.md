---
type: Playbook
title: Change management
description: "Classifies changes and routes them through the right approval and window."
tags: [changes, process, approvals]
status: stable
generated: { by: "northwind-docs/platform", at: "2025-12-08" }
---

# Change management

Northwind classifies every operational change into four types, and the type decides the approval, the window and the record. The system is deliberately light: the point is that money-path changes get a second pair of eyes and a calm window, not that every flag flip waits for a committee.

## Change types

| Type | Examples | Approval | Window |
| --- | --- | --- | --- |
| Standard | Flag flips, dashboard edits, runbook updates | None; audited by the config service | Any time |
| Normal | Service deploys, queue reconfigurations | One peer review on the ticket | Business hours |
| Major | Schema changes on money tables, new bank rails, key rotations | Two reviewers plus the duty lead | Tuesday or Thursday afternoon |
| Emergency | Incident mitigation of any kind | Duty lead, review after the fact | Any time |

The examples are the boundary, not the loophole: a change that looks like a Standard type but touches a money path is a Major type. When in doubt, classify up; the cost of over-approval is minutes, the cost of a bad schema change on the ledger is a quarter of remediation and an uncomfortable audit.

## Windows

Business-hours windows exist because attention is a resource, and the reviewers a Major change needs are the same people who respond to pages. Major changes land in the afternoon windows so the owning team, the duty lead and the reviewers are all awake and unpanicked. Deploys freeze during SEV-1 incidents across every team; the freeze lifts when the incident commander says so, not when the incident looks quiet. The deploy checklist carries the mechanics of resuming after a freeze, including which gates to rerun.

The windows are also a promise to the teams that approve. A Major change submitted into a Tuesday window gets its two reviewers and the duty lead in the room, awake, with the rest of the day free for the fix it might need. A Major change submitted outside the windows waits, unless it is genuinely urgent, in which case it stops being a Major change and starts being an Emergency one with the duty lead's name on it. Renaming the type to skip the window is the misuse the register review catches first.

## Emergency changes

An emergency change is any change made to stop or shrink an incident: scaling a deployment, pausing a producer, flipping a flag under load. The duty lead approves it in the incident channel, the change is logged with the incident id, and the after-action is folded into the incident review. An emergency change that becomes permanent converts to a Major change once the page is over; drifting from emergency to permanent without a ticket is the failure mode this process exists to prevent, and it is the first thing the register review looks for.

## Changes that arrive sideways

Some changes do not start as tickets. An auditor asks for a retention adjustment, a bank updates a certificate, a cloud provider retires an instance type - each of these is a change with the same approval rules and no obvious owner. The rule is that the first engineer to notice drafts the ticket and classifies it, and the duty lead assigns the owning team from there. Retyping a change after work has started needs a note in the ticket saying what the reclassification changed, because an approval granted for a Standard change does not cover the Major change it quietly became.

## The record

Every change above Standard type has a ticket that states what will change, why, the rollback, and who approved it. The ticket is the artifact auditors and reviews read; chat messages are not the record. Link the ticket from the deploy, the incident, or the review that motivated it, so the chain from cause to fix is walkable a quarter later without archaeology.

```text
Change ticket: <id>
Type: Standard | Normal | Major | Emergency
What changes: <one paragraph, plain language>
Why now: <the incident, finding or requirement that motivates it>
Rollback: <the exact undo, or "not reversible" with the mitigation stated>
Approvals: <who reviewed, and when>
```

## Related

- [Deploy checklist](../playbooks/deploy-checklist.md) - the mechanics a Normal change walks through.
- [Incident review](../playbooks/incident-review.md) - where emergency changes get their after-action.
- [Severity definitions](../decisions/severity-levels.md) - what triggers a deploy freeze.
