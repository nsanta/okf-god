---
type: Research
title: Should okf-god own documentation generation?
description: A conservative assessment of letting okf-god own OKF documentation generation when pi-artifact-forger is installed, based on what the pilot produced, what each party's contract says, and the narrow version worth building.
tags: [research, generation, artifact-forger, okf-html, provenance]
status: draft
generated: { by: "pi/glm-5.4", at: "2026-11-28T14:05:00Z" }
---

# Should okf-god own documentation generation?

*Research note, status draft, agent-written, not human-reviewed. Written 2026-11-28 against
okf-god `feature/knowledge-graph-ontology` @ `1d39ec4`, pi-artifact-forger 0.3.1, OKF v0.3 and its
`okf-generate` skill 0.1.0. Companion to [knowledge-graph-ontology-layer.md](knowledge-graph-ontology-layer.md).*

## 0. Summary

The idea is worth taking seriously for one reason: okf-god is the only component in this stack
that holds both the documentation *contract* (types, sections, link forms, reserved names,
provenance rules) and the live state of a bundle. It is the natural place to make agent-written
docs consistent.

It is the wrong place to *own generation*, for three reasons the evidence supports:

1. The renderer it would delegate to is built on the opposite doctrine. artifact-forger's own
   contract says "Markdown is the source of truth; HTML artifacts are human-facing projections
   … never the reverse", it keeps a presentation chrome by contract (about 11 KB of CSS and JS per
   file in the pilot), and it knows nothing of OKF provenance.
2. The pilot already shows the cost. The three OKF-HTML docs it produced for
   pi-elephant-goldfish carry no `okf:generated.by`, use a generic `type: doc`, misuse `resource`,
   and guess a `stale_after` six months out, each of which the upstream authoring rules forbid.
3. Upstream OKF ships a generator with the right rules (`okf-generate`), and OKF's format is
   Markdown. OKF-HTML is okf-god's own profile: no other OKF consumer reads it.

The defensible version is narrow: okf-god owns the **contract and the gate** (scaffold a concept
from the live ontology, then validate drafts with the diagnostics it already has), composes with
`okf-generate` for authoring, and treats artifact-forger as what it is, an optional renderer of
human-facing projections. If OKF-HTML stays the default doc format, the orchestrating version (B
below) is feasible but needs a chrome-less mode in the forger and must keep metadata under
okf-god's control. The strong version (C) should not be built.

## 1. The idea, restated

"okf-god might own the generation of the documentation if it has installed the
../pi-artifact-forger extension." Read charitably: when the forger agent is present, a request to
write documentation goes through okf-god, which prepares the document (where it goes, what it must
contain, what it may link to) and delegates the HTML production to artifact-forger, then indexes
the result. Read literally: okf-god becomes responsible for producing the bundle's documents.

The problem behind it is real. Agents write docs ad hoc: this very note needed a conscious effort
to carry frontmatter, honest provenance, and links that resolve. okf-god knows which types a bundle
uses, its section tree, its predicates, which names are reserved, which concepts exist to link to,
and what the root `index.md` declares. No other component does.

## 2. Evidence

### 2.1 The pilot on disk

pi-elephant-goldfish's `docs/` was migrated from Markdown to OKF-HTML by artifact-forger on
2026-11-24. Measured today:

| File | Bytes | `<style>` + `<script>` | Visible text | OKF metas present |
| --- | --- | --- | --- | --- |
| `architecture.html` | 32,570 | 11,075 | ~12,700 | type, resource, status, stale_after, generated.at, tags |
| `pi.html` | 27,133 | 11,075 | ~9,700 | same set |
| `upstream-pr.html` | 22,020 | 11,148 | ~6,600 | same set |

What the metadata says when read against OKF v0.3:

- **No `generated.by`.** `generated.at` is present, `generated.by` is not, although §5.2 makes it
  REQUIRED within `generated`. The reader cannot tell who wrote these files. Every consumer
  that applies the v0.3 trust-currency rule, okf-god included, reads `generated.at` for the
  boundary but loses the author.
- **`type: doc`.** The one required field is used to say "document" about a document. Upstream
  guidance is a descriptive type (`Architecture`, `Reference`, `Playbook`); okf-god's ontology
  groups by it, so every migrated file lands in one undifferentiated class.
- **`resource: architecture`.** `resource` is the canonical URI of an underlying asset; here it
  repeats the slug. It is not harmful, but it is noise in a field consumers follow.
- **`stale_after: 2027-05-24`.** Six months after generation, to the day. `okf-generate` rule 5.11:
  "Set `stale_after` only when a source has a known review or refresh cycle. Do not guess a date."
  A guessed date makes the concept look stale on schedule for no reason, and okf-god will say so.
- **Chrome.** Each file carries a palette `<select>`, a theme-toggle `<button>`, Tailwind, and the
  shared script block. The forger's contract requires them ("Keep from the template … the header,
  and the swatch strip"); they are not an accident. okf-god's reader already had to learn to drop
  `button`/`select`/`option` content because it leaked into `okf_read`.
