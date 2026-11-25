# okf-god

A [pi](https://github.com/earendil-works/pi-coding-agent) extension that indexes skills, docs, and
agents written in the **Open Knowledge Format v0.3** (OKF,
[GoogleCloudPlatform/knowledge-catalog](https://github.com/GoogleCloudPlatform/knowledge-catalog/tree/main/okf)),
loads them on demand (requirement-based lazy loading), lets the model **navigate the bundle link
graph**, tracks which resources the agent actually used, and displays that usage in the TUI.

- **Frontmatter-only indexing** at scan time; bodies are read strictly on demand.
- **Graph navigation** (OKF §6): markdown links between concepts are directed edges; the model can
  walk outgoing links and backlinks, and you can render the bundle as bounded Mermaid.
- **OKF v0.3 trust & lifecycle surfaced**: `type`, `resource`, `status`, `stale_after`,
  `generated.at`, and derived trust tiers (`unverified` / `machine-confirmed` / `human-reviewed`).
- **Permissive conformance** (OKF §11): unknown fields, unknown types, missing frontmatter, and
  broken links are tolerated — never rejected.

## Install

```bash
# from npm (recommended)
pi install npm:okf-god

# or the one-liner from GitHub: pi clones the repo, installs runtime deps, registers the extension
pi install https://github.com/nsanta/okf-god

# for development: clone and load in place (your dependency tree, your edits)
git clone https://github.com/nsanta/okf-god
cd okf-god && npm install
pi install ./okf-god        # or: pi install /absolute/path/to/okf-god
```

`@earendil-works/pi-tui`, `typebox`, and the other `@earendil-works/*` packages are
supplied by the pi host (declared as peer dependencies) — only `yaml` is vendored.
For development, load a single file directly with `pi --extension ./src/index.ts`.

The default-export factory (`src/index.ts`) receives `ExtensionAPI`; the factory body does **no**
filesystem work — the catalog and link graph build lazily on first use or on `session_start`.

## What gets indexed

| Kind   | Default roots                                                                        | Names from                          |
| ------ | ------------------------------------------------------------------------------------ | ----------------------------------- |
| skill  | `<cwd>/.pi/skills`, `<cwd>/.agents/skills`, `~/.pi/agent/skills`, `~/.agents/skills` | frontmatter `name`, else directory  |
| doc    | `<cwd>/docs`                                                                         | filename slug                       |
| agent  | `<cwd>/.pi/agents`, `~/.pi/agent/agents`, `~/.agents`                                | frontmatter `name`, else filename   |

Skipped everywhere: `node_modules/`, `99-archive/`, hidden directories, and the reserved OKF
filenames `index.md` / `log.md` / `index.html` / `log.html` (§3.1).

**OKF-HTML v0.1**: `.html` documents are indexed alongside `.md` in every root per the
[OKF-HTML v0.1 profile](docs/okf-html.html) — `<title>` plus `okf:` metas supply the metadata,
doc slugs are the filename minus extension, an `.md`/`.html` slug collision keeps both entries
(name-based lookup prefers the `.html` one; exact paths are unambiguous), and skills stay
Markdown (`SKILL.md`).

Override roots per project or user with `.pi/okf.json` (cwd) or `~/.pi/agent/okf.json`:

```json
{
  "skills": ["knowledge/skills"],
  "docs": ["docs"],
  "agents": ["~/my-agents"],
  "exclude": ["drafts"]
}
```

Relative paths resolve against cwd; `~` is expanded; missing roots are skipped silently.

## Model tools

| Tool         | Parameters                                        | What it does                                                                                         |
| ------------ | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `okf_search` | `query`, `kind?`, `current?` | Weighted ranking (tags ×3, name ×2.5, title ×2, description/section ×1), top 8, with trust/status.   |
| `okf_read`   | `path`, `maxChars?` (default 20000)               | Resolves entry by exact path or unique name; returns content + OKF summary (type/status/trust/stale/sources) + `Links:` section; records usage. |
| `okf_links`  | `path?`/`name?`, `direction?` (`out`\|`back`\|`both`), `max?` (10) | Graph navigation: every edge with its predicate (path fields); `broken` and `not a concept` targets marked.                     |
| `okf_list`   | `kind?`                                           | Compact table: name / kind / description (80 chars) / status.                                        |

`okf_read` truncates long files and appends an explicit marker naming the file path so the model can
read the rest itself.

Lifecycle (OKF v0.3): `okf_read` names the replacement of a deprecated concept (`Replaced by:`),
marks a status outside `stable`/`draft` as `(not current)`, and treats a `stale_after` it cannot
parse as not fresh (`malformed`). `okf_search` with `current: true` leaves deprecated and unknown
statuses out.

## Commands

| Command           | Effect                                                                 |
| ----------------- | ---------------------------------------------------------------------- |
| `/okf-list [kind]`| Catalog table in the UI (kind completion provided).                    |
| `/okf-links <name>`| Graph neighbors for one entry, same resolution as the tool.           |
| `/okf-graph`      | Bounded Mermaid `flowchart LR` of the bundle graph (degree-ranked).    |
| `/okf-usage`      | Per-kind distinct-usage counts for this session.                       |
| `/okf-reload`     | Invalidate catalog + graph caches and rescan.                          |

## Usage display & persistence

A `belowEditor` widget shows live counts, e.g. `OKF ▸ 2 skills · 1 doc · 1 agent (this session)`,
hidden when zero. Every usage event is appended to the session as a custom entry
(`okf-god:usage`) and reconstructed on `session_start` from `ctx.sessionManager.getBranch()`.

Usage sources: `okf_read` (tool), `skill_read` / `agent_read` (native read-shaped tool calls whose
path matches a cataloged `SKILL.md` / agent file), and `agent_spawn` (subagent-style tool calls
naming a cataloged agent). Detection is defensive: unknown event shapes never throw.

## OKF v0.3 alignment

okf-god reads OKF v0.3 and keeps v0.2 bundles working through the §12.1 fallbacks.

| Spec                              | Where in okf-god                                                                                                                                            |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| §4.1 frontmatter fields           | `CatalogEntry.okfType/resource/staleAfter/generatedAt/supersededBy/trustTier`                                                                               |
| §5.2–5.3 trust tiers              | `src/trust.ts`: `deriveTrustTier` counts only verifications at or after `generated.at`; every `verified` entry needs `by` and `at`; `team:` is non-human   |
| §5.4 status & `superseded_by`     | `src/trust.ts` (`isCurrent`: `stable` and `draft` only), `src/policy.ts` (`replacementFor`); `okf_read` prints `Replaced by:` and marks other statuses `(not current)` |
| §5.5 staleness                    | `stalenessState`: `none`, `fresh`, `stale`, or `malformed` (a present value that does not parse is never fresh)                                              |
| §6 links and paths                | `src/graph.ts`: inline, full/collapsed/shortcut reference links, `<angle>` destinations, percent-decoding; fenced code, inline code and images hold no links |
| §6.2, §6.4 path fields            | `superseded_by`, `resource`, `computation`, `executor.resource`, `attester.resource`, `sources[].resource` become edges when they resolve; v0.2 bundles may fall back to the bundle root |
| §3.1 reserved filenames           | `index.md` / `log.md` / `index.html` / `log.html` skipped at scan; a root `index.md` frontmatter is read as bundle metadata (§8.1)                           |
| §8.1 bundle metadata              | `src/bundle.ts`: `okf_version`, `title`, `description`, `license` and extension keys of each scan root's `index.md` (or OKF-HTML `index.html`)             |
| OKF-HTML v0.1 profile             | `src/htmlmeta.ts` (never-throw parser); `.html` scanning in `src/catalog.ts` (incl. `headings`); anchor-link graph + format-agnostic `/name` resolution in `src/graph.ts`; readable-text `okf_read` in `src/reader.ts`; heading search terms in `src/search.ts` ([docs/okf-html.html](docs/okf-html.html)) |
| §11 permissive conformance        | no document is ever rejected; unknown keys/types ignored; a scalar list value is one item                                                                   |

One deliberate deviation: a `.md` file without `type` is still indexed as a generic concept. OKF §3.2
lets a consumer skip such files, but pi skills and agents never carry `type`, so okf-god keeps them
and shows `type: unknown`.

`sources` (§5.1) are not retained in the catalog (size); `okf_read` summarizes their count.
## Development

```bash
npm test          # vitest — 210 tests, 23 files
npm run typecheck # tsc --noEmit (strict)
```

Pure modules (`frontmatter`, `trust`, `catalog`, `roots`, `search`, `reader`, `graph`, `usage`) are
fully unit-tested with `mkdtemp` fixture trees; `src/index.ts` wiring is covered by mock-based
tests. See [docs/architecture.md](docs/architecture.md) for the design, diagrams, and decisions.

No commits are made by agents; delivery is an ordinary repository decision.

## Benchmark

`bench/` measures token consumption and exact-match retrieval accuracy of okf-god vs standard pi:
same model, same synthetic OKF fixture, byte-identical prompts, alternating arm order.

```bash
node --experimental-strip-types bench/run.ts        # print the plan; no model calls, exits 0
node --experimental-strip-types bench/run.ts --yes  # live run — spends real API tokens
npx vitest run --config bench/vitest.config.ts      # bench unit tests (no pi spawned)
```

With `--yes`, results land in `bench/results/<timestamp>/`: `raw.csv` + `raw.jsonl` per-run records,
`summary.md` (per arm × suite stats, two-arm deltas, honesty notes), `plan.json`, and the fixture
kept under `workspace/`. Module map and verified pi `--mode json` contract:
[bench/README.md](bench/README.md).
