# Project notes for the factory

The factory's agents read this file. Each role reads its own section, and what
it says there adds to the role's prompt. Keep it short: paths, names and rules a
reviewer or the approver can act on. Delete a section you don't need.

The model of each step (intake, spec, builder, the code reviewer per risk tier,
ux, ui, security, approver) lives in `factory/config.json`: show and change it
with `factory/bin/job models` or `/factory models`, never by hand.

## What this project is

`pi-okf-god` (npm) is a TypeScript extension for the pi coding agent: it indexes
skills, docs and agents written in the Open Knowledge Format (OKF v0.3 — markdown
with YAML frontmatter, and the OKF-HTML v0.1 profile in `docs/okf-html.html`),
loads them on demand, navigates their typed link graph and ontology, scaffolds
and checks documentation drafts, exports the graph, and projects it into
ArcadeDB. Its users are developers running pi over a repository that carries an
OKF bundle. Entry point `src/index.ts`; modules under `src/`; tests in
`tests/`; benchmark harness in `bench/`; architecture in `docs/architecture.md`.

Out of bounds: a graph database by default (the largest real bundle is ~130
files; ArcadeDB is an optional projection), any runtime dependency beyond `yaml`
(the TUI and schema libraries are peer dependencies supplied by pi), a server,
accounts, changes to the OKF specification itself, and feature work inside
`docs/research/` (draft research notes, excluded from the npm package).

## Security hot spots

- `src/arcadedb.ts` and the `okf_sync` handler in `src/index.ts`: the graph URL,
  database and user come from the repo-committed `.pi/okf.json` (`graph.*`);
  the token and password come only from the environment (`OKF_ARCADEDB_TOKEN`,
  `OKF_ARCADEDB_PASSWORD`). Secrets must never be read from the file, logged, or
  sent to any host other than the configured URL. Any change that widens where
  the URL or the credentials come from, or that sends data before the user has
  confirmed the host, is a blocker. Known gap: 0.1.3 still trusts `graph.url`
  from a cloned repo (a clone can exfiltrate env credentials); the fix —
  confirm the host on first use, or user-level config only — is planned for
  0.1.4 and should not be weakened further.
- `src/bash-paths.ts` and the `tool_call` hook in `src/index.ts`: parse other
  tools' bash commands and read paths to record usage. Read-access heuristic
  only: never execute, follow or open anything from those commands, and never
  record what looks like a secret from a command string.
- `src/reader.ts`, `src/htmlmeta.ts`, `src/frontmatter.ts`, `src/catalog.ts`:
  parse untrusted files from the scanned roots. Keep them pure (no network, no
  shell); the HTML-to-text path must keep dropping `script`, `style` and UI
  chrome and must not decode entities in v0.1.
- Writes: `okf_scaffold` (`proposal.path`) and `okf_export` in `src/index.ts`,
  `src/scaffold.ts`, `src/export.ts`. Paths resolve inside the workspace; an
  existing file is never overwritten silently; nothing is written outside the
  scanned roots. `src/usage.ts` only appends session entries.
- TUI widgets `src/graph-popup.ts`, `src/graph-ascii.ts`, `src/usage-popup.ts`
  render text taken from documents: keep it text, never terminal control
  sequences.

## Design system

No CSS and no web UI. The interface is pi tools (plain-text line results, with
a `details` object for the UI only), slash commands, and TUI widgets built on
the peer dependency `@earendil-works/pi-tui` (see "pi API notes" in
`docs/architecture.md`). Shared widgets: `src/graph-popup.ts` (graph popup),
`src/graph-ascii.ts` (ASCII overlay), `src/usage-popup.ts` (usage list). A
failing widget degrades to a text result or a warning (design principle 5).
Tool descriptions stay short: `tests/wiring.test.ts` pins the declared tools and
their prompt budget (about 4,300 chars).

## Who uses it

One developer at a time in a pi TUI session, working in a repository that
carries an OKF bundle (its `docs/`, `.pi/skills`, `.agents/`), who wants the
model to find and load the right document with trust and lifecycle signals. No
sign-in, roles or multi-user state. Second group: authors of OKF documentation,
who use `okf_scaffold`, `okf_check` and `/okf-export`. The factory dashboard is
read by the maintainer on one machine.

## Design review

- Architecture is documented in `docs/architecture.md`; a change that alters
  behaviour, data flow, the tool surface or the module map updates it.
  User-visible changes get a `CHANGELOG.md` entry under the version.
- Invariants — a spec that breaks one is a Blocker. The five design principles
  in `docs/architecture.md`: lazy everything (no filesystem work in the factory
  body; catalog and graph are memoized promises), frontmatter-only indexing
  (bodies are read on demand), permissive conformance (OKF §11: nothing is
  rejected — unknown fields and types ignored, missing frontmatter yields a
  minimal entry, broken links kept as edges), thin wiring (parsing, ranking,
  graph and persistence logic live in pure modules; `src/index.ts` only glues),
  defensive handlers (a failure degrades to a warning or error result, never
  crashes the session).
- OKF rules the code enforces: `index.md`, `log.md`, `index.html` and
  `log.html` are reserved names, never concepts; bundle-relative links resolve
  from the bundle root; `superseded_by` is a path field; trust tiers count
  current `verified` events only (v0.3). The specification is linked from
  `README.md`.
- Dependencies: no new runtime dependency (only `yaml` is vendored; pi supplies
  the peers). A new devDependency needs a reason in the spec. Node refuses
  type stripping under `node_modules`: run TypeScript through the loader pi
  ships, never `node --experimental-strip-types` on an installed package.
- Tool surface: tool names, parameters and `exposure` are the public API.
  `okf_scaffold` and `okf_check` stay `deferred`; the declared set and its
  size are pinned in `tests/wiring.test.ts`, so changing either is a decision
  the spec states.
- Tests: vitest, `tests/*.test.ts`, one file per module; every new module gets
  one and every bug fix a regression test. `bench/` has its own vitest config
  and tsconfig; `bench/results/` is gitignored.
- Docs: research notes go to `docs/research/` with OKF frontmatter (`type:
  Research`, `status: draft`, `generated: { by, at }`) and are not published.
- Done means: `bash factory/checks.sh` is green (typecheck, vitest, bench tests
  and bench typecheck), `docs/architecture.md` and `CHANGELOG.md` are updated,
  and `README.md` for user-visible changes.

## Always escalate when

- A change touches `src/arcadedb.ts` or the `okf_sync` handler (credential
  handling, see Security hot spots).
- A change could make okf-god reject, skip or drop a document it accepted
  before: validation, reserved names, roots or skipped paths in
  `src/frontmatter.ts`, `src/catalog.ts`, `src/htmlmeta.ts`, `src/policy.ts`,
  `src/roots.ts`.
- A tool, command or parameter is renamed or removed, or a tool's `exposure`
  changes.
- `package.json` changes `files`, `peerDependencies`, `engines`, adds a runtime
  dependency, or bumps the version.
- `docs/okf-html.html` (the normative OKF-HTML v0.1 profile) or an export
  format in `src/export.ts` changes.
- A feature commit would include `bench/results/`, `docs/research/` drafts or
  `egm/` artifacts.
