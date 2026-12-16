# AGENTS.md — okf-god

`pi-okf-god` is a TypeScript extension for the [pi](https://github.com/earendil-works/pi-coding-agent)
coding agent: an OKF v0.3 knowledge catalog (skills, docs, agents in markdown or OKF-HTML) with a
typed link graph and ontology, on-demand loading, a scaffold/check gate for documentation, exports
and an optional ArcadeDB projection. Architecture: `docs/architecture.md`.

## Setup

```bash
npm ci            # lockfile install; node >= 20
```

No env files, no build step, no database. The TUI and schema libraries are peer dependencies the
pi host supplies; only `yaml` is a runtime dependency.

## Run it in pi

```bash
pi install ./              # register this checkout as a package (or: pi install <abs path>)
pi --extension ./src/index.ts   # load the single entry file for development
```

There is no dev server or port. The extension does no filesystem work at load; the catalog and the
graph build lazily on first use or on `session_start`.

## Validation

Same commands as `factory/checks.sh`; run them from the repo root before committing:

```bash
npm run typecheck                                  # tsc --noEmit over src/ and tests/
npm test                                           # vitest run (tests/*.test.ts)
npx vitest run --config bench/vitest.config.ts     # the bench harness has its own config
npx tsc --noEmit -p bench/tsconfig.json
```

Node refuses type stripping under `node_modules`: run TypeScript files through the loader pi
ships (`npx tsx`), never `node --experimental-strip-types` on an installed package.

## Conventions

- Type hints on every signature; parsing, ranking, graph and persistence logic live in pure
  modules under `src/`, wired in `src/index.ts`. One test file per module in `tests/`.
- Permissive conformance (OKF §11): never reject a document for unknown fields, unknown types,
  missing frontmatter or broken links.
- The clause-by-clause record of OKF v0.3 conformance is `docs/okf-v0.3-conformance.md`; the
  spec is vendored at `tests/fixtures/okf-v0.3-SPEC.md`, and `tests/conformance.test.ts` keeps the
  two together.
- Tool names, parameters and `exposure` are the public API; `tests/wiring.test.ts` pins the
  declared tool set and its prompt budget.
- User-visible changes get a `CHANGELOG.md` entry and, when behaviour or structure changes, a
  `docs/architecture.md` update.
- Research notes go to `docs/research/` with OKF frontmatter (`type: Research`, `status: draft`,
  `generated: { by, at }`); they are not published in the npm package.
- `bench/results/` and `egm/` are local artifacts, not part of a feature commit.

## Software factory

The factory's scripts in `factory/bin/` are run as TypeScript by Node itself and need Node ≥ 22.18
(`job check` verifies it); the extension itself supports Node ≥ 20.

`/factory run` builds every open GitHub issue labeled `factory` through
intake → spec → build → gate → review → approve, one PR per issue. State is in
`factory/jobs/` (gitignored); `factory/bin/job` is its only writer. Checks:
`factory/checks.sh`. Project notes for the agents: `factory/project.md`.
Dashboard: `factory/bin/dashboard`, then open
http://127.0.0.1:8000/dashboard.html.

Each job works in its own git worktree, a full checkout of the repo at
`.worktrees/<job-id>` (gitignored). A tool run from the repo root that doesn't
read `.gitignore` sees those copies too; exclude `.worktrees/` in its config.

EGM artifact directory: factory/egm
