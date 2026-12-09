---
type: Design
title: Design docs
description: Where design-level changes to okf-god are decided before an issue is filed — a new pipeline stage, a job-file format, a dependency, a build step or a guardrail — and the EGM flow that produces each record with the maintainer at the gates.
tags: [design, process, egm, factory]
status: draft
generated: { by: "pi-agent/okf-god-research", at: "2026-12-07T12:57:04Z" }
---

# Design docs

Design-level changes to okf-god get a design doc here before an issue is filed: a new
pipeline stage, a job-file format, a dependency, a build step or a guardrail (the *Design
review* section of [`factory/project.md`](../../factory/project.md)). Everything else goes
straight to a `/factory-issue` issue.

An issue that adds one of those declares `Design-level: yes` and cites the record here;
`factory/bin/job issue check <n>` refuses it until the record is on `origin/main`, so a
record is committed and pushed *before* its issue exists.

## The process

The design docs are produced with [pi-elephant-goldfish](https://www.npmjs.com/package/pi-elephant-goldfish)
(EGM), with the maintainer at the gates. This is where EGM's interactive flow belongs: the
unattended pipeline (`/factory run`) never runs it.

1. `/egm-brainstorm <idea>` drills the idea into `concepts_brief.md`.
2. `/egm-draft <brief>` turns the brief into `design_draft.md`, a section at a time, with
   a human gate after each section.
3. `/egm-review <draft>` runs the Goldfish review: zero-context reviewers write per-stage
   reports and a consolidated one, with a Blocker / Major / Nit tally and a verdict.
4. `/egm-resolve <report>` settles every finding as CONTEST, ESCALATE, PROPOSE FIX or
   DECLINE; only approved edits reach the document.
5. Implement. Then `/egm-drift-report docs/designs` compares what landed with what was
   designed, and `docs/architecture.md` is updated from the result before a release.

The repo's `AGENTS.md` names `factory/egm` as EGM's artifact directory, so every brief,
draft and report of a design lands under `factory/egm/<feature-slug>/` (gitignored, local).
Keep the slug short and reuse it for every artifact of the same design. Only the record
under `docs/designs/` is committed. `docs/architecture.md` stays the summary: after a
design lands, fold its decisions into it.

A record may also be drafted by an agent for the maintainer's review (as the two below
were): it is then *proposed*, and nothing is built until the maintainer has walked it
through review and resolve.

## Designs

| Design | Status | Where |
|---|---|---|
| An advisory `okf_check` gate in `factory/checks.sh` | proposed; Goldfish pass pending (`/egm-review docs/designs/okf-check-gate.md`); issue to file once this record is on `origin/main` | `okf-check-gate.md` |
| SHACL shapes from the declared vocabulary, validated outside the runtime | proposed; Goldfish pass pending (`/egm-review docs/designs/shacl-validation-lane.md`); issue to file once on `origin/main` | `shacl-validation-lane.md` |
