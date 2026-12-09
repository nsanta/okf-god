---
type: Playbook
title: On-call handoff
description: "Hands the weekly on-call rotation between engineers without losing open threads."
tags: [on-call, process, handoff]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-05-18" }
---

# On-call handoff

Platform and Payments Core each run a weekly on-call rotation, and each handoff happens Monday morning in the team's on-call channel, in writing, with a short call for anything that needs a voice. The handoff is a transfer of state, not a greeting: open incidents, watch items, paused deploys and merchant commitments all move, or they die quietly in the outgoing engineer's head.

## The written handoff

The outgoing on-call posts the handoff message before the call, so the incoming on-call reads first and asks second.

```text
Week of <date>: <outgoing> -> <incoming>
Open threads:
- <incident or ticket id>: <one line of state, next action, owner>
Watch items:
- <panel or job>: <why it might page this week>
Deploys: <paused or flowing; if paused, who owns resuming and under what condition>
Merchant commitments: <anything promised to a merchant, with the date promised>
Runbook notes: <anything this week taught us that the docs do not say yet>
```

The message is the record. If it is not in the handoff message, the incoming on-call is entitled to treat it as not on fire. Runbook notes matter more than they look: they are the raw material the documentation updates come from, and a handoff note that says "the drift alert double-fires after a promotion" should become a runbook edit before the week ends.

## What the incoming on-call does

Read the message, then spend fifteen minutes verifying it against reality: open incidents still open, watch items still quiet, panels still green. Ask the outgoing on-call the questions the message provokes, then take the pager. The handoff call exists for the questions, not for a recap of the week; anything that needs a monologue belongs in the message, where it survives past the call.

Three duties land immediately. Acknowledge every open incident by commenting on it, so each timeline shows continuity of ownership. Verify paging works by test-paging yourself once. Check that the escalation contacts for the services you now cover are still the ones in the runbooks, and fix any stale ones in place.

## Scheduling and swaps

| Team | Rotation | Handoff ritual | Channel |
| --- | --- | --- | --- |
| Platform | Weekly | Written handoff, then a 15 minute call | #platform-oncall |
| Payments Core | Weekly | Written handoff, then a 15 minute call | #payments-oncall |

Swaps are arranged in the channel, not in private messages, because the channel is the record the duty lead reads. A swap is confirmed when the incoming engineer says so in the thread; silence is not a swap. Time off mid-week follows the same rule: name the covering engineer in the channel, hand over with a written note, and hand back the same way. The duty lead keeps the schedule and resolves collisions, and both teams keep one primary and one secondary on the rota at all times.

## Escalation between teams

Platform and Payments Core escalate to each other through the on-call channels, not through individuals: pages go to teams, favors go to people. When an incident spans both - a gateway fault with a platform root cause, say - the severity definitions decide who leads, and the incident review afterwards untangles the seams. For Risk-owned services, contact the Risk team's primary responder through the internal directory; Risk coordinates its own coverage.

## Common handoff failures

Three failure shapes repeat. The silent thread: an incident discussed in a call but never written, so the incoming on-call sees a quiet channel and a live problem. The stale page: a watch item that resolved mid-week and still sits in the message, teaching the reader to skim. The orphaned promise: a merchant commitment that lives in the outgoing engineer's memory and nowhere else, so it fails exactly when neither engineer is watching. The written handoff prevents all three, which is why the message, not the call, is the handoff.

## Related

- [Incident review](../playbooks/incident-review.md) - what happens to the incidents a handoff carries.
- [Severity definitions](../decisions/severity-levels.md) - who leads when an incident spans teams.
- [Deploy checklist](../playbooks/deploy-checklist.md) - what a paused deploy needs before it resumes.
