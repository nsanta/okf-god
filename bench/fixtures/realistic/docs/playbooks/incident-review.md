---
type: Playbook
title: Incident review
description: "Runs the blameless review an incident owes once the page is over."
tags: [incidents, process, review]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-01-22" }
---

# Incident review

Every SEV-1 and SEV-2 incident at Northwind Payments gets a blameless review, and any incident the duty lead flags gets one regardless of severity. The clock comes from the [Severity definitions](../decisions/severity-levels.md "{type: reviewed_in}"): a review is due within the window the severity definitions set, and this playbook never extends or truncates that window; it only explains how to run the review well inside it.

## Why reviews exist

A review exists to make the next incident cheaper, not to assign feelings. Payments is a system where small causes compound through rails, batches and settlements into large effects, so the honest product of a review is usually a condition - a missing alarm, a confusing panel, a deploy step nobody owns - rather than a villain. The blameless rule is procedural, not decorative: the person closest to the failure almost always acted reasonably given what they could see, and if a human error sits at the end of the chain, the review asks what made that error easy. Reviews that punish people stop receiving honest timelines, and an incident review built on an incomplete timeline is worse than none.

SEV-3 and SEV-4 items land in the register and are swept at the quarterly review; they do not get a dedicated meeting unless the duty lead asks for one. The severity vocabulary itself, and who may declare what, is defined once in the severity decision and is not restated here.

## Which incidents get a review

| Severity | Review lead | Required participants | Output |
| --- | --- | --- | --- |
| SEV-1 | Engineering director on duty | Incident commander, service owners, support lead | Full review document |
| SEV-2 | Duty lead of the owning team | Incident commander, service owner | Full review document |
| SEV-3 | Service owner | None fixed | Register entry |
| SEV-4 | Any engineer | None | Register entry, swept quarterly |

The review lead is named during the incident, not after it, so the meeting has an owner the moment the page is over. If the incident spanned two teams, the severity definitions decide who leads; the losing team's duty lead attends as a participant.

## Running the review

### Collect before you meet

Pull the objective record first: the PagerDuty timeline, the Grafana panels for the affected window, the deploy records from GitHub Actions, and the support tickets that arrived during impact. Do this before the meeting so the session spends its minutes on causes rather than archaeology. Confirm customer impact numbers with support rather than estimating them on the call - a review whose impact numbers wobble under the first question loses the room, and the room is where action items get owners.

### The meeting

Sixty minutes, timeboxed, with the timeline projected. The lead states the blameless ground rules in one sentence and means them. The incident commander walks the timeline; every "why" is answered with a fact or a ticket, never with a shrug. The lead's most used intervention is stopping blame as it starts ("who pushed that?") and redirecting to conditions ("what made that deploy look safe?"). The meeting ends when every finding has an owner or an explicit accepted-risk decision, not when the hour does.

### Findings and action items

A finding is a condition that made the incident more likely, wider, or longer, stated so that fixing it is possible. Findings become action items with an owner, or they become accepted risks with a name attached to the acceptance. Both go in the document; silent acceptance is how the same incident recurs a quarter later with better lighting. Action items inherit urgency from the finding's severity, not from whoever argued hardest.

Watch the meeting's energy: a review that produces only quick fixes missed its slow causes. The most valuable action items are usually the uncomfortable ones - the panel nobody owns, the runbook step nobody has run in months, the approval that became a rubber stamp. The lead should leave the room with at least one action item that will take real work, or the incident was too small for a full review in the first place.

## Writing the document

```text
# Incident review: <one-line title>
Date: <yyyy-mm-dd>    Severity: <SEV-N>    Window: <start> to <end> (times in UTC)
Impact: <what customers experienced, in numbers support confirmed>
Timeline: <detection, first response, mitigation, recovery - each with a timestamp and owner>
Cause: <the technical cause, in the simplest honest sentence that survives five "why"s>
Contributing factors: <the conditions that made the cause likely>
What went well: <two or three specifics; reviews are not only autopsies>
Where we got lucky: <the thing that would have made this much worse>
Action items: <each with an owner and a ticket; due dates follow the severity definitions>
```

Keep the document to roughly a page of substance. The timeline is the part worth over-investing in: it is the record everyone else will read, and writing it usually surfaces one more contributing factor the meeting missed. Post the document in the incident channel first for corrections, then move it to the register unedited except for those corrections.

## The register

The register is one table of every review: id, date, severity, one-line cause, action item count, open count. The quarterly review reads the register for patterns - recurring cause classes, overdue action items, accepted risks that quietly stopped being accepted. When a pattern spans teams, the register entry links the reviews, and the engineering director decides whether the pattern deserves its own review.

## Related

- [On-call handoff](../playbooks/on-call-handoff.md) - where open incident threads travel between rotations.
- [Change management](../playbooks/change-management.md) - how the fixes a review proposes get shipped.
- [SLO definitions](../reference/slo-definitions.md) - the measurement language impact numbers use.
