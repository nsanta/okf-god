---
type: Design
title: "Design: an advisory okf_check gate in factory/checks.sh"
description: Print okf_check findings for every concept in the bundle as an advisory step of factory/checks.sh, warn-only from day one, with an evidence-driven upgrade to a diff-aware gate that fails on new errors only.
tags: [design, okf_check, gate, factory, documentation]
status: draft
generated: { by: "pi-agent/okf-god-research", at: "2026-12-07T12:57:04Z" }
---

# Design: an advisory `okf_check` gate in `factory/checks.sh`

Status: proposed (2026-12-07). Drafted by an agent for the maintainer's review; nothing is
implemented. Design-level: a guardrail on a protected path. Goldfish pass pending:
`/egm-review docs/designs/okf-check-gate.md`, then `/egm-resolve`. The tracking issue is
filed once this record is on `origin/main`.

**Review record.** _Pending._

## Context

`factory/checks.sh` is the gate every job passes before review: `npm run typecheck`,
`npm test`, the bench vitest run and the bench typecheck — "exit 0 only when the branch is
fit to review". It is a protected path (`protected_paths` in `factory/config.json`), so the
pipeline's agents never edit it.

The repository's documentation is itself an OKF bundle: `docs/architecture.md`, the
`docs/research/` notes and the `docs/designs/` records carry `type:` frontmatter, and
okf-god indexes 24 concepts in 4 types. `okf_schema` reports 16 untyped links and 3
unresolved edges on it. `okf_check` reports a broken link, a malformed lifecycle value or a
missing `type` — but only when someone runs it on that file.

Issue #25 (a notification when a concept is written) covers the moment of writing inside a
pi session. It does nothing for a pull request that edits documentation from a job worktree
— the factory's builders and forger write `docs/architecture.md` on nearly every job, since
*Done means* requires it — nor for a human editing in an editor. A broken link or a
malformed `stale_after` introduced in `architecture.md` is invisible to every check in the
gate today.

## Goals

- Every job's gate shows the documentation findings of the bundle it builds — errors,
  warnings and infos per concept, with a one-line summary — without changing what "fit to
  review" means.
- The documentation debt becomes a number on `main`, so the upgrade to a failing gate is
  decided on evidence, not taste.
- Zero new dependency: the gate stays a shell script calling the repository's own modules
  through the loader pi ships.

## Non-goals

- Failing the gate on documentation findings (a later decision; D3 names the criteria).
- Blocking a merge; the step is advisory output.
- Fixing or formatting documents.
- Replacing #25: the two are the same check at two moments (writing, and review).

## Decisions

- **D1 — One script, the gate calls it.** `scripts/okf-check-all.ts`, run with `npx tsx`
  (Node refuses type stripping under `node_modules`, per `factory/project.md`), scans the
  catalog exactly as the extension does (`loadConfig` → `resolveRoots` → `scanCatalog`,
  the vocabulary and graph built once), runs `checkDocument` on every entry, prints one
  line per finding — `[severity] code (path:line): message` — capped at 20 findings per
  severity with a `… and N more` line, and ends with
  `okf-check: E errors, W warnings, I infos across C concepts (advisory)`. It exits 0 after
  printing findings and non-zero only when it cannot run (a scan failure), so the gate can
  call it plainly and still never fail on content. Its `main` is separated from a pure
  `checkAll(...)` so the test never runs `tsx`. Not a tool: the model already has
  `okf_check`; the gate is for humans and the pull request.
- **D2 — Warn-only from day one.** `factory/checks.sh` gains, after the bench typecheck, a
  banner `== okf-check (advisory) ==` and the script. The gate's exit status is unchanged.
  Permissive conformance (OKF §11) holds at the gate too: infos, warnings and, for now,
  errors never fail a build.
- **D3 — The upgrade is evidence-driven.** The gate may fail on *errors only* once two
  conditions hold on `main`: the bundle's error count is 0, and a diff-aware mode exists
  (`--changed <base>`: only concepts the branch touched, resolved through the catalog). The
  gate then fails on new errors only, never on pre-existing ones; warnings and infos stay
  advisory permanently. This record is amended at that point; the upgrade is not
  pre-approved.
- **D4 — Severities are `check.ts`'s, unchanged.** Errors: a missing `type` in a file with
  frontmatter, an unreadable file, a reserved name. Warnings: provenance, lifecycle, links,
  predicates, shadowed names. Infos: description, staleness. No rule is added here (the
  `class-without-description` warning is #29's).
- **D5 — Research drafts count, labelled.** `docs/research/` notes are concepts (`type:
  Research`, `status: draft`); their findings count, and the summary line shows them
  separately (`… of which R under docs/research/`) so a draft's broken link is visible and
  attributable.
- **D6 — The protected edit is the maintainer's.** The lines in `factory/checks.sh` and
  the *Done means* line in `factory/project.md` ("the advisory `okf-check` summary is
  printed") are applied by the maintainer, in the same pull request as the script or after
  it merges. The factory job builds only `scripts/okf-check-all.ts` and its test.
- **D7 — Tests.** `tests/check-all.test.ts`: on a fixture bundle the summary counts equal
  the findings; the cap and the `… and N more` line; a scan failure exits non-zero with the
  error; `--changed` (when built) restricts to the listed paths.
- **D8 — Docs.** README's gate section, a *Gate* paragraph under *Contract and gate* in
  `docs/architecture.md`, CHANGELOG; the `factory/project.md` line (maintainer).

## Follow-ups (out of scope here)

- The diff-aware mode and the failing upgrade (D3).
- Running the same script as a GitHub Action on `docs/**` pull requests (the repository has
  no CI).
- A `--fix` for the mechanical findings (a missing `generated`, a `superseded_by` path);
  it needs a write contract of its own.

## Done when

- `bash factory/checks.sh` on this repository prints the advisory block with a summary whose
  counts equal what `okf_check` reports file by file, and exits as before.
- The script exits 0 on a fixture with 50 findings (cap applied, `… and N more` printed)
  and non-zero when the scan fails.
- `tests/check-all.test.ts` is green; README, `docs/architecture.md` and CHANGELOG are
  updated; `factory/project.md` names the advisory step.
