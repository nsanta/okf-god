---
type: Research
title: Can okf-god use NVIDIA Auto Ontology optionally?
description: An assessment of NVIDIA Auto Ontology v1.3.0 as an optional component — what it is, what it costs to run, how it could be integrated, its caveats, and whether it fits okf-god.
tags: [research, ontology, semantic-layer, text-to-sql, auto-ontology, mcp, integration]
status: draft
generated: { by: "pi/glm-5.4", at: "2026-12-01T20:41:34Z" }
---

# Can okf-god use NVIDIA Auto Ontology optionally?

*Research note. Status: **draft**, agent-written, not human-reviewed. Local evidence was gathered on
2026-12-01 against the `NVIDIA/auto-ontology` checkout at `~/projects/auto-ontology`, `main` @
`a2627376` (tag `v1.3.0`, released 2026-11-24). okf-god was at `main` @ `db45dd8`. Upstream sources
are listed in [§8](#8-sources). The design this is measured against is
[architecture.md](../architecture.md) and the ontology roadmap in
[knowledge-graph-ontology-layer.md](./knowledge-graph-ontology-layer.md).*

## 0. Summary

- **Auto Ontology is a business semantic layer over relational databases**, built so agents can run
  reliable text-to-SQL: terms mapped to tables and columns, inferred foreign keys confirmed against
  the data, named SQL metrics, lineage, and expert certification. It is **not** a document or
  knowledge-base ontology tool: its inputs are database schemas, query history and prior Ossie
  models. It never ingests markdown.
- **Verdict: usable only as an optional sidecar, and only for relational data.** The realistic
  integration is its read-only **MCP server** (or the REST API) pointed at a running deployment.
  It is **not** viable as an embedded library in okf-god (Python, ~450 packages, a 1.31 GB image,
  a git-pinned dependency) and it is **not** a fit for OKF knowledge: the two tools use the word
  "ontology" for different things.
- **Cost of admission is high for an optional component**: six Compose services (Next.js, FastAPI,
  ingestion service, Postgres 17 + pgvector, pgAdmin, two migrate jobs) or a Helm chart, an admin
  account, and four model roles. Three roles accept any OpenAI-compatible endpoint; the rerank role
  only speaks NVIDIA NeMo/NIM API shapes.
- **Maturity is early.** The project went public around October 2026 (1.1.0), rewrote its agent from
  LangGraph to ReAct in 1.3.0, is not on PyPI, and publishes a benchmark harness rather than
  benchmark results. Its security model assumes a trusted private network behind the Next.js
  gateway. Its licence (Apache-2.0) is no obstacle.
- **Recommendation.** Do not add it to okf-god. Consider it separately, per project, wherever
  there is a relational database people ask varied, ambiguous questions about — and then only after
  the one-hour trial in [§7](#7-cheapest-evaluation-path) and an evaluation on your own questions.

## 1. What Auto Ontology is

NVIDIA Auto Ontology (`auto-ontology-server` 1.3.0) is an open library that **drafts an ontology
from existing context (schemas, metadata, query history), reconciles definitions across systems,
and serves it to any agent harness through MCP, CLI, and API**. Its own framing: "The *Auto* in the
name covers the first draft. Expert edits and certification remain essential."

The ontology answers six questions, each with its own element:

| Question | Element | In Auto Ontology |
| --- | --- | --- |
| What does it mean? | Concept | A term such as *Customer* or *Invoice Line*, with description and synonyms |
| Where is it? | Mapping | Column attributes tie each term to tables and columns |
| What's connected? | Relationship | Joins between tables: declared keys plus inferred links confirmed against the data |
| How do I calculate it? | Metric | Reviewed SQL under a term (a margin, a revenue), reused so every answer computes it the same way |
| Where does it come from? | Lineage | Terms and attributes link to source tables and columns; every answer returns its SQL |
| Should I use it? | Certification | Experts certify names, descriptions and attributes; certified elements are marked reviewed |

It works in two stages. **Generate** runs a catalog ingest (tables, columns, keys, views, query
history; optional PII tagging; pgvector embeddings), then a semantic compilation with a per-table
pass (sample values, foreign-key candidates, column descriptions, terms and synonyms) and a
cross-table pass (term families for copies of one schema, semantic foreign keys verified by joining
the two columns, default join paths, SQL attributes from query history, bridge-table attributes,
attribute descriptions). **Answer** runs a ReAct loop in which a reasoning model chooses between
`retrieve` (embedding and name search over the semantic layer, with join paths), `run_sql` (names
checked against the catalog, up to 100 rows) and `submit` (the final query or an answer in words),
within a budget of 24 tool calls and 10 SQL runs per question.

The ontology lives in Postgres with pgvector embeddings and can be imported or exported as
**Apache Ossie YAML** through Settings → Import / Export or `POST /api/model/import` and
`POST /api/model/export`. Answers come back with their SQL and the steps that produced them.

Scale of the checkout: 150,312 lines of Python in 516 files (192 test files), 44,236 lines of
TypeScript in the Next.js frontend, 2,677 lines in the separate MCP server. Three agent skills
(`nvidia-ontology-setup`, `-management`, `-query`) are mirrored to `nvidia/skills`.

### 1.1 What it is not

- Not a document ontology or knowledge-graph tool. There is no connector for markdown, files,
  wikis or OKF bundles; "ontology" here means a business glossary plus mappings plus SQL.
- Not a lightweight library. The backend package pulls roughly 450 packages and over a gigabyte
  (the MCP `pyproject.toml` says so explicitly when explaining why it is a separate distribution),
  depends on a git-pinned `apache/ossie-converters` commit, and vendors Kumo relational wheels.
- Not a standalone MCP server. The MCP server is an HTTP client of the public API and needs the
  full deployment, including the Next.js frontend, which is the OAuth authorization server.

## 2. What using it costs

| Aspect | Reality | Where |
| --- | --- | --- |
| Services | Web app (Next.js, Better Auth, Prisma) :3000; backend (FastAPI, LangChain) :3001; ingestion service :3002; Postgres 17 + pgvector; pgAdmin; two one-shot migrate jobs (Alembic for `public`, Prisma for `frontend`) | `docker-compose.yml`, `docs/architecture.md` |
| Official install | Helm chart from `https://helm.ngc.nvidia.com/nvidia`, images on NGC; `adminEmail`, `adminPassword`, `defaultModelsApiKey`, `postgresPassword` required; self-service sign-up is disabled | `DEPLOYMENT.md` |
| Model roles | `REASONING` (answering agent, compilation, PII, `check_answerable`), `NON_REASONING` (follow-up rewrite, charts, PQL), `EMBED` (index and match), `RERANK` (bridge-table SQL attributes only). Defaults are Nemotron 3.5 models on `build.nvidia.com` with an `nvapi-` key; `sk-` keys default to Claude models | `README.md` "Models", 1.3.0 release notes |
| Self-hosted models | Any OpenAI-compatible endpoint via `<ROLE>_ENDPOINT` / `_API_KEY` / `_MODEL`, falling back to `DEFAULT_MODELS_*`. Models must support structured output. **`RERANK` only speaks two NeMo request shapes** (`…/rerank` and `…/reranking`); any other URL gets `/v1/ranking` appended | `auto_ontology/utils/rerank.py`, `model_config.py` |
| Sources | 11 engines: PostgreSQL, MySQL, Databricks, Snowflake, ClickHouse, Trino, BigQuery, Apache Kyuubi, HeavyDB, DuckDB, SQLite. **DuckDB and SQLite only via `CONNECTION_STRINGS`, not the UI**; BigQuery has no UI form | `docs/connections.md`, `auto_ontology/connectors/registry.py` |
| Required config | `AUTH_SECRET`, `APP_URL`, `AUTO_ONTOLOGY_ADMIN_EMAIL` / `_PASSWORD`, a model key, a connection string (or add connections in the UI). Ports 3000, 3001, 3002, 5050 and 5432 published on the host by default | `.env.example` |
| Packaging | Not on PyPI (`auto-ontology-server`, `auto-ontology-mcp`); install from git with uv. Backend image 1.31 GB since 1.3.0 (was 2.29 GB) | `mcp/pyproject.toml`, release notes |
| Query cost | Compilation profiles the source with SQL (1,000-row samples, distinct values, one `JOIN … LIMIT 1` per inferred foreign key); answering runs many model calls, typically tens of seconds per question | `docs/architecture.md`, `docs/mcp.md` |

DuckDB and SQLite make a **file-based trial possible** without a database server: `duckdb://` plus a
path, or a `sqlite:///` URI or bare path.

## 3. Integration surfaces

Four ways to use it, in decreasing order of practicality for an optional component:

| Surface | What you get | Needs | Fit as an optional component |
| --- | --- | --- | --- |
| MCP server | 9 read-only tools: `check_readiness`, `search_terms`, `get_term`, `get_term_columns`, `get_term_sql_attributes`, `get_sql_attribute`, `describe_table`, `check_answerable`, `ask_question` | A running deployment reachable over HTTP; OAuth sign-in in a browser | **Best.** No credentials held, runs with the signed-in user's permissions |
| REST API | 87 operations; `POST /api/chat/completions` (SSE: `result` event with answer, SQL, rows) with an `x-api-key` token minted in the UI | The web app origin | Good for scripts and servers |
| Ossie YAML export | Portable model definitions (`datasets`, `relationships`, `metrics`), optionally with the ontology and mapping (`include_ontology`) | A one-off export | The only way to reuse an ontology without running the stack |
| Python package | `auto_ontology.*` modules (connectors, `semantic/`, `retrieval/`, Ossie interchange) | uv, Python 3.12–3.13, the full dependency closure | **Not viable** inside okf-god |

### 3.1 The MCP server in detail

- **Architecture.** A FastMCP process that calls the Next.js public API as the signed-in user. It
  holds no database credentials, no model configuration and no credentials of its own. The
  deployment URL is its only configuration (`AUTO_ONTOLOGY_API_URL`, default `http://localhost:3000`).
- **Sign-in.** Auto Ontology is the OAuth authorization server; clients register themselves
  dynamically, grants live in the app database, tokens are opaque and checked against the UserInfo
  endpoint on every call. `check` that the deployment is new enough: a `200` from
  `/.well-known/oauth-authorization-server` is required. The MCP public URL must match what clients
  use exactly (`localhost` vs `127.0.0.1` is the documented failure).
- **Tool surface.** An explicit allow-list in `mcp/auto_ontology_mcp/tools.py`, curated from the
  87 published operations; startup fails loudly if a curated entry disappears upstream. There is
  deliberately no tool for browsing databases, schemas or raw columns.
- **`ask_question`** runs the full text-to-SQL agent (tens of seconds, progress notifications),
  returns answer, SQL and rows separately, capped at 100 rows with `row_count` and `truncated`.
- **`check_readiness`** separates the two independent preconditions — a compiled semantic layer
  and a live database connection — because "everything looks healthy and every question still
  fails" is the deployment's most misleading state.
- **Install.** `uvx --from "git+https://github.com/NVIDIA/auto-ontology.git#subdirectory=mcp"
  auto-ontology-mcp` (four dependencies; from a checkout, `uvx --from . auto-ontology-mcp`). Not
  part of Compose or Helm. The package is not on PyPI yet.
- **Unverified for pi.** The pi MCP gateway installs servers by URL and has an OAuth start/complete
  flow, but whether it performs the dynamic client registration this server relies on has not been
  tried. Treat "pi can sign in to it" as a hypothesis for the trial, not a fact.

### 3.2 Writes

MCP is read-only by design. Edits to terms, descriptions, SQL attributes and relationships go
through the web UI or the REST API (`connection:manage`, owner-group and admin permissions). The
`nvidia-ontology-management` skill documents the approved write paths.

## 4. Caveats you would be accepting

### 4.1 Security and trust boundaries

- The ingestion service's endpoints (ingest, delete, reset, compile) **have no authentication of
  their own**, and the backend **trusts the user identity the frontend forwards** in the
  `x-auto-ontology-user-id` header. Ports 3001 and 3002 must stay on a private network.
- Without Vault, **source database credentials are stored unencrypted** on the catalog row in
  Postgres. Vault is optional and turns on only when four variables are set; partial configuration
  silently falls back to plaintext.
- Table-level scoping (`table_allow_regex` / `table_deny_regex`) is applied at catalog extraction,
  but the full guarantee is open upstream (#255): "if particular tables must never be catalogued,
  sampled, or embedded, this is not yet enforceable end-to-end".
- KumoRFM predictions (optional, off unless `KUMO_RFM_API_URL` is set) **upload up to 20 tables of
  rows to an external service**; the README asks for a data review before enabling it.
- By default the three live DB probes that catch silently wrong SQL are off (`DB_PROBE_*`), trading
  always-on query cost for hallucinated literals, JSONB key paths and joins.

### 4.2 Behaviour

- **Compilation owns the join defaults.** Every compilation re-selects which semantic foreign key
  each join uses, so turning one off does not stick. Terms you edited are kept (only tables without
  a term are compiled), but a failed naming leaves a placeholder term with generation status
  `fallback` that later runs skip.
- **Certification is cosmetic for retrieval.** Certifying marks elements as reviewed in the UI and
  in search results; "it doesn't change how the agent retrieves".
- **The ReAct agent does not ask clarifying questions.** `ask_user` exists but is off, needs the
  caller to supply the function, and is never offered on the last turn. Answer synthesis (a
  business answer written from the executed rows, with a number check) is also off by default;
  without it the answer is the `submit.response` the model wrote *before* the query ran.
- **Inferred foreign keys can be accepted without data checks** when `PREVENT_SEMANTIC_FK_DB_QUERIES`
  is true on a costly warehouse; they are then accepted on name and description alone.
- BigQuery jobs are capped at 40 GiB billed per query; a profiling query over the cap fails and the
  column is left unprofiled.

### 4.3 Maturity

- Public since around October 2026 (1.1.0); 1.3.0 (2026-11-24) replaced the LangGraph text-to-SQL
  implementation with a single ReAct agent and removed several automatic SQL validation and repair
  behaviours.
- **Benchmarks are claims, not published results.** The 1.3.0 notes report up to 20% higher accuracy
  and 4× lower token use than the previous agent on BEAVER with one model, and first place on
  BEAVER and BIRD-Interact-A/-C "when this release was prepared". The eval repository ships the
  harness; the leaderboard position must be reproduced with your own questions and gold SQL.
- A third-party audit (7 Nov 2026) reported silent duplicate columns from the SQLite connector on a
  pre-1.3 build; 1.3.0 notes claim distinct labels for duplicate column names (#397). Re-verify
  before trusting the file-based connectors.
- Ossie 0.3 interchange is an open gap (#682): the backend pins an Ossie converter that accepts
  0.2.x while other converters already emit 0.3.0.dev0.
- The MCP install from git had no ref to pin until the `v1.3.0` tag; `main` moves daily.

### 4.4 Licence

Apache-2.0 with SPDX headers on every NVIDIA file; fine for internal, optional and commercial use.
Third-party notices include `mysql-connector-python` under GPL-2.0 with the Universal FOSS
Exception, which matters only if you redistribute a bundled build, and the Kumo relational client
under Apache-2.0. The Ossie converter is Apache-2.0.

## 5. Fit with okf-god

The overlap is small because the two tools use "ontology" for different things:

| | okf-god | Auto Ontology |
| --- | --- | --- |
| Unit | OKF concept (markdown or OKF-HTML document with frontmatter) | Term, column attribute, SQL attribute, semantic foreign key |
| Edges | Markdown and HTML links with predicates from OKF carriers | Joins between tables, lineage to columns |
| Ontology meaning | Vocabulary of concept types and predicates over a bundle (emergent, declared, externally grounded) | Business glossary plus physical mappings plus reviewed SQL |
| Inputs | Skill, doc and agent roots | Database schemas, query history, Ossie YAML |
| Storage | In-memory catalog and graph; optional ArcadeDB projection | Postgres + pgvector |
| Consumer | pi tools (`okf_links`, `okf_schema`, `okf_query`) | ReAct agent behind Chat, REST and MCP |

- **No document ingestion.** Auto Ontology cannot index, map or ground OKF bundles; it is not a
  candidate for any of the Phase 1–3 roadmap in the knowledge-graph note.
- **The one real bridge is Ossie YAML.** An OKF concept could point at an exported Ossie model as
  an external grounding artefact, in the same spirit as the "external grounding" layer of the
  three-layer ontology design. That is a possible future link, not a reason to adopt the tool.
- **As an MCP server it is just another tool provider.** If a deployment existed, pi could install
  it by URL like any other server; nothing in okf-god needs to change, and nothing in okf-god
  benefits.

## 6. Verdict

| Question | Answer | Condition |
| --- | --- | --- |
| Can okf-god embed it as an optional library? | **No** | Python vs TypeScript; ~450 packages; git-pinned dependency; different domain |
| Can pi use it as an optional MCP tool server? | **Yes, conditionally** | A full deployment must already run; sign-in works from pi (unverified); the user accepts the §4 caveats |
| Is it useful for OKF knowledge (skills, docs, agents)? | **No** | It does not ingest documents |
| Is it useful for a project with relational data and open-ended questions? | **Possibly** | Several sources with overlapping or conflicting definitions, business vocabulary, a context budget that cannot hold the documentation. For one well-modelled source and a fixed question set, direct SQL is enough (their own guidance) |
| Is the licence a problem? | **No** | Apache-2.0; GPL exception on the MySQL driver only matters for redistribution |
| Should it be adopted now? | **Not into okf-god** | Evaluate per project with own questions after the trial in §7; re-check maturity after a few releases |

## 7. Cheapest evaluation path

About an hour, on a trusted machine, for a project that has a SQLite or DuckDB file with real
data:

1. Copy `.env.example` to `.env`; set `AUTH_SECRET`, `APP_URL=http://localhost:3000`, the admin
   email and password, a Postgres password, and `DEFAULT_MODELS_API_KEY` / `_ENDPOINT` / `_MODEL`
   pointing at an OpenAI-compatible endpoint that supports structured output. Leave the `RERANK_*`
   fields on a NeMo endpoint or accept that the bridge-table step has no reranker.
2. Set `CONNECTION_STRINGS` to a `sqlite:///` URI or `duckdb://` path for the file. Do not use a
   production database for a first run: compilation profiles it with SQL.
3. `docker compose up -d --build`, then sign in at `http://localhost:3000`, enable **Settings →
   Semantic Compilation**, and wait for "Semantic compilation is ready".
4. Check that `http://localhost:3000/.well-known/oauth-authorization-server` returns `200`.
5. Start the MCP server next to the stack (`AUTO_ONTOLOGY_API_URL=http://localhost:3000 uvx --from
   "git+https://github.com/NVIDIA/auto-ontology.git#subdirectory=mcp" auto-ontology-mcp`), install
   `http://localhost:3003/mcp` in pi, sign in, and call `check_readiness` before anything else.
6. Measure the lift with `NVIDIA/auto-ontology-eval` on your own questions and gold SQL, with and
   without the ontology, before deciding anything. Judge the ontology by the lift, not by the demo.

An unverified lighter alternative surfaced during research: the third-party
`gogoymh/auto-ontology-mcp`, a standalone MCP server over a database that needs no LLM key. It is
not NVIDIA's code and was not reviewed here.

## 8. Sources

Primary, read locally on 2026-12-01 (`~/projects/auto-ontology`, `main` @ `a2627376`, `v1.3.0`):

- `README.md` (Quickstart, How it works, Use it from your agent, Connectors/models/predictions,
  Evaluate, License, Notice and disclaimer).
- `docs/architecture.md` (services, generate and answer pipelines, limits, relation to MCP tools).
- `docs/mcp.md` and `mcp/README.md`, `mcp/pyproject.toml` (MCP server design, sign-in, tools).
- `docs/connections.md`, `.env.example`, `docker-compose.yml`, `DEPLOYMENT.md`, `pyproject.toml`,
  `THIRD_PARTY_NOTICES.md`, `vendor/wheels/`.
- `AGENTS.md`, `CLAUDE.md`, `skills/nvidia-ontology-setup/SKILL.md`,
  `skills/nvidia-ontology-query/SKILL.md` ("When to use").
- `auto_ontology/utils/rerank.py`, `auto_ontology/utils/model_config.py`,
  `auto_ontology/connectors/registry.py`, `auto_ontology/connectors/duckdb.py`,
  `auto_ontology/connectors/sqlite.py`, `auto_ontology/server/identity.py`,
  `auto_ontology/server/model_interchange/router.py`.
- Line counts from `find … | xargs wc -l` over `auto_ontology`, `mcp` and `frontend`.

Upstream:

- Repository: [NVIDIA/auto-ontology](https://github.com/NVIDIA/auto-ontology).
- [Auto Ontology 1.3.0 release notes](https://github.com/NVIDIA/auto-ontology/releases/tag/v1.3.0)
  (ReAct agent, benchmark claims, Ossie export, image size).
- [Support and document Ossie 0.3 model interchange with current converters (#682)](https://github.com/NVIDIA/auto-ontology/issues/682).
- [docs/mcp.md still says the repo is NVIDIA-internal, but it is public (#403)](https://github.com/NVIDIA/auto-ontology/issues/403).
- [NVIDIA/auto-ontology-eval](https://github.com/NVIDIA/auto-ontology-eval) (evaluation harness).
- [Apache Ossie converters](https://github.com/apache/ossie-converters) (flat core format, NVIDIA
  converter) and the [Apache Ossie rename PR](https://lists.apache.org/thread/l16qc0xgqbynfwn34god51w29ow0ds0g).
- MarkTechPost, [NVIDIA Releases Auto Ontology](https://www.marktechpost.com/2026/11/01/nvidia-auto-ontology-open-source-semantic-layer-ai-agents/)
  (1 Nov 2026): "The eval repo ships a harness, not results."
- SoloSoft, [Auto-Ontology Audited](https://www.solosoft.dev/post/nvidia-auto-ontology-audit-silent-duplicate-columns/)
  (7 Nov 2026): silent duplicate columns from the SQLite connector on a pre-1.3 build.
- Third-party server, unreviewed: [gogoymh/auto-ontology-mcp](https://github.com/gogoymh/auto-ontology-mcp).

Related in this repo:

- [architecture.md](../architecture.md) — the current okf-god design.
- [knowledge-graph-ontology-layer.md](./knowledge-graph-ontology-layer.md) — the typed graph and
  three-layer ontology roadmap that Auto Ontology does not serve.