- **Diffability.** OKF's pitch is "Readable by humans without tooling, Diffable in version control".
  A generated HTML page with inline CSS and JS is 2.5 to 3.4 times the size of its text, and a
  re-render rewrites the file even when the prose did not change.

None of this is the forger's fault. It was asked to produce documents and did what it is built
for. The pilot is simply the experiment that answers this question.

### 2.2 What artifact-forger is

From its own skill and agent definition:

- Purpose: "Turn plans, reports, and data into self-contained, file://-safe HTML artifacts
  (dashboards, diagrams, visual explainers)". Output goes to `artifacts/<kebab-case>.html`.
- Doctrine: "Markdown is the source of truth; HTML artifacts are human-facing projections. Plan
  changes go into the markdown first, then the artifact is regenerated, never the reverse." The
  pi-elephant-goldfish `AGENTS.md` repeats the rule for artifacts.
- Return contract: "Return only: the artifact path, a one-line summary … Never paste HTML into
  your response." And: "You do not discuss, plan, or write markdown deliverables."
- Honesty rules exist but are about data (sample-data and estimates badges), not provenance: no
  notion of `sources`, `generated.by`, `verified`, or lifecycle.
- No chrome-less or plain mode exists; the closest is print styling, which hides interactive
  chrome only on paper.
- The package is young and moving: `package.json` says 0.3.1, the changelog stops at 0.2.0, and
  the skill refers to contract marker `v3` while the installed agent checks for `v2`. A
  documentation pipeline should not depend on a contract whose version the two halves state
  differently.

It is a good renderer of review artifacts. Making it the author of canonical knowledge is a role
change, and its own rules argue against it.

### 2.3 What upstream OKF says

- The format is Markdown with YAML frontmatter. `okf-generate` 0.1.0 (publisher: google) is the
  sanctioned generator, and its rules are the right ones: write only what a source supports;
  record `sources` and cite claims by footnote; "Record authorship honestly. Set `generated.by`
  to your own actor"; "Do not claim a verification that did not occur"; keep what you do not own
  when editing; plan one concept per file; link only to concepts that exist; maintain `index.md`
  and `log.md`. Its procedure is exactly the multi-document work a renderer cannot do.
- OKF-HTML v0.1 is okf-god's profile (`docs/okf-html.html`, "Owner: okf-god"). No other OKF
  consumer parses it. A bundle whose canonical docs are OKF-HTML is readable by okf-god alone.

### 2.4 What pi allows

- A tool's `execute()` receives `ExtensionToolContext` with `ctx.tools` and `ctx.executeTool()`,
  so an okf-god *tool* can call the `subagent` tool and thereby the `artifact-forger` agent;
  `pi.getAllTools()` exposes `sourceInfo` for extension-registered tools. Command handlers do not
  get `executeTool`. The plumbing for option B exists.
- "Installed" is not "available": the agent file `~/.pi/agent/agents/artifact-forger.md` can exist
  while the `subagent` tool is disabled (`-nt`) or the agent is not in the catalog. The only
  honest detection is to try and report, or to check both the file and the tool and say so.

## 3. Assessment

"Own the generation" bundles four responsibilities that should stay apart.

| Responsibility | What it is | Rightful owner |
| --- | --- | --- |
| Contract | types, sections, names, link forms, required provenance, lifecycle rules | okf-god (it already enforces them when reading) |
| Content | what a document says, and whether a source supports it | the author, under `okf-generate` rules |
| Procedure | scope, plan the tree, write concepts, cross-link, index and log | upstream `okf-generate` |
| Rendering | present a document or a review artifact to humans | artifact-forger, for `artifacts/` |

The strong version makes okf-god accountable for content it cannot vouch for, rebuilds a procedure
upstream already owns, and ties a reader to a renderer whose doctrine points the other way. Three
further costs are specific to this stack:

- **Trust model.** okf-god's reason to exist is telling an agent how much to trust a concept.
  A generator that emits docs without `generated.by` or with a guessed `stale_after` poisons the
  signal at the source. Whatever generates, the provenance fields must be written by the party
  that knows the rules, never by the renderer.
- **Hidden conditional behaviour.** "if it has installed the extension" makes the same command do
  different things on different machines. Testability suffers and users cannot see why. If the
  renderer is selectable, it should be a setting or an explicit argument, and the output should
  name what produced it.
- **Ecosystem isolation.** HTML-by-default docs are invisible to `okf-consume`, to any future
  OKF tooling, and to the grep-and-diff workflow OKF was designed for.

What is genuinely okf-god's to own is the loop it already has half of: it knows the contract and
the bundle, and it can already diagnose a draft (unknown predicates, direction violations, broken
links, non-concept targets, trust currency). The missing half is the scaffold.

## 4. Options

**A. Contract and gate (recommended).** okf-god gains two small surfaces and no renderer
dependency:

- `okf_scaffold` (tool or `/okf-new <type> <title>`): proposes the path from the section tree and
  the slug rules, refuses reserved names, emits the frontmatter skeleton from the live vocabulary
  (`type` reused when it exists, `description`, `tags`, `status: draft`,
  `generated: { by: <the calling agent's actor>, at }`, no `verified`), and suggests concepts to
  link to from `okf_search` / `okf_query`. It writes a file only on request; by default it returns
  the skeleton for the author to fill.
- `okf_check` (or `/okf-check <file>`): runs the existing scan and diagnostics over a draft before
  it enters the bundle: missing or non-current `generated.by`, a `verified` entry written by a
  non-human actor in this run, unknown type, links that do not resolve, direction violations,
  reserved names. Advisory, like the rest.

Authoring stays with `okf-generate` (Markdown, per spec). artifact-forger stays a renderer of
`artifacts/`. OKF-HTML docs remain allowed per document, produced by a small converter okf-god
owns (Markdown to semantic HTML with `okf:` metas, no chrome), so the profile stops depending on a
design system.

**B. Orchestrate the forger for OKF-HTML docs (feasible, conditional).** An `okf_forge` tool builds
the document spec from the catalog (path, metas including `generated.by`, link targets), calls the
`artifact-forger` agent through `ctx.executeTool("subagent", …)` with a brief that forbids chrome
and requires the metas verbatim, re-reads the result, and validates it with the same gate as A.
Preconditions, all of which are changes to the forger package: a chrome-less document mode, the
`v2`/`v3` marker reconciled, and a metadata pass-through that the forger promises not to alter.
Even then the output stays outside the upstream ecosystem. Worth it only if HTML-by-default docs
are a firm product decision and the forger is changed first.

**C. okf-god owns generation (not recommended).** The strong version. It fails on doctrine,
provenance, duplication, diffability, and testability, and the pilot is the evidence.

## 5. Recommendation and what would change it

Build A. It is small, it reuses what is already there, it keeps okf-god a consumer that also
guards the contract, and it works whether or not any renderer is installed.

The recommendation would move toward B if two things are true at once: OKF-HTML is a deliberate
canonical format for docs (not a migration convenience), and the forger gains a chrome-less mode
with metadata pass-through. It would move toward "do nothing" if the decision is that canonical
docs return to Markdown and OKF-HTML becomes a projection format, which is what upstream and the
forger's own doctrine both assume.

## 6. Questions for the owner

1. Is the canonical format for cataloged docs Markdown (spec) or OKF-HTML (okf-god's profile)?
   The pilot and `AGENTS.md` say HTML by default; upstream and the forger say Markdown. The answer
   decides between A and B.
2. Should `okf-generate` be the authoring procedure, or is an okf-god-owned procedure wanted for
   reasons the upstream skill does not cover (OKF-HTML, the vocabulary, the graph)?
3. Is the forger meant to change (chrome-less mode, metadata pass-through), or should it stay a
   review-artifact renderer?
4. Should renderer selection be detected, configured (`.pi/okf.json`), or passed per call? The
   note recommends explicit over detected.

Answers (2026-11-29): (1) Markdown is canonical; OKF-HTML is a per-document exception.
(2) Upstream `okf-generate` owns authoring. (3) The forger stays as it is. (4) A renderer, if
ever, is selected explicitly per call or in config. Consequences: option B is dropped, the
scaffold defaults to Markdown (profile rule 7, v0.1.2), and the pi-elephant-goldfish `AGENTS.md`,
which still says docs default to OKF-HTML, is left for its owner to update.

## 7. Update (2026-11-29)

Option A is implemented on the branch: `okf_scaffold` (proposal and skeleton, written only on
request) and `okf_check` / `/okf-check` (the gate). Run against the files this note cites, the gate
reports exactly the pilot's gap (`generated.at` without `generated.by` in all three docs, and in
`okf-html.html` itself), `architecture.md` not being a concept (no frontmatter), and one broken link
in the companion note, since fixed. The four questions in §6 are still open and still decide the
canonical format; the scaffold stays neutral by following each bundle's majority format.

## 8. Sources

- pi-artifact-forger 0.3.1: `skills/artifact-forger/SKILL.md`, `agents/artifact-forger.md`,
  `CHANGELOG.md`, `package.json` (installed at `~/.pi/agent/npm/node_modules/pi-artifact-forger`;
  agent copy at `~/.pi/agent/agents/artifact-forger.md`).
- Pilot: `/home/nicolas/projects/pi-elephant-goldfish/docs/{architecture,pi,upstream-pr}.html` and
  its `AGENTS.md` (artifact and documentation rules).
- OKF v0.3 `okf-generate` skill 0.1.0:
  [skills/okf-generate/SKILL.md](https://github.com/open-knowledge-format/open-knowledge-format/blob/main/skills/okf-generate/SKILL.md).
- OKF-HTML v0.1 profile: [okf-html.html](../okf-html.html).
- pi 1.7.0 extension API: `docs/extensions.md` (Calling Other Tools, `pi.getAllTools()`,
  `ExtensionToolContext`).
