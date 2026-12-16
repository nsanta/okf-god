/**
 * okf-god: a pi extension indexing Open Knowledge Format v0.2 resources
 * (skills, docs, agents) with requirement-based lazy loading, §6 graph
 * navigation, and per-session usage tracking.
 *
 * Everything heavy is lazy: the factory body registers tools, commands, and
 * event handlers only; the catalog and link graph are built on first use or
 * after session_start, never in the factory body.
 */
import { mkdir, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  SessionStartEvent,
  ToolCallEvent,
  ToolResultEvent,
  ToolResultEventResult,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { extractCatalogPaths } from "./bash-paths.ts";
import { readArcadeConfig, syncToArcade } from "./arcadedb.ts";
import { checkDocument, describeFindings, type Finding } from "./check.ts";
import { readBundleMetaAll, type BundleMeta } from "./bundle.ts";
import {
  CatalogCache,
  RESERVED_FILENAMES,
  scanCatalog,
  type CatalogEntry,
  type CatalogKind,
  type CatalogRoots,
  CATALOG_KINDS,
} from "./catalog.ts";
import { describeDoctor, doctorBundle, DOCTOR_SECTIONS, type DoctorSection } from "./doctor.ts";
import { toAsciiGraph } from "./graph-ascii.ts";
import { buildLinkGraph, type LinkEdge, type LinkGraph } from "./graph.ts";
import {
  describeDiagnostics,
  describeOntology,
  diagnose,
  discoverOntology,
  type Ontology,
} from "./ontology.ts";
import { GraphPopupComponent } from "./graph-popup.ts";
import { isHtmlPath } from "./htmlmeta.ts";
import { capped, describeEntry, mapBundle, sectionLine, sectionRange, sectionSize } from "./map.ts";
import {
  cutLines,
  cutSection,
  readResource,
  resolveCap,
  SectionIndexCache,
  type EntryIndex,
  type ReadView,
} from "./reader.ts";
import {
  findSection,
  sliceSection,
  skeletonLines,
  truncate,
  type Section,
  type SectionLookup,
} from "./sections.ts";
import {
  EXPORT_FILE_NAMES,
  EXPORT_FORMATS,
  exportGraph,
  type ExportFormat,
  type ExportInput,
} from "./export.ts";
import {
  proposeScaffold,
  renderScaffold,
  settleLinks,
  siblingEdgesOf,
  suggestLinks,
  suggestedLinkDetails,
  suggestionBlock,
  suggestionCount,
  type NamedLink,
  type ScaffoldRequest,
  type SuggestedLinkDetails,
} from "./scaffold.ts";
import { isCurrent, replacementFor } from "./policy.ts";
import { configExclude, loadConfig, resolveRoots, type OkfConfig } from "./roots.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { resolveCatalogEntry, OKF_SEARCH_CALL } from "./resolve.ts";
import { bestSectionFor, searchEntries, tokenize, type SectionMap } from "./search.ts";
import {
  impact,
  MAX_DEPTH,
  neighborhood,
  shortestPaths,
  treeAround,
  type TraverseOptions,
} from "./traverse.ts";
import { loadVocabulary, normalizePredicate, type Vocabulary } from "./vocabulary.ts";
import { stalenessState } from "./trust.ts";
import { buildUsageRows, UsagePopupComponent } from "./usage-popup.ts";
import {
  estimateTokens,
  isUsageEvent,
  ledgerLine,
  UsageRegistry,
  type UsageEvent,
  type UsageSource,
} from "./usage.ts";

const USAGE_ENTRY_TYPE = "okf-god:usage";
const WIDGET_ID = "okf-god";
const LIST_DESCRIPTION_WIDTH = 80;
const LINK_NAME_CAP = 5;
const COMMAND_TEXT_CAP = 1200;
const OUTLINE_CAP = 100;

interface CatalogState {
  entries: CatalogEntry[];
  roots: CatalogRoots;
  cache: CatalogCache;
  /** Bundle-root metadata (OKF v0.3 §8.1), one per root that declares it. */
  bundles: BundleMeta[];
  /** The loaded okf.json, for settings that are not roots (the graph backend). */
  config: OkfConfig | undefined;
}

/** Default export: the extension factory (sync, no heavy work). */
export default function okfGodExtension(pi: ExtensionAPI): void {
  let cwd = process.cwd();
  let catalogPromise: Promise<CatalogState> | null = null;
  let graphPromise: Promise<LinkGraph> | null = null;
  let ontologyPromise: Promise<Ontology> | null = null;
  let vocabularyPromise: Promise<Vocabulary> | null = null;
  // Section indexes are read per entry, on demand (every okf_read view but full, okf_search's body scope), never at scan time.
  const sectionIndexes = new SectionIndexCache();
  const usage = new UsageRegistry();
  // Native tool detection stashes catalog matches per tool call; `via` keeps
  // the detection route so tool_result maps the right UsageSource per entry.
  const pendingReads = new Map<string, { via: "read" | "bash"; entries: CatalogEntry[] }>();

  // --- lazy state ---------------------------------------------------------

  function ensureCatalog(): Promise<CatalogState> {
    if (!catalogPromise) {
      const state = (async (): Promise<CatalogState> => {
        const config = await loadConfig(cwd);
        const roots = resolveRoots(cwd, config);
        const cache = new CatalogCache();
        const entries = await scanCatalog(roots, { cache, exclude: configExclude(config) });
        const allRoots = [...new Set([...roots.skill, ...roots.doc, ...roots.agent])];
        const bundles = await readBundleMetaAll(allRoots);
        return { entries, roots, cache, bundles, config };
      })();
      // On failure, allow a later retry instead of caching the rejection.
      catalogPromise = state.catch((error) => {
        catalogPromise = null;
        throw error;
      });
    }
    return catalogPromise;
  }

  function ensureVocabulary(): Promise<Vocabulary> {
    if (!vocabularyPromise) {
      const vocabulary = ensureCatalog().then((state) =>
        loadVocabulary(state.entries, state.bundles),
      );
      vocabularyPromise = vocabulary.catch((error) => {
        vocabularyPromise = null;
        throw error;
      });
    }
    return vocabularyPromise;
  }

  function ensureGraph(): Promise<LinkGraph> {
    if (!graphPromise) {
      const graph = Promise.all([ensureCatalog(), ensureVocabulary()]).then(([state, vocabulary]) =>
        buildLinkGraph(state.entries, { roots: state.roots, bundles: state.bundles, vocabulary }),
      );
      graphPromise = graph.catch((error) => {
        graphPromise = null;
        throw error;
      });
    }
    return graphPromise;
  }

  function ensureOntology(): Promise<Ontology> {
    if (!ontologyPromise) {
      const ontology = Promise.all([ensureCatalog(), ensureGraph(), ensureVocabulary()]).then(
        ([state, graph, vocabulary]) =>
          discoverOntology(state.entries, graph, { bundles: state.bundles, vocabulary }),
      );
      ontologyPromise = ontology.catch((error) => {
        ontologyPromise = null;
        throw error;
      });
    }
    return ontologyPromise;
  }

  function invalidateCaches(): void {
    catalogPromise = null;
    graphPromise = null;
    ontologyPromise = null;
    vocabularyPromise = null;
    sectionIndexes.clear();
  }

  // --- usage tracking and widget -----------------------------------------

  /**
   * The one recording path for live events: the call's events go through the
   * registry's per-call method, each recorded event is appended to the session
   * as recorded, and the widget is refreshed.
   */
  function recordUsage(events: UsageEvent[], ctx?: ExtensionContext): void {
    for (const recorded of usage.recordCall(events)) {
      try {
        pi.appendEntry(USAGE_ENTRY_TYPE, recorded);
      } catch {
        // persistence is best-effort; never crash the session over it
      }
    }
    if (ctx) updateUsageWidget(ctx);
  }

  function updateUsageWidget(ctx: ExtensionContext): void {
    try {
      if (!ctx.hasUI) return;
      const counts = usage.counts();
      const total = counts.skill + counts.doc + counts.agent;
      if (total === 0) {
        ctx.ui.setWidget(WIDGET_ID, undefined, { placement: "belowEditor" });
        return;
      }
      const parts: string[] = [];
      if (counts.skill > 0) parts.push(`${counts.skill} skill${counts.skill === 1 ? "" : "s"}`);
      if (counts.doc > 0) parts.push(`${counts.doc} doc${counts.doc === 1 ? "" : "s"}`);
      if (counts.agent > 0) parts.push(`${counts.agent} agent${counts.agent === 1 ? "" : "s"}`);
      ctx.ui.setWidget(WIDGET_ID, [`OKF ▸ ${parts.join(" · ")} (this session)`], {
        placement: "belowEditor",
      });
    } catch {
      // widget failures must never crash the session
    }
  }

  function warn(ctx: ExtensionContext, error: unknown): void {
    try {
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(`okf-god: ${message}`, "warning");
    } catch {
      // ignore
    }
  }

  // --- resolution helpers -------------------------------------------------

  async function resolveEntry(
    query: { path?: string; name?: string },
    hints: LookupHints,
  ): Promise<CatalogEntry | string> {
    const state = await ensureCatalog();
    // resolveCatalogEntry implements the full path ladder (absolute, display
    // form kind/name, root-relative suffix) plus the historical name fallbacks;
    // its not-found messages name the calling tool's search call.
    const resolved = resolveCatalogEntry(state.entries, query, { searchCall: hints.search });
    return "error" in resolved ? resolved.error : resolved;
  }

  // --- tools ---------------------------------------------------------------

  const kindSchema = Type.Union([
    Type.Literal("skill"),
    Type.Literal("doc"),
    Type.Literal("agent"),
  ]);

  function textResult(text: string, details: unknown) {
    return { content: [{ type: "text" as const, text }], details };
  }

  /**
   * The section index of every pool entry, requested through the memo in
   * pool order, one at a time; a query with no tokens requests none. An entry
   * whose file cannot be read yields no sections and no error.
   */
  async function poolSections(
    pool: CatalogEntry[],
    query: string,
    kind: CatalogKind | undefined,
  ): Promise<SectionMap> {
    const sections = new Map<CatalogEntry, readonly Section[]>();
    if (tokenize(query).length === 0) return sections;
    for (const entry of pool) {
      if (kind && entry.kind !== kind) continue;
      sections.set(entry, (await sectionIndexes.get(entry)).sections);
    }
    return sections;
  }

  /** One graph edge, compact: `kind/name · status · predicate (source)` or the unresolved target. */
  function describeEdge(edge: LinkEdge): string {
    if (!edge.entry) {
      const state = edge.targetState === "non-concept" ? "(not a concept)" : "(broken)";
      return `→ ${state} ${edge.rawTarget}`;
    }
    const parts = [`${edge.entry.kind}/${edge.entry.name}`, edge.entry.status ?? "stable"];
    if (edge.kind) parts.push(viaLabel(edge));
    return `→ ${parts.join(" · ")}`;
  }

  /** `predicate (what supplied it)` or `link` for a plain link. */
  function viaLabel(edge: LinkEdge): string {
    if (!edge.kind) return "link";
    return edge.kindSource ? `${edge.kind} (${edge.kindSource})` : edge.kind;
  }

  /** Resolve a single string that may be a path, a display form, or a name. */
  async function resolveQuery(query: string): Promise<CatalogEntry | string> {
    const state = await ensureCatalog();
    const byPath = resolveCatalogEntry(state.entries, { path: query });
    if (!("error" in byPath)) return byPath;
    const byName = resolveCatalogEntry(state.entries, { name: query });
    return "error" in byName ? byPath.error : byName;
  }

  /**
   * `okf { operation: "find" }`: the section that answers a question, in one call.
   *
   * The search and the read it would otherwise take are two turns, and every turn
   * re-sends the whole context: this gathers each match's best section through the
   * same lazy index, then returns at most `FIND_LIMIT` of them, whole sections
   * only, inside one budget (1500 tokens by default, so about 6000 characters).
   * Nothing is written and the text is booked in the ledger like any read.
   */
  async function findView(
    params: FindParams,
    ctx: ExtensionContext,
    hints: LookupHints,
  ): Promise<TextResult> {
    try {
      const query = typeof params.query === "string" ? params.query.trim() : "";
      if (query.length === 0) {
        const error = `${hints.find} needs a query.`;
        return textResult(error, { error });
      }
      const state = await ensureCatalog();
      const pool = params.current ? state.entries.filter(isCurrent) : state.entries;
      const matches = searchEntries(pool, query, {
        kind: params.kind,
        sections: await poolSections(pool, query, params.kind),
      });
      const withSections = matches
        .filter((match) => match.section !== undefined)
        .slice(0, FIND_LIMIT);
      if (withSections.length === 0) {
        const text =
          matches.length === 0
            ? `No OKF resource matches "${query}".`
            : `No section of ${matches.length === 1 ? "the match" : `the ${matches.length} matches`} holds "${query}"; ${hints.search} names them.`;
        return textResult(text, { results: [] });
      }
      const cap = resolveCap("find", params.maxChars, params.maxTokens);
      const perItem = Math.max(400, Math.floor(cap / withSections.length));
      const blocks: string[] = [];
      const results: Array<Record<string, unknown>> = [];
      const usages: Array<{ entry: CatalogEntry; text: string; rawChars: number }> = [];
      let truncated = false;
      for (const match of withSections) {
        const index = await sectionIndexes.get(match.entry);
        const slice = cutSection(sliceSection(index, match.section!), match.section!, perItem);
        truncated = truncated || slice.truncated;
        blocks.push(
          `${displayPath(match.entry.path, cwd)} · ${match.entry.kind}/${match.entry.name} · ${match.entry.status ?? "stable"} · score ${match.score.toFixed(1)}\n` +
            `${sectionRange(match.section!)}\n\n${slice.text}`,
        );
        results.push({
          kind: match.entry.kind,
          name: match.entry.name,
          path: match.entry.path,
          section: match.section!.label,
        });
        // An empty index books nothing, as a section read of one does.
        if (index.rawChars !== undefined) {
          usages.push({ entry: match.entry, text: slice.text, rawChars: index.rawChars });
        }
      }
      const header = `OKF find "${query}" — ${withSections.length} section${withSections.length === 1 ? "" : "s"}${matches.length > withSections.length ? ` of ${matches.length} match${matches.length === 1 ? "" : "es"}` : ""}:`;
      const text = [header, ...blocks].join("\n\n");
      recordUsage(
        usages.map((usage) => readUsage(usage.entry, usage.text, usage.rawChars)),
        ctx,
      );
      return textResult(text, { results, truncated });
    } catch (error) {
      warn(ctx, error);
      return textResult(
        `${hints.find} failed: ${error instanceof Error ? error.message : String(error)}`,
        { error: String(error) },
      );
    }
  }

  pi.registerTool({
    name: "okf",
    label: "OKF",
    description:
      "The OKF bundle: use it instead of grep and whole-file reads. find answers a question with the section that holds it (one call); " +
      "search ranks the catalog; read loads a resource by path or name with its summary and links, then the view's text and a report of " +
      "what was left out; list tabulates it. Each operation reads only its own parameters.",
    promptSnippet: "The OKF bundle: find a section, search, read, list",
    promptGuidelines: [
      'okf { operation: "find", query } answers a question about these docs in one call; okf { operation: "search" } to discover, okf { operation: "read" } to load.',
    ],
    parameters: Type.Object({
      operation: Type.Union(
        [Type.Literal("find"), Type.Literal("search"), Type.Literal("read"), Type.Literal("list")],
        { description: "find, search, read or list; each reads only its own parameters" },
      ),
      query: Type.Optional(
        Type.String({
          description: "find/search: the question or keywords; read: picks the answering section",
        }),
      ),
      kind: Type.Optional(kindSchema),
      current: Type.Optional(
        Type.Boolean({ description: "Leaves out deprecated and unknown statuses" }),
      ),
      scope: Type.Optional(
        Type.Union([Type.Literal("frontmatter"), Type.Literal("body")], {
          description: "search: frontmatter (default) or body (also headings and first sentences)",
        }),
      ),
      path: Type.Optional(Type.String()),
      name: Type.Optional(
        Type.String({ description: "Unique resource name, alternative to path" }),
      ),
      maxChars: Type.Optional(
        Type.Number({ description: "Characters (default 6000-20000, by view)" }),
      ),
      maxTokens: Type.Optional(
        Type.Number({ description: "Budget in tokens (chars/4); smaller of it and maxChars" }),
      ),
      links: Type.Optional(
        Type.Boolean({ description: "Links: line (default: no on a section read)" }),
      ),
      view: Type.Optional(
        Type.Union(
          [
            Type.Literal("auto"),
            Type.Literal("full"),
            Type.Literal("outline"),
            Type.Literal("skeleton"),
            Type.Literal("section"),
          ],
          {
            description:
              "auto (default): outline and opening text; full; outline; skeleton; section",
          },
        ),
      ),
      section: Type.Optional(
        Type.String({ description: 'Heading path ("Usage > Options") or a unique heading text' }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      // A direct call carries no schema validation: the operation is read loosely, and
      // the dispatch errors are answered before any scan.
      const { operation } = params as { operation?: unknown };
      if (operation === undefined) {
        const error = 'okf needs an operation: "find", "search", "read" or "list".';
        return textResult(error, { error });
      }
      if (operation === "find") return findView(params as FindParams, ctx, OKF_HINTS);
      if (operation === "search") {
        if (params.query === undefined) {
          const error = 'okf { operation: "search" } needs a query.';
          return textResult(error, { error });
        }
        return searchView({ ...params, query: params.query }, ctx, OKF_HINTS);
      }
      if (operation === "read") return readView(params, ctx, OKF_HINTS);
      if (operation === "list") return listView(params, ctx, OKF_HINTS);
      const error = `Unknown operation "${String(operation)}" for okf: use "find", "search", "read" or "list".`;
      return textResult(error, { error });
    },
  });

  /** The config-resolved doc roots, for the adoption hints (no catalog scan). */
  let docRootsMemo: string[] | undefined;
  /** True once the session has called `okf`: the adoption hint is for a session that has not. */
  let okfUsedThisSession = false;
  /** True once the one-time note after a native read or grep has been appended. */
  let okfHintedThisSession = false;

  /** `okf_search` and `okf { operation: "search" }`: one search; the error names the calling tool's call. */
  async function searchView(
    params: SearchParams,
    ctx: ExtensionContext,
    hints: LookupHints,
  ): Promise<TextResult> {
    try {
      const scope = scopeOf(params.scope);
      if (scope === "invalid") {
        const error = `Unknown scope "${params.scope}" for ${hints.search}: use "frontmatter" or "body".`;
        return textResult(error, { error });
      }
      const state = await ensureCatalog();
      const pool = params.current ? state.entries.filter(isCurrent) : state.entries;
      // The body scope adds each entry's best section, read through the memo;
      // the default never asks for an index, so no body is read.
      const matches = searchEntries(pool, params.query, {
        kind: params.kind,
        sections:
          scope === "body" ? await poolSections(pool, params.query, params.kind) : undefined,
      });
      if (matches.length === 0) {
        return textResult(`No OKF resources match "${params.query}".`, { results: [] });
      }
      const lines = matches.map((match, index) => {
        const desc = match.entry.description ? ` — ${truncate(match.entry.description, 100)}` : "";
        const section = match.section ? ` › ${sectionRange(match.section)}` : "";
        return `${index + 1}. ${describeEntry(match.entry)}${section} · score ${match.score.toFixed(1)}${desc}`;
      });
      const header = `OKF search "${params.query}"${params.kind ? ` (${params.kind}s only)` : ""}${params.current ? " (current only)" : ""}${scope === "body" ? " (scope: body)" : ""} — ${matches.length} match${matches.length === 1 ? "" : "es"}:`;
      return textResult([header, ...lines].join("\n"), {
        results: matches.map((match) => ({
          kind: match.entry.kind,
          name: match.entry.name,
          path: match.entry.path,
        })),
      });
    } catch (error) {
      warn(ctx, error);
      return textResult(
        `${hints.search} failed: ${error instanceof Error ? error.message : String(error)}`,
        { results: [] },
      );
    }
  }

  pi.registerTool({
    name: "okf_search",
    label: "OKF Search",
    // Hidden: registered but unreachable, the declared lookup being `okf`. Unchanged, so un-hiding it brings it back as it was.
    exposure: "hidden",
    description:
      "Keyword search over the OKF catalog (skills, docs, agents): the top 8 matches with status and trust signals. `current: true` leaves out deprecated and unknown statuses.",
    promptSnippet: "Search the OKF catalog before reading resources",
    promptGuidelines: ["okf_search to discover, okf_read to load."],
    parameters: Type.Object({
      query: Type.String(),
      kind: Type.Optional(kindSchema),
      current: Type.Optional(Type.Boolean()),
      scope: Type.Optional(
        Type.Union([Type.Literal("frontmatter"), Type.Literal("body")], {
          description:
            "frontmatter (default): catalog fields only; body: also matches section headings and first sentences, and names the best section with its lines",
        }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      return searchView(params, ctx, HIDDEN_HINTS);
    },
  });

  /** `okf_read` and `okf { operation: "read" }`: one read; every hint and error names the calling tool's call. */
  async function readView(
    params: ReadParams,
    ctx: ExtensionContext,
    hints: LookupHints,
  ): Promise<TextResult> {
    try {
      const view = viewOf(params.view, params.section);
      if (view === "invalid") {
        const error = `Unknown view "${params.view}" for ${hints.read}: use "auto", "full", "outline", "skeleton" or "section".`;
        return textResult(error, { error });
      }
      const resolved = await resolveEntry(params, hints);
      if (typeof resolved === "string") {
        return textResult(resolved, { error: resolved });
      }
      const entry = resolved;
      const cap = resolveCap(view, params.maxChars, params.maxTokens);
      // links: false omits the Links: line, so the graph is not requested at all. A
      // section read is one section of one document: the line is noise there, and a
      // caller that wants it asks for it.
      const withLinks = params.links ?? view !== "section";

      if (view === "full") {
        const [read, graph, state] = await Promise.all([
          readResource(entry, cap),
          withLinks ? ensureGraph().catch(() => undefined) : undefined,
          ensureCatalog(),
        ]);

        // Frontmatter summary, built from the reader's parse: the body goes out
        // without its block, so this is the one place the block is read.
        const lines = readSummary(
          entry,
          read.frontmatter?.ok ? read.frontmatter.data : {},
          state.entries,
        );
        if (graph) {
          lines.push(linksSection(entry, graph));
        }
        lines.push("", read.text);
        const text = lines.join("\n");
        // The ledger measures the text this call returns, so the read is recorded
        // once that text is assembled: what stands in for the file against the
        // whole file, from the one read the reader already made.
        recordUsage([readUsage(entry, text, read.rawChars)], ctx);
        return textResult(text, readDetails(entry, read.truncated));
      }

      // auto, outline, skeleton and section views: the lazy section index, one read per (re)build. Each
      // books the text it returns against the whole file, as the full view does.
      const index = await sectionIndexes.get(entry);
      if (
        view === "section" ||
        (view === "auto" && params.section === undefined && isQuery(params.query))
      ) {
        // A `query` on a read picks the section that answers it, so locating and
        // reading one section stay one call instead of two turns.
        const wanted = view === "section" ? params.section : undefined;
        const found =
          isQuery(params.query) && wanted === undefined
            ? bestSectionOf(index.sections, params.query!)
            : findSection(index.sections, wanted);
        if (found.status !== "found") {
          // A miss carries the outline so the model self-corrects in one call; no usage.
          const error =
            isQuery(params.query) && wanted === undefined
              ? `No section of ${displayPath(entry.path, cwd)} matches "${params.query}". Outline:`
              : sectionMiss(entry, params.section, found);
          return textResult([error, "Outline:", ...outlineLines(index.sections).lines].join("\n"), {
            error,
          });
        }
        const slice = cutSection(sliceSection(index, found.section), found.section, cap);
        const text = `${sectionRange(found.section)}\n\n${slice.text}`;
        recordUsage([readUsage(entry, text, index.rawChars)], ctx);
        return textResult(text, readDetails(entry, slice.truncated));
      }

      // The same header the full view prints (no Links: line when links: false), then the view's
      // own lines: bounded by the cap, and followed by a report when lines were left out.
      const [graph, state] = await Promise.all([
        withLinks ? ensureGraph().catch(() => undefined) : undefined,
        ensureCatalog(),
      ]);
      const header = readSummary(entry, index.data, state.entries);
      if (graph) {
        header.push(linksSection(entry, graph));
      }
      const body = lineView(view, index, isHtmlPath(entry.path), cap, hints);
      const text = [header.join("\n"), ...body.parts].join("\n\n");
      recordUsage([readUsage(entry, text, index.rawChars)], ctx);
      return textResult(text, readDetails(entry, body.truncated));
    } catch (error) {
      warn(ctx, error);
      return textResult(
        `${hints.read} failed: ${error instanceof Error ? error.message : String(error)}`,
        { error: String(error) },
      );
    }
  }

  pi.registerTool({
    name: "okf_read",
    label: "OKF Read",
    // Hidden: registered but unreachable, the declared lookup being `okf`. Unchanged, so un-hiding it brings it back as it was.
    exposure: "hidden",
    description:
      "Read an OKF resource by path or unique name: its frontmatter summary (type, status, trust, staleness, replaced-by), its links, then the view's text; a view that leaves text out ends with the okf_read call that gets the rest.",
    promptSnippet: "Load an OKF resource with trust/lifecycle signals and related links",
    parameters: Type.Object({
      path: Type.Optional(Type.String()),
      name: Type.Optional(Type.String()),
      maxChars: Type.Optional(
        Type.Number({
          description:
            "Characters (default: 20000 full/outline/skeleton, 6000 auto, 12000 section)",
        }),
      ),
      maxTokens: Type.Optional(
        Type.Number({
          description: "Budget in tokens (characters ÷ 4); the smaller of it and maxChars applies",
        }),
      ),
      links: Type.Optional(Type.Boolean({ description: "Include the Links: line" })),
      view: Type.Optional(
        Type.Union(
          [
            Type.Literal("auto"),
            Type.Literal("full"),
            Type.Literal("outline"),
            Type.Literal("skeleton"),
            Type.Literal("section"),
          ],
          {
            description:
              "auto (default): outline plus the opening text; full: whole text; outline: one line per section; skeleton: headings, first sentences and list heads; section: one section's slice",
          },
        ),
      ),
      section: Type.Optional(
        Type.String({
          description:
            'Heading path ("Usage > Options") or a heading text unique in the document; selects the section view',
        }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      return readView(params, ctx, HIDDEN_HINTS);
    },
  });

  function linksSection(entry: CatalogEntry, graph: LinkGraph): string {
    // Distinct (target, predicate) pairs in first-seen order: repeated links
    // to the same target are one line here, okf_links lists every edge.
    const distinct = (edges: LinkEdge[], key: (edge: LinkEdge) => string): LinkEdge[] => {
      const seen = new Set<string>();
      return edges.filter((edge) => {
        const id = key(edge);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    };
    const outgoing = distinct(
      graph.outgoing(entry.path),
      (edge) => `${edge.entry?.path ?? edge.rawTarget}|${edge.kind ?? ""}`,
    );
    const backlinks = distinct(
      graph.backlinks(entry.path),
      (edge) => `${edge.sourcePath}|${edge.kind ?? ""}`,
    );
    const outgoingNames = outgoing
      .filter((edge) => edge.entry)
      .map((edge) => (edge.kind ? `${edge.entry!.name} (${edge.kind})` : edge.entry!.name));
    const backlinkNames = backlinks
      .map((edge) => {
        const source = graph.entryAt(edge.sourcePath);
        if (!source) return undefined;
        return edge.kind ? `${source.name} (${edge.kind})` : source.name;
      })
      .filter((name): name is string => name !== undefined);
    const parts: string[] = [];
    parts.push(
      outgoingNames.length > 0
        ? `→ ${outgoingNames.slice(0, LINK_NAME_CAP).join(", ")}` +
            (outgoingNames.length > LINK_NAME_CAP
              ? ` (+${outgoingNames.length - LINK_NAME_CAP} more)`
              : "")
        : `→ none (${outgoing.length} raw links)`,
    );
    parts.push(
      backlinkNames.length > 0
        ? `← ${backlinkNames.slice(0, LINK_NAME_CAP).join(", ")}` +
            (backlinkNames.length > LINK_NAME_CAP
              ? ` (+${backlinkNames.length - LINK_NAME_CAP} more)`
              : "")
        : "← none",
    );
    return `Links: ${parts.join(" | ")}`;
  }

  pi.registerTool({
    name: "okf_links",
    label: "OKF Links",
    // Deferred: not declared until activated (--tools +okf_links, defaultTools, tool_search).
    exposure: "deferred",
    description:
      "List resources graph-linked to an OKF resource (OKF §6): outgoing links, backlinks, or both; broken links are marked, never rejected.",
    promptSnippet: "Navigate the OKF link graph around a resource",
    parameters: Type.Object({
      path: Type.Optional(Type.String({ description: "Exact resource file path" })),
      name: Type.Optional(
        Type.String({ description: "Unique resource name (alternative to path)" }),
      ),
      direction: Type.Optional(
        Type.Union([Type.Literal("out"), Type.Literal("back"), Type.Literal("both")], {
          description: "Which links (default both)",
        }),
      ),
      max: Type.Optional(Type.Number({ description: "Maximum per direction (default 10)" })),
      type: Type.Optional(
        Type.String({
          description:
            'Predicate to keep (e.g. depends_on, superseded_by); "link" = untyped links only',
        }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        // A reachable tool sends the model to the declared lookup, never to a hidden one.
        const resolved = await resolveEntry(params, OKF_HINTS);
        if (typeof resolved === "string") {
          return textResult(resolved, { error: resolved });
        }
        const entry = resolved;
        const graph = await ensureGraph();
        const direction = params.direction ?? "both";
        const cap = params.max ?? 10;
        const wanted = params.type
          ? params.type === "link"
            ? undefined
            : normalizePredicate(params.type)
          : null;
        const keep = (edge: LinkEdge): boolean => wanted === null || edge.kind === wanted;

        const lines: string[] = [`Links for ${entry.kind}/${entry.name} (${direction}):`];
        const listed: LinkEdge[] = [];
        if (direction !== "back") {
          for (const edge of graph.outgoing(entry.path).filter(keep).slice(0, cap)) {
            listed.push(edge);
            lines.push(describeEdge(edge));
          }
        }
        if (direction !== "out") {
          for (const edge of graph.backlinks(entry.path).filter(keep).slice(0, cap)) {
            listed.push(edge);
            const source = graph.entryAt(edge.sourcePath);
            lines.push(
              source
                ? `← ${source.kind}/${source.name} · ${source.status ?? "stable"}${edge.kind ? ` · ${viaLabel(edge)}` : ""}`
                : `← (unknown source) ${edge.sourcePath}`,
            );
          }
        }
        const total = listed.length;
        if (total === 0) lines.push("(no links in this direction)");
        return textResult(lines.join("\n"), {
          kind: entry.kind,
          name: entry.name,
          path: entry.path,
          links: total,
          edges: listed.map((edge) => ({
            direction: edge.sourcePath === entry.path ? "out" : "back",
            carrier: edge.carrier,
            kind: edge.kind,
            kindSource: edge.kindSource,
            field: edge.field,
            target: edge.entry?.path,
            rawTarget: edge.rawTarget,
            line: edge.line,
            targetState: edge.targetState,
          })),
        });
      } catch (error) {
        warn(ctx, error);
        return textResult(
          `okf_links failed: ${error instanceof Error ? error.message : String(error)}`,
          { error: String(error) },
        );
      }
    },
  });

  /** `okf_list` and `okf { operation: "list" }`: one table; the failure prefix names the calling tool's call. */
  async function listView(
    params: ListParams,
    ctx: ExtensionContext,
    hints: LookupHints,
  ): Promise<TextResult> {
    try {
      const state = await ensureCatalog();
      const entries = params.kind
        ? state.entries.filter((entry) => entry.kind === params.kind)
        : state.entries;
      if (entries.length === 0) {
        return textResult("The OKF catalog is empty for this selection.", { count: 0 });
      }
      const lines = entries.slice(0, 50).map((entry) => {
        const desc = truncate(entry.description, LIST_DESCRIPTION_WIDTH);
        return `${entry.name} (${entry.kind}) · ${entry.status ?? "stable"} — ${desc}`;
      });
      if (entries.length > 50) lines.push(`… and ${entries.length - 50} more`);
      return textResult(
        [
          `OKF catalog — ${entries.length} resource${entries.length === 1 ? "" : "s"}:`,
          ...lines,
        ].join("\n"),
        {
          count: entries.length,
          entries: entries
            .slice(0, 50)
            .map((entry) => ({ kind: entry.kind, name: entry.name, path: entry.path })),
        },
      );
    } catch (error) {
      warn(ctx, error);
      return textResult(
        `${hints.list} failed: ${error instanceof Error ? error.message : String(error)}`,
        { error: String(error) },
      );
    }
  }

  pi.registerTool({
    name: "okf_list",
    label: "OKF List",
    // Hidden: registered but unreachable, the declared lookup being `okf`. Unchanged, so un-hiding it brings it back as it was.
    exposure: "hidden",
    description:
      "Compact table of the cataloged OKF resources (optionally one kind) with status; at most 50 rows.",
    promptSnippet: "List available OKF skills, docs, and agents",
    parameters: Type.Object({
      kind: Type.Optional(kindSchema),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      return listView(params, ctx, HIDDEN_HINTS);
    },
  });

  pi.registerTool({
    name: "okf_map",
    label: "OKF Map",
    // Deferred: not declared until activated (--tools +okf_map, defaultTools, tool_search).
    exposure: "deferred",
    description:
      'One budgeted page of the whole OKF bundle: a line per concept (`kind/name · status · trust`, an okf { operation: "read" } path, ' +
      "then ` · used N time[s] this session` only for a concept this session used), ranked by this session's usage, then link degree, " +
      "then trust; then the heading outline of the top entries (each label is that call's `section` value); a last line names what " +
      "the budget left out.",
    promptSnippet: "See what an OKF bundle holds, ranked by what this session used",
    parameters: Type.Object({
      maxTokens: Type.Optional(
        Type.Number({
          description: "Budget in tokens for the whole page, 4 characters per token (default 1500)",
        }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        const state = await ensureCatalog();
        // Degrees are half the ranking: a failed graph build leaves every entry at 0, with a warning.
        const graph = await ensureGraph().catch((error) => {
          warn(ctx, error);
          return undefined;
        });
        const { text, details } = await mapBundle({
          entries: state.entries,
          events: usage.events(),
          degreeOf: (path) => graph?.neighbors(path).length ?? 0,
          maxTokens: params.maxTokens,
          sectionsOf: async (entry) => (await sectionIndexes.get(entry)).sections,
        });
        // No usage event and no ledger entry: the map must not lift its own ranking.
        return textResult(text, details);
      } catch (error) {
        warn(ctx, error);
        return textResult(
          `okf_map failed: ${error instanceof Error ? error.message : String(error)}`,
          { error: String(error) },
        );
      }
    },
  });

  // --- knowledge graph and ontology tools ----------------------------------

  pi.registerTool({
    name: "okf_schema",
    label: "OKF Schema",
    // Deferred: not declared until activated (--tools +okf_schema, defaultTools, tool_search).
    exposure: "deferred",
    description:
      "Map the OKF knowledge base before searching: concept types with counts, predicates with their carriers and " +
      "from → to types, hubs, orphans, and the section tree. Pass `type` to describe one type or predicate.",
    promptSnippet: "Map the OKF knowledge base (types, predicates, hubs) before reading",
    parameters: Type.Object({
      type: Type.Optional(
        Type.String({
          description: "One OKF type or predicate to describe; omit for the overview",
        }),
      ),
      diagnostics: Type.Optional(
        Type.Boolean({
          description:
            "Also list advisory diagnostics (undeclared predicates, direction violations)",
        }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        const ontology = await ensureOntology();
        const text = describeOntology(ontology, { type: params.type });
        if (params.type) {
          return textResult(text, { type: params.type });
        }
        let diagnostics = undefined;
        let fullText = text;
        if (params.diagnostics) {
          diagnostics = diagnose({ vocabulary: ontology.vocabulary, ontology });
          const section = describeDiagnostics(diagnostics);
          fullText = section ? `${text}\n${section}` : `${text}\nDiagnostics: none.`;
        }
        return textResult(fullText, {
          diagnostics,
          concepts: ontology.stats.nodes,
          classes: [...ontology.classes.values()].map((info) => ({
            name: info.name,
            count: info.count,
          })),
          predicates: [...ontology.edgeTypes.values()]
            .filter((info) => info.count > 0)
            .map((info) => ({ name: info.name, count: info.count, carriers: info.carriers })),
          untyped: ontology.untyped,
          hubs: ontology.hubs.map((hub) => ({
            kind: hub.entry.kind,
            name: hub.entry.name,
            path: hub.entry.path,
            inDegree: hub.inDegree,
            outDegree: hub.outDegree,
          })),
          orphans: ontology.orphans.length,
          sections: ontology.sections.map((section) => ({
            path: section.path,
            concepts: section.concepts,
          })),
        });
      } catch (error) {
        warn(ctx, error);
        return textResult(
          `okf_schema failed: ${error instanceof Error ? error.message : String(error)}`,
          { error: String(error) },
        );
      }
    },
  });

  pi.registerTool({
    name: "okf_query",
    label: "OKF Query",
    // Deferred: not declared until activated (--tools +okf_query, defaultTools, tool_search).
    exposure: "deferred",
    description:
      "Query the OKF knowledge graph without reading bodies: what a concept reaches through a predicate (`from` + " +
      '`via`; "link" = untyped, "tree" = hierarchy), the shortest chains between two ' +
      "concepts (`from` + `to`), or what points at a concept (`impact`).",
    promptSnippet: "Traverse OKF relations by predicate instead of reading bodies",
    parameters: Type.Object({
      from: Type.Optional(Type.String({ description: "Start: path or name" })),
      to: Type.Optional(
        Type.String({ description: "Second concept: with from, chains between them" }),
      ),
      via: Type.Optional(
        Type.String({
          description:
            'Predicate (depends_on, superseded_by…); "link" = untyped; "tree" = hierarchy; omit = all',
        }),
      ),
      direction: Type.Optional(
        Type.Union([Type.Literal("out"), Type.Literal("in"), Type.Literal("both")], {
          description: "default both",
        }),
      ),
      depth: Type.Optional(Type.Number({ description: `Hops 1-${MAX_DEPTH} (default 1)` })),
      current: Type.Optional(Type.Boolean({ description: "Current concepts only (default true)" })),
      types: Type.Optional(Type.Array(Type.String(), { description: "Only these OKF types" })),
      max: Type.Optional(Type.Number({ description: "Max results (default 20)" })),
      impact: Type.Optional(Type.String({ description: "Concept: what points at it" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        const graph = await ensureGraph();
        const vocabulary = await ensureVocabulary();
        const traverse: TraverseOptions = {
          via: params.via,
          vocabulary,
          direction: params.direction,
          depth: params.depth,
          current: params.current,
          types: params.types,
          max: params.max,
        };

        if (params.to) {
          // Two concepts: the shortest chains between them.
          if (!params.from) {
            return textResult(
              "`to` needs `from`: pass both concepts to find the chains between them.",
              {
                error: "to requires from.",
              },
            );
          }
          const from = await resolveQuery(params.from);
          if (typeof from === "string") return textResult(from, { error: from });
          const to = await resolveQuery(params.to);
          if (typeof to === "string") return textResult(to, { error: to });
          const paths = shortestPaths(graph, from, to, traverse);
          if (paths.length === 0) {
            return textResult(
              `No chain between ${from.kind}/${from.name} and ${to.kind}/${to.name} within ${MAX_DEPTH} hops${params.via ? ` via ${params.via}` : ""}.`,
              { paths: [] },
            );
          }
          const lines = [
            `Shortest chains from ${from.kind}/${from.name} to ${to.kind}/${to.name} (${paths[0]!.nodes.length - 1} hop${paths[0]!.nodes.length === 2 ? "" : "s"}):`,
          ];
          paths.forEach((path, index) => {
            const parts: string[] = [];
            path.nodes.forEach((node, i) => {
              parts.push(`${node.kind}/${node.name}`);
              if (i < path.edges.length) parts.push(`→(${viaLabel(path.edges[i]!)})`);
            });
            lines.push(`${index + 1}. ${parts.join(" ")}`);
          });
          return textResult(lines.join("\n"), {
            paths: paths.map((path) => ({
              nodes: path.nodes.map((node) => ({
                kind: node.kind,
                name: node.name,
                path: node.path,
              })),
              edges: path.edges.map((edge) => ({ kind: edge.kind ?? null, carrier: edge.carrier })),
            })),
          });
        }

        if (params.impact) {
          const from = await resolveQuery(params.impact);
          if (typeof from === "string") return textResult(from, { error: from });
          const reached = impact(graph, from, traverse);
          const lines = [
            `Impact of ${from.kind}/${from.name} (what points at it, nearest first):`,
            ...reached.map((reach) => reachLine(reach)),
          ];
          if (reached.length === 0) lines.push("(nothing points at it)");
          return textResult(lines.join("\n"), { results: reached.map(reachDetails) });
        }

        if (!params.from) {
          return textResult(
            "Provide one of: `from` (a concept to start from, optionally with `to` for the chains between two), or `impact` (a concept).",
            { error: "Provide from (with optional to) or impact." },
          );
        }
        const from = await resolveQuery(params.from);
        if (typeof from === "string") return textResult(from, { error: from });

        if (params.via?.trim() === "tree") {
          const tree = treeAround(graph, from);
          const lines = [
            `Around ${from.kind}/${from.name}:`,
            `section: ${tree.section || "(root)"} · parent: ${tree.parentSection === undefined ? "none (bundle root)" : tree.parentSection || "(root)"} · subsections: ${tree.subsections.length > 0 ? tree.subsections.join(", ") : "none"}`,
            `siblings (${tree.siblings.length}): ${tree.siblings.length > 0 ? tree.siblings.map((sibling) => `${sibling.kind}/${sibling.name}`).join(", ") : "none"}`,
          ];
          return textResult(lines.join("\n"), {
            section: tree.section,
            parentSection: tree.parentSection ?? null,
            subsections: tree.subsections,
            siblings: tree.siblings.map((sibling) => ({
              kind: sibling.kind,
              name: sibling.name,
              path: sibling.path,
            })),
          });
        }

        const reached = neighborhood(graph, from, traverse);
        const viaLabelText = params.via?.trim() ? `via ${params.via.trim()}` : "via any edge";
        const header = `Neighborhood of ${from.kind}/${from.name} ${viaLabelText} (${params.direction ?? "both"}, depth ${Math.min(MAX_DEPTH, Math.max(1, Math.floor(params.depth ?? 1)))}):`;
        if (reached.length === 0) {
          const unfiltered = neighborhood(graph, from, { ...traverse, current: false });
          const hint =
            unfiltered.length > 0
              ? ` ${unfiltered.length} non-current concept${unfiltered.length === 1 ? " is" : "s are"} reachable but left out (current: false shows them).`
              : "";
          return textResult(
            `No concepts reachable from ${from.kind}/${from.name} ${viaLabelText}.${hint}`,
            {
              results: [],
            },
          );
        }
        return textResult([header, ...reached.map(reachLine)].join("\n"), {
          results: reached.map(reachDetails),
        });
      } catch (error) {
        warn(ctx, error);
        return textResult(
          `okf_query failed: ${error instanceof Error ? error.message : String(error)}`,
          { error: String(error) },
        );
      }
    },
  });

  function reachLine(reach: { entry: CatalogEntry; depth: number; edge: LinkEdge }): string {
    const parts = [
      `depth ${reach.depth}`,
      `${reach.entry.kind}/${reach.entry.name}`,
      reach.entry.status ?? "stable",
      `via ${viaLabel(reach.edge)}`,
    ];
    if (reach.edge.line) parts.push(`line ${reach.edge.line}`);
    return parts.join(" · ");
  }

  function reachDetails(reach: { entry: CatalogEntry; depth: number; edge: LinkEdge }): unknown {
    return {
      kind: reach.entry.kind,
      name: reach.entry.name,
      path: reach.entry.path,
      depth: reach.depth,
      via: reach.edge.kind ?? null,
      carrier: reach.edge.carrier,
      line: reach.edge.line ?? null,
    };
  }

  // --- contract and gate: scaffold a concept, check a draft -----------------

  /** Resolve a link query (path, display form, or name) to a catalog entry. */
  async function resolveLinkTarget(query: string): Promise<CatalogEntry | undefined> {
    const state = await ensureCatalog();
    const byPath = resolveCatalogEntry(state.entries, { path: query });
    if (!("error" in byPath)) return byPath;
    const byName = resolveCatalogEntry(state.entries, { name: query });
    return "error" in byName ? undefined : byName;
  }

  /** A `links` entry as the request gave it: a plain string is its own target, an object names `target` and `predicate`. */
  function linkEntry(item: unknown): { target: unknown; predicate: unknown } {
    if (typeof item !== "object" || item === null) return { target: item, predicate: undefined };
    const { target, predicate } = item as { target?: unknown; predicate?: unknown };
    return { target, predicate };
  }

  /** An unresolved target as the not-linked line spells it: as written for a string, JSON for anything else. */
  function spellTarget(target: unknown): string {
    return typeof target === "string" ? target : (JSON.stringify(target) ?? String(target));
  }

  pi.registerTool({
    name: "okf_scaffold",
    label: "OKF Scaffold",
    // Deferred: not declared until activated (--tools +okf_scaffold, defaultTools, tool_search).
    exposure: "deferred",
    description:
      "Propose an OKF concept and its skeleton from the live bundle; suggested typed links are printed, never written. " +
      "`write` creates the file, never overwrites.",
    promptSnippet: "Scaffold a new OKF concept before writing its body",
    promptGuidelines: [
      "Write the body from sources and cite them; never add verified to content you generated; run okf_check afterwards.",
    ],
    parameters: Type.Object({
      title: Type.String({ description: "Display title (file name when name is omitted)" }),
      type: Type.Optional(Type.String({ description: "OKF type; omit to follow neighbours" })),
      section: Type.Optional(Type.String({ description: "Directory in the doc root" })),
      root: Type.Optional(
        Type.String({ description: "Doc root; omit = the one with most concepts" }),
      ),
      name: Type.Optional(Type.String({ description: "File name without extension" })),
      format: Type.Optional(
        Type.Union([Type.Literal("md"), Type.Literal("html")], {
          description: "md (default) or html",
        }),
      ),
      description: Type.Optional(Type.String({ description: "One sentence" })),
      tags: Type.Optional(Type.Array(Type.String(), { description: "Tags" })),
      links: Type.Optional(
        Type.Array(
          Type.Union([
            Type.String(),
            Type.Object({ target: Type.String(), predicate: Type.Optional(Type.String()) }),
          ]),
          { description: "Links under Related: a name or path, or { target, predicate }" },
        ),
      ),
      suggest: Type.Optional(
        Type.Integer({ description: "Typed links to suggest (default 5; 0 for none)" }),
      ),
      actor: Type.Optional(Type.String({ description: "generated.by actor (default pi/<model>)" })),
      write: Type.Optional(Type.Boolean({ description: "Create the file; never overwrites" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        const [state, vocabulary] = await Promise.all([ensureCatalog(), ensureVocabulary()]);
        const request: ScaffoldRequest = {
          title: params.title,
          type: params.type,
          section: params.section,
          root: params.root,
          name: params.name,
          format: params.format,
          description: params.description,
          tags: params.tags,
          actor: params.actor ?? (ctx.model?.id ? `pi/${ctx.model.id}` : "pi/unknown"),
          suggest: params.suggest,
        };
        const proposal = proposeScaffold(state.entries, state.roots, state.bundles, request);
        if ("error" in proposal) {
          const suggestions = proposal.suggestions?.length
            ? `\nSuggestions: ${proposal.suggestions.join(", ")}`
            : "";
          return textResult(`${proposal.error}${suggestions}`, {
            error: proposal.error,
            suggestions: proposal.suggestions ?? [],
            written: false,
          });
        }

        // Each entry's target resolves as before; an entry that resolves to nothing is listed and its predicate never read.
        const named: NamedLink[] = [];
        const unresolvedLinks: string[] = [];
        for (const item of (params.links ?? []) as unknown[]) {
          const { target, predicate } = linkEntry(item);
          if (typeof target === "string" && target.trim()) {
            const entry = await resolveLinkTarget(target.trim());
            if (entry) {
              const href = relative(dirname(proposal.path), entry.path).split(sep).join("/");
              named.push({ entry, href, target, predicate });
              continue;
            }
          }
          unresolvedLinks.push(spellTarget(target));
        }
        const settled = settleLinks(named, proposal, vocabulary);
        if (!settled.ok) return textResult(settled.error, { error: settled.error, written: false });

        const warnings = [...proposal.warnings, ...settled.warnings];
        const details = {
          written: false,
          path: proposal.path,
          format: proposal.format,
          type: proposal.type,
          typeSource: proposal.typeSource,
          warnings,
          unresolvedLinks,
        };

        // An existing file refuses before a suggestion is made; every refusal above built no graph.
        if (params.write) {
          try {
            await stat(proposal.path);
            const error = `Refusing to write ${proposal.path}: it already exists. okf-god never overwrites a concept.`;
            return textResult(error, { ...details, error });
          } catch {
            // absent: safe to create
          }
        }

        // Suggestions are printed, never written: the graph is built only here, and only its build degrades.
        // `details.warnings` is the same array, so the note lands in the header and in the details alike.
        let block: string[] = [];
        let suggested: SuggestedLinkDetails[] | undefined;
        const suggest = suggestionCount(request.suggest);
        if (suggest > 0) {
          suggested = [];
          const graph = await ensureGraph().catch((error) => {
            warnings.push(
              `suggestions skipped: the link graph could not be built (${error instanceof Error ? error.message : String(error)}).`,
            );
            return undefined;
          });
          if (graph) {
            const edges = siblingEdgesOf(state.entries, proposal, graph);
            const set = suggestLinks(
              vocabulary,
              state.entries,
              proposal,
              request.description,
              edges,
              suggest,
            );
            block = suggestionBlock(set, proposal.type);
            suggested = set.links.map(suggestedLinkDetails);
          }
        }
        const resultDetails =
          suggested === undefined ? details : { ...details, suggestedLinks: suggested };
        const head = [
          `Proposed ${proposal.format === "html" ? "OKF-HTML" : "Markdown"} concept at ${proposal.path}`,
          `type: ${proposal.type} (${proposal.typeSource}) · section: ${proposal.section || "(root)"} · format: ${proposal.format}`,
          ...warnings.map((warning) => `note: ${warning}`),
          ...(unresolvedLinks.length
            ? [`not linked (not in the catalog): ${unresolvedLinks.join(", ")}`]
            : []),
          ...(params.write
            ? []
            : ["(not written; pass write: true to create it, then fill the body)"]),
        ];
        // The block sits between two blank lines; a write keeps its blank line before `Wrote …` either way,
        // and a dry run without a block joins the skeleton to the header, as it always did.
        const blockLines = block.length > 0 ? ["", ...block, ""] : params.write ? [""] : [];
        const skeleton = renderScaffold(proposal, request, settled.links);
        if (!params.write)
          return textResult([...head, ...blockLines, skeleton].join("\n"), resultDetails);
        await mkdir(dirname(proposal.path), { recursive: true });
        try {
          // wx (O_EXCL): the file is created only when absent, closing the stat-then-write gap.
          await writeFile(proposal.path, skeleton, { encoding: "utf8", flag: "wx" });
        } catch (writeError) {
          if ((writeError as NodeJS.ErrnoException).code === "EEXIST") {
            const error = `Refusing to write ${proposal.path}: it already exists. okf-god never overwrites a concept.`;
            return textResult(error, { ...resultDetails, error });
          }
          throw writeError;
        }
        invalidateCaches();
        const wrote = `Wrote ${proposal.path} as a draft (unverified). Fill the body from sources, then run okf_check on it.`;
        return textResult([...head, ...blockLines, wrote].join("\n"), {
          ...resultDetails,
          written: true,
        });
      } catch (error) {
        warn(ctx, error);
        return textResult(
          `okf_scaffold failed: ${error instanceof Error ? error.message : String(error)}`,
          { error: String(error) },
        );
      }
    },
  });

  pi.registerTool({
    name: "okf_check",
    label: "OKF Check",
    // Deferred: not declared until activated (--tools +okf_check, defaultTools, tool_search).
    exposure: "deferred",
    description:
      "Check a documentation draft before it enters the bundle, as okf-god will read it: required type, honest " +
      "provenance (generated.by/at, verified entries, self-verification), lifecycle values (status, stale_after, " +
      "superseded_by), links that resolve, declared predicates, and a name the catalog will not shadow. Advisory; " +
      "nothing is modified.",
    promptSnippet: "Check an OKF draft before committing it",
    parameters: Type.Object({
      path: Type.String({
        description: "Draft file path (absolute or relative to the working directory)",
      }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        const [state, vocabulary] = await Promise.all([ensureCatalog(), ensureVocabulary()]);
        const file = isAbsolute(params.path) ? params.path : resolve(cwd, params.path);
        const findings = await checkDocument(file, {
          entries: state.entries,
          roots: state.roots,
          bundles: state.bundles,
          vocabulary,
        });
        const text = describeFindings(displayPath(file, cwd), findings);
        return textResult(text, {
          findings,
          ok: !findings.some((finding: Finding) => finding.severity !== "info"),
        });
      } catch (error) {
        warn(ctx, error);
        return textResult(
          `okf_check failed: ${error instanceof Error ? error.message : String(error)}`,
          { error: String(error) },
        );
      }
    },
  });

  async function checkText(fileArg: string): Promise<{ text: string; needsAttention: boolean }> {
    const [state, vocabulary] = await Promise.all([ensureCatalog(), ensureVocabulary()]);
    const file = isAbsolute(fileArg) ? fileArg : resolve(cwd, fileArg);
    const findings = await checkDocument(file, {
      entries: state.entries,
      roots: state.roots,
      bundles: state.bundles,
      vocabulary,
    });
    return {
      text: describeFindings(displayPath(file, cwd), findings),
      needsAttention: findings.some((finding) => finding.severity !== "info"),
    };
  }

  // --- commands -------------------------------------------------------------

  const kindCompletions = (prefix: string) => {
    const filtered = CATALOG_KINDS.filter((kind) => kind.startsWith(prefix));
    return filtered.length > 0 ? filtered.map((kind) => ({ value: kind, label: kind })) : null;
  };

  async function listText(kind?: string): Promise<string> {
    const state = await ensureCatalog();
    const valid = CATALOG_KINDS.includes(kind as CatalogKind) ? (kind as CatalogKind) : undefined;
    const entries = valid ? state.entries.filter((entry) => entry.kind === valid) : state.entries;
    if (entries.length === 0) return "OKF catalog is empty.";
    const lines = entries.slice(0, 30).map((entry) => {
      const desc = truncate(entry.description, LIST_DESCRIPTION_WIDTH);
      return `${entry.name} (${entry.kind}) · ${entry.status ?? "stable"} — ${desc}`;
    });
    if (entries.length > 30) lines.push(`… and ${entries.length - 30} more`);
    return lines.join("\n");
  }

  pi.registerCommand("okf-list", {
    description: "List OKF catalog resources (optionally: skill | doc | agent)",
    getArgumentCompletions: kindCompletions,
    handler: async (args, ctx) => {
      try {
        ctx.ui.notify(await listText(args.trim() || undefined), "info");
      } catch (error) {
        warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-links", {
    description: "Show graph links around an OKF resource: /okf-links <name>",
    handler: async (args, ctx) => {
      try {
        const name = args.trim();
        if (!name) {
          ctx.ui.notify("Usage: /okf-links <resource-name>", "warning");
          return;
        }
        const state = await ensureCatalog();
        const matches = state.entries.filter((entry) => entry.name === name);
        if (matches.length !== 1) {
          ctx.ui.notify(
            matches.length === 0
              ? `No OKF resource named "${name}".`
              : `"${name}" is ambiguous (${matches.map((entry) => entry.kind).join(", ")}).`,
            "warning",
          );
          return;
        }
        const entry = matches[0]!;
        const graph = await ensureGraph();
        const out = graph.outgoing(entry.path).map(describeEdge);
        const back = graph.backlinks(entry.path).map((edge) => {
          const source = graph.entryAt(edge.sourcePath);
          return source
            ? `← ${source.kind}/${source.name}${edge.kind ? ` · ${edge.kind}` : ""}`
            : `← (unknown) ${edge.sourcePath}`;
        });
        const lines = [`${entry.kind}/${entry.name}:`, ...out, ...back];
        ctx.ui.notify(boundText(lines.join("\n")), "info");
      } catch (error) {
        warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-graph", {
    description:
      "Render the OKF link graph in a scrollable overlay (--mermaid exports Mermaid text)",
    handler: async (args, ctx) => {
      try {
        const graph = await ensureGraph();
        if (args.trim() === "--mermaid") {
          // Text export for Mermaid renderers (the pre-overlay behavior), typed.
          ctx.ui.notify(boundText(graph.toMermaid(40, { typed: true })), "info");
          return;
        }
        const result = toAsciiGraph(graph);
        if (!ctx.hasUI) {
          // No TUI: fall back to a bounded notification with the ASCII lines.
          ctx.ui.notify(boundText(result.lines.join("\n")), "info");
          return;
        }
        await ctx.ui.custom<void>(
          (_tui, theme, _kb, done) => new GraphPopupComponent(result, theme, done),
          {
            overlay: true,
            overlayOptions: { anchor: "center", width: 72, maxHeight: 20 },
          },
        );
      } catch (error) {
        warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-usage", {
    description: "Show OKF resource usage for this session",
    handler: async (_args, ctx) => {
      try {
        const counts = usage.counts();
        const total = counts.skill + counts.doc + counts.agent;
        if (total === 0) {
          ctx.ui.notify("No OKF resources used this session yet.", "info");
          return;
        }
        // Catalog failure must not break the popup: rows fall back to names.
        let titles = new Map<string, string>();
        try {
          const state = await ensureCatalog();
          titles = new Map(state.entries.map((entry) => [entry.path, entry.title || entry.name]));
        } catch {
          // catalog unavailable — names only
        }
        const events = usage.events();
        // Empty when nothing is booked: the popup then takes no line.
        const summaryLine = ledgerLine(usage.ledger()) || undefined;
        if (!ctx.hasUI) {
          const recent = events
            .slice(0, 8)
            .map((event) => `${event.kind}/${event.name} (${event.source})`);
          // The ledger line sits under the counts, ahead of the events the cap can cut.
          ctx.ui.notify(
            boundText(
              `OKF usage — ${counts.skill} skills · ${counts.doc} docs · ${counts.agent} agents\n` +
                (summaryLine ? `${summaryLine}\n` : "") +
                recent.join("\n"),
            ),
            "info",
          );
          return;
        }
        const rows = buildUsageRows(events, { cwd, titleFor: (event) => titles.get(event.path) });
        await ctx.ui.custom<void>(
          (_tui, theme, _kb, done) => new UsagePopupComponent(rows, theme, done, summaryLine),
          {
            overlay: true,
            overlayOptions: { anchor: "center", width: 72, maxHeight: 20 },
          },
        );
      } catch (error) {
        warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-reload", {
    description: "Rescan the OKF catalog and rebuild the link graph",
    handler: async (_args, ctx) => {
      try {
        invalidateCaches();
        const state = await ensureCatalog();
        await ensureGraph();
        const byKind = countByKind(state.entries);
        ctx.ui.notify(
          `OKF catalog reloaded: ${byKind.skill} skills · ${byKind.doc} docs · ${byKind.agent} agents`,
          "info",
        );
      } catch (error) {
        warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-types", {
    description:
      "Show the OKF schema (types, predicates, hubs); /okf-types <name> describes one; --check adds diagnostics",
    handler: async (args, ctx) => {
      try {
        const ontology = await ensureOntology();
        const trimmed = args.trim();
        if (trimmed === "--check") {
          const diagnostics = diagnose({ vocabulary: ontology.vocabulary, ontology });
          const section = describeDiagnostics(diagnostics);
          ctx.ui.notify(
            boundText(section || "OKF diagnostics: none."),
            section ? "warning" : "info",
          );
          return;
        }
        ctx.ui.notify(
          boundText(describeOntology(ontology, { type: trimmed || undefined })),
          "info",
        );
      } catch (error) {
        warn(ctx, error);
      }
    },
  });

  const doctorCompletions = (prefix: string) => {
    const filtered = DOCTOR_SECTIONS.filter((section) => section.startsWith(prefix));
    return filtered.length > 0
      ? filtered.map((section) => ({ value: section, label: section }))
      : null;
  };

  pi.registerCommand("okf-doctor", {
    description: "Report what the bundle asserts but does not declare: /okf-doctor [section]",
    getArgumentCompletions: doctorCompletions,
    handler: async (args, ctx) => {
      const arg = args.trim() as DoctorSection | "";
      if (arg && !DOCTOR_SECTIONS.includes(arg)) {
        ctx.ui.notify(
          `Unknown doctor section "${arg}". Known: ${DOCTOR_SECTIONS.join(", ")}.`,
          "warning",
        );
        return;
      }
      const section = arg || undefined;
      try {
        // The text is not passed through boundText: its note names the okf_*
        // tools, which hold no doctor data. The whole view is bounded here (five
        // items per section) and a section view is meant to be complete.
        const [ontology, graph] = await Promise.all([ensureOntology(), ensureGraph()]);
        const report = doctorBundle(graph, ontology);
        const sections = section ? [section] : [...DOCTOR_SECTIONS];
        const reported = sections.some((name) => report[name].length > 0);
        ctx.ui.notify(describeDoctor(report, section), reported ? "warning" : "info");
      } catch (error) {
        warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-check", {
    description: "Check a documentation draft before it enters the bundle: /okf-check <file>",
    handler: async (args, ctx) => {
      const target = args.trim();
      if (!target) {
        ctx.ui.notify("Usage: /okf-check <file>", "warning");
        return;
      }
      try {
        const result = await checkText(target);
        ctx.ui.notify(boundText(result.text), result.needsAttention ? "warning" : "info");
      } catch (error) {
        warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-export", {
    description:
      "Write the knowledge graph to a file: /okf-export [json|mermaid|jsonld|ntriples|arcadedb] [--force] [file]",
    handler: async (args, ctx) => {
      try {
        const tokens = args.trim().split(/\s+/).filter(Boolean);
        const force = tokens.includes("--force");
        const rest = tokens.filter((token) => token !== "--force");
        const [formatArg, ...pathParts] = rest;
        const format = (formatArg || "json") as ExportFormat;
        if (!EXPORT_FORMATS.includes(format)) {
          ctx.ui.notify(
            `Unknown export format "${format}". Known: ${EXPORT_FORMATS.join(", ")}.`,
            "warning",
          );
          return;
        }
        const state = await ensureCatalog();
        const ontology = await ensureOntology();
        const input: ExportInput = { graph: await ensureGraph(), ontology };
        const target =
          pathParts.length > 0 ? pathParts.join(" ") : join(cwd, EXPORT_FILE_NAMES[format]);
        const file = isAbsolute(target) ? target : resolve(cwd, target);
        if (!force && existsSync(file)) {
          ctx.ui.notify(`Refusing to overwrite ${file}: pass --force to replace it.`, "warning");
          return;
        }
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, exportGraph(input, format), "utf8");
        ctx.ui.notify(
          `Exported ${format} to ${file} (${state.entries.length} concepts, ${input.graph.graphStats().edges} edges).`,
          "info",
        );
      } catch (error) {
        warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-sync", {
    description:
      "Project the knowledge graph into the configured ArcadeDB server (.pi/okf.json graph.backend)",
    handler: async (_args, ctx) => {
      try {
        const [state, ontology, graph] = await Promise.all([
          ensureCatalog(),
          ensureOntology(),
          ensureGraph(),
        ]);
        const arcade = readArcadeConfig(state.config);
        if (!arcade) {
          ctx.ui.notify(
            'No ArcadeDB backend configured: set graph.backend to "arcadedb" in .pi/okf.json, e.g. {"graph": {"backend": "arcadedb", "url": "http://localhost:2480", "database": "okf"}} (API token via OKF_ARCADEDB_TOKEN).',
            "warning",
          );
          return;
        }
        const result = await syncToArcade({ graph, ontology }, arcade);
        ctx.ui.notify(
          `ArcadeDB "${result.database}": ${result.vertices} concepts, ${result.edges} edges projected${result.created ? " (database created)" : ""}.`,
          "info",
        );
      } catch (error) {
        warn(ctx, error);
      }
    },
  });

  // --- session lifecycle ------------------------------------------------------

  pi.on("session_start", (_event: SessionStartEvent, ctx) => {
    try {
      cwd = ctx.cwd || process.cwd();
      // Reconstruct branch-sensitive usage from the active branch (never from
      // every file entry — abandoned branches are alternative histories).
      usageRestoreFromBranch(ctx);
      updateUsageWidget(ctx);
    } catch (error) {
      warn(ctx, error);
    }
  });

  function usageRestoreFromBranch(ctx: ExtensionContext): void {
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "custom") continue;
      const custom = entry as { type: "custom"; customType?: string; data?: unknown };
      if (custom.customType !== USAGE_ENTRY_TYPE) continue;
      if (isUsageEvent(custom.data)) usage.record(custom.data);
    }
  }

  // --- native activity detection ---------------------------------------------

  pi.on("tool_call", async (event: ToolCallEvent, ctx) => {
    try {
      const input = (event.input ?? {}) as Record<string, unknown>;

      // Agent spawns: subagent-ish tools carrying an agent name parameter.
      if (/subagent|agent/i.test(event.toolName)) {
        const agentName = typeof input["agent"] === "string" ? input["agent"].trim() : "";
        if (agentName) {
          try {
            const state = await ensureCatalog();
            const match = state.entries.find(
              (entry) =>
                entry.kind === "agent" && (entry.name === agentName || entry.path === agentName),
            );
            recordUsage(
              [
                {
                  kind: "agent",
                  name: match?.name ?? agentName,
                  path: match?.path ?? "",
                  source: "agent_spawn",
                  ts: Date.now(),
                },
              ],
              ctx,
            );
          } catch {
            // catalog unavailable: record without resolution
            recordUsage(
              [
                {
                  kind: "agent",
                  name: agentName,
                  path: "",
                  source: "agent_spawn",
                  ts: Date.now(),
                },
              ],
              ctx,
            );
          }
        }
      }

      // Read-shaped tools reading a cataloged skill, doc, or agent file. Awaited so
      // pendingReads is settled before the matching tool_result can fire. `okf` matches
      // none of the detection shapes above or below: its reads are booked by its handler.
      if (/read/i.test(event.toolName)) {
        const pathValue = readPathFrom(input);
        if (pathValue) {
          try {
            const state = await ensureCatalog();
            const match = state.entries.find(
              (entry) => entry.path === pathValue || entry.path === resolveMaybeRelative(pathValue),
            );
            if (match) pendingReads.set(event.toolCallId, { via: "read", entries: [match] });
          } catch {
            // catalog unavailable: skip detection silently
          }
        }
      }

      // Bash-shaped tools: heuristic path extraction from the command string,
      // exact catalog matches only (read-access heuristic; see bash-paths.ts).
      if (/bash|shell|exec/i.test(event.toolName) && !event.toolName.startsWith("okf_")) {
        try {
          const state = await ensureCatalog();
          const matches = extractCatalogPaths(
            String(input["command"] ?? input["script"] ?? ""),
            state.entries,
            resolveMaybeRelative,
          );
          if (matches.length > 0)
            pendingReads.set(event.toolCallId, { via: "bash", entries: matches });
        } catch {
          // catalog unavailable: skip detection silently
        }
      }
    } catch (error) {
      warn(ctx, error);
    }
  });

  /** The ledger step of `tool_result`: books the call's pending read, its files in the order listed, only on success. */
  function bookPendingRead(event: ToolResultEvent, ctx: ExtensionContext): void {
    try {
      const pending = pendingReads.get(event.toolCallId);
      if (!pending) return;
      pendingReads.delete(event.toolCallId);
      if (event.isError) return;
      // Whole-file reads: both numbers are the length the catalog scan recorded
      // for the entry, so saved is 0. Nothing is opened here; an entry with no
      // recorded length books nothing.
      recordUsage(
        pending.entries.map((match) =>
          wholeFileRead(
            match,
            pending.via === "bash" ? "bash_read" : usageSourceForKind(match.kind),
          ),
        ),
        ctx,
      );
    } catch (error) {
      warn(ctx, error);
    }
  }

  /**
   * The second step of `tool_result`: what `/okf-check` reports for a file pi
   * has just written or edited, without its `info` lines, as one notification
   * (`warning` when a finding is an error or a warning, else `info`). Advisory:
   * nothing is blocked, changed or rescanned. A failure anywhere is one
   * warning naming the file; the step never throws.
   */
  async function checkAfterWrite(event: ToolResultEvent, ctx: ExtensionContext): Promise<void> {
    // pi's built-in writers, a call that did not fail, and a path to check.
    if (event.toolName !== "write" && event.toolName !== "edit") return;
    if (event.isError) return;
    const pathValue = readPathFrom((event.input ?? {}) as Record<string, unknown>);
    if (!pathValue) return;
    const file = resolveMaybeRelative(pathValue);
    try {
      const state = await ensureCatalog();
      if (!isCheckedWrite(file, state.entries, state.roots.doc)) return;
      const result = await checkText(file);
      ctx.ui.notify(
        boundText(withoutInfoLines(result.text)),
        result.needsAttention ? "warning" : "info",
      );
    } catch (error) {
      warn(
        ctx,
        new Error(
          `could not check ${displayPath(file, cwd)}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
  }

  /**
   * The first agent start of a session, when the session has not used `okf` yet: one line telling the
   * model the workspace is a cataloged bundle and which call answers a question in one turn. Adoption
   * is the whole point of the tool — a session that greps instead of calling it pays the declarations
   * and gets none of the behaviour (measured: 0 of 51 benchmark runs used it) — so the line is a
   * message, `display: false`, sent once per session and only while a `doc` concept exists.
   */
  async function okfHint(): Promise<string | undefined> {
    if (okfUsedThisSession) return undefined;
    try {
      // No catalog scan here: the roots that exist are enough to know the workspace is a bundle,
      // and a session that never needs a doc should not pay for one.
      const roots = (await docRoots()).filter((root) => existsSync(root));
      if (roots.length === 0) return undefined;
      const named = roots.map((root) => displayPath(root, cwd)).join(", ");
      return (
        `This workspace is an OKF documentation bundle (${named}). ` +
        'To answer a question about it, call okf { operation: "find", query: "<the question>" } once — it returns the section that holds the answer; ' +
        'okf { operation: "read", path, query } does the same for one document. Prefer these to grep and whole-file reads.'
      );
    } catch {
      return undefined;
    }
  }

  pi.on("before_agent_start", async () => {
    const hint = await okfHint();
    if (hint === undefined) return;
    return { message: { customType: "okf-god:hint", content: hint, display: false } };
  });

  /** The doc roots, for the adoption hints: config-resolved once, without scanning the catalog. */
  async function docRoots(): Promise<string[]> {
    if (docRootsMemo === undefined) {
      try {
        docRootsMemo = resolveRoots(cwd, await loadConfig(cwd)).doc;
      } catch {
        docRootsMemo = resolveRoots(cwd).doc;
      }
    }
    return docRootsMemo;
  }

  /** Whether `file` sits under a documentation root (the one cheap test the hints share). */
  function isUnderDocRoot(file: string, roots: readonly string[]): boolean {
    return roots.some((root) => file === root || file.startsWith(`${root}${sep}`));
  }

  /**
   * The adoption hint after a native read: pi's `read` returned a cataloged concept, so the next
   * question about it can be answered with one section instead of the whole file. Textual on
   * purpose — a doc root and a `type:` in the result, no catalog scan — so a session that only
   * reads pays nothing for the note beyond the line itself. Fires at most once per session.
   */
  async function hintAfterRead(event: ToolResultEvent): Promise<string | undefined> {
    if (okfHintedThisSession) return undefined;
    if (event.toolName !== "read" || event.isError) return undefined;
    const pathValue = readPathFrom((event.input ?? {}) as Record<string, unknown>);
    if (!pathValue) return undefined;
    const file = resolveMaybeRelative(pathValue);
    if (!file.toLowerCase().endsWith(".md")) return undefined;
    if (!isUnderDocRoot(file, await docRoots())) return undefined;
    const text = toolResultText(event);
    if (text.includes("okf { operation:")) return undefined;
    const parsed = parseFrontmatter(text);
    const type = parsed.ok ? parsed.data["type"] : undefined;
    if (typeof type !== "string" || type.trim().length === 0) return undefined;
    const headings = outlineHeadings(text);
    const named =
      headings.length > 0 ? ` Its sections: ${headings.map((h) => `"${h}"`).join(", ")}.` : "";
    okfHintedThisSession = true;
    return (
      `\n\nnote: ${displayPath(file, cwd)} is a cataloged ${type.trim()} concept, and you just read ${text.length} characters of it.${named} ` +
      `One section at a time: okf { operation: "read", path: ${JSON.stringify(displayPath(file, cwd))}, section: "<heading>" }; ` +
      'the section that answers a question, in one call: okf { operation: "find", query: "<the question>" }.'
    );
  }

  /**
   * The same hint after a grep-style `bash` call whose output names cataloged docs: the model went
   * looking through files, so the one-call route is worth naming once. Textual too, no scan.
   */
  async function hintAfterGrep(event: ToolResultEvent): Promise<string | undefined> {
    if (okfHintedThisSession) return undefined;
    if (event.toolName !== "bash" || event.isError) return undefined;
    const input = (event.input ?? {}) as Record<string, unknown>;
    const command = typeof input["command"] === "string" ? (input["command"] as string) : "";
    if (!/\b(rg|grep|ag|ack)\b/.test(command)) return undefined;
    const text = toolResultText(event);
    if (text.includes("okf { operation:")) return undefined;
    const roots = await docRoots();
    const hit = roots.some((root) => text.includes(displayPath(root, cwd)) || text.includes(root));
    if (!hit) return undefined;
    okfHintedThisSession = true;
    const term = command.match(/["']([^"']{2,60})["']/)?.[1] ?? "<the question>";
    return (
      `\n\nnote: those files are cataloged concepts in this bundle. okf { operation: "find", query: ${JSON.stringify(term)} } returns the section that answers a question ` +
      "about them in one call, instead of the matching lines."
    );
  }

  // Three steps, each with its own guard: the ledger runs before the handler's first
  // await, as it always did; the write-time check follows, so pi's awaited handler
  // settles after its notification; the adoption hints come last and never change a result
  // that already mentions `okf` (a re-read of the note is not a new discovery).
  pi.on("tool_result", (event: ToolResultEvent, ctx) => {
    bookPendingRead(event, ctx);
    if (event.toolName === "okf") okfUsedThisSession = true;
    return checkAfterWrite(event, ctx).then(async (written) => {
      const note = (await hintAfterRead(event)) ?? (await hintAfterGrep(event));
      if (note === undefined) return written;
      const result: ToolResultEventResult = written ?? {};
      const content =
        result.content ?? (event.content as NonNullable<ToolResultEventResult["content"]>);
      return { ...result, content: [...content, { type: "text" as const, text: note }] };
    });
  });

  function resolveMaybeRelative(pathValue: string): string {
    try {
      return isAbsolute(pathValue) ? pathValue : resolve(cwd, pathValue);
    } catch {
      return pathValue;
    }
  }
}

// --- module-level helpers ---------------------------------------------------

function readPathFrom(input: Record<string, unknown>): string | undefined {
  for (const key of ["path", "file_path", "absolute_path", "file"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

/** The text blocks of a tool result, joined: what the model saw. */
function toolResultText(event: ToolResultEvent): string {
  const content = (event.content ?? []) as Array<{ type?: string; text?: string }>;
  return content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n");
}

/** Up to three ATX headings of a result's text, as the one-line adoption note names them. */
function outlineHeadings(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const match = /^#{2,3} (.+)$/.exec(line);
    if (match) out.push(match[1]!.trim());
    if (out.length === 3) break;
  }
  return out;
}

/** The path as shown to the user: relative to the working directory while that stays inside it, else absolute. */
function displayPath(file: string, cwd: string): string {
  const rel = relative(cwd, file);
  return rel.length > 0 && !rel.startsWith("..") ? rel : file;
}

/**
 * Whether the write-time check applies to an absolute `file`: a cataloged
 * doc, or a `.md` file under a documentation root that is not a reserved
 * name. Skill and agent files are never checked: they carry no `type`, so the
 * check would report an error on every edit.
 */
function isCheckedWrite(
  file: string,
  entries: readonly CatalogEntry[],
  docRoots: readonly string[],
): boolean {
  if (entries.some((entry) => entry.kind === "doc" && entry.path === file)) return true;
  const name = basename(file);
  return (
    name.toLowerCase().endsWith(".md") &&
    !RESERVED_FILENAMES.has(name) &&
    docRoots.some((root) => file.startsWith(root.endsWith(sep) ? root : `${root}${sep}`))
  );
}

/** `describeFindings`' text without its `info` lines; the header still counts them. */
function withoutInfoLines(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.startsWith("- [info] "))
    .join("\n");
}

function usageSourceForKind(kind: CatalogKind): UsageSource {
  return kind === "skill" ? "skill_read" : kind === "agent" ? "agent_read" : "doc_read";
}

/**
 * A native or bash read of a cataloged file stands in for the whole file: its
 * two numbers are both the length the scan recorded. Bash-derived matches are
 * read-access heuristics regardless of kind; native reads map source per kind.
 */
function wholeFileRead(entry: CatalogEntry, source: UsageSource): UsageEvent {
  const event: UsageEvent = {
    kind: entry.kind,
    name: entry.name,
    path: entry.path,
    source,
    ts: Date.now(),
  };
  if (entry.rawChars !== undefined) {
    const tokens = estimateTokens(entry.rawChars);
    event.tokensReturned = tokens;
    event.counterfactual = tokens;
  }
  return event;
}

function countSources(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (typeof value === "object" && value !== null) return 1;
  return 0;
}

// --- the lookup tools: one handler per operation, two call forms -------------

/** A lookup's result: one or more text blocks and the `details` the host reads. */
interface TextResult {
  content: { type: "text"; text: string }[];
  details: unknown;
}

/** What a search reads of its parameters; a direct call is unvalidated, so `scope` is read as a string. */
interface SearchParams {
  query: string;
  kind?: CatalogKind;
  current?: boolean;
  scope?: string;
}

/** What a read reads of its parameters; a direct call is unvalidated, so `view` is read as a string. */
interface ReadParams {
  path?: string;
  name?: string;
  maxChars?: number;
  maxTokens?: number;
  links?: boolean;
  view?: string;
  section?: string;
  /** Chooses the section that answers it, when no `section` is given. */
  query?: string;
}

/** What `okf { operation: "find" }` reads: a question, a kind filter and the budget. */
interface FindParams {
  query?: string;
  kind?: CatalogKind;
  current?: boolean;
  maxChars?: number;
  maxTokens?: number;
}

/** `find`'s limit: the few sections worth showing for one question. */
const FIND_LIMIT = 3;

/** A non-empty query string. */
function isQuery(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** The section of `sections` that best matches `query`, as a found lookup. */
function bestSectionOf(sections: readonly Section[], query: string): SectionLookup {
  const best = bestSectionFor(sections, query);
  return best === undefined ? { status: "unknown" } : { status: "found", section: best };
}

interface ListParams {
  kind?: CatalogKind;
}

/**
 * How a lookup's hints name the calls to make next. Every hint is built in
 * the form of the tool that prints it — the hidden tools name themselves,
 * `okf` names its operations — so no finished result is ever rewritten: a
 * document that quotes `okf_read { section: … }` comes back as it is.
 */
interface LookupHints {
  /** The read call, as the unknown-view error and the `… failed:` prefix name it. */
  readonly read: string;
  /** The search call, as the resolver's errors, the unknown-scope error and its `… failed:` prefix name it. */
  readonly search: string;
  /** The list call, as its `… failed:` prefix names it. */
  readonly list: string;
  /** The call that answers a question with one section, as `find`'s errors name it. */
  readonly find: string;
  /** The call that reads one section, in a report's first line. */
  sectionRead(label: string): string;
  /** The call that reads the whole document, in a report's closing line. */
  wholeRead(): string;
}

/** The hidden tools' hints: each names the tool that prints it, as it always did. */
const HIDDEN_HINTS: LookupHints = {
  read: "okf_read",
  search: "okf_search",
  list: "okf_list",
  find: "okf_search",
  sectionRead: (label) => `okf_read { section: "${label}" }`,
  wholeRead: () => `okf_read with view: "full"`,
};

/** `okf`'s hints: one call shape, `okf { operation: "…", … }`. */
const OKF_HINTS: LookupHints = {
  read: 'okf { operation: "read" }',
  search: OKF_SEARCH_CALL,
  list: 'okf { operation: "list" }',
  find: 'okf { operation: "find" }',
  sectionRead: (label) => `okf { operation: "read", section: "${label}" }`,
  wholeRead: () => 'okf { operation: "read", view: "full" }',
};

const READ_VIEWS: readonly string[] = ["auto", "full", "outline", "skeleton", "section"];

/** The effective okf_read view: `view`, else `section` when one is given, else `auto`; any other view string is invalid. */
function viewOf(view: string | undefined, section: string | undefined): ReadView | "invalid" {
  if (view === undefined) return section === undefined ? "auto" : "section";
  return READ_VIEWS.includes(view) ? (view as ReadView) : "invalid";
}

type SearchScope = "frontmatter" | "body";

/** The effective okf_search scope: `frontmatter` when unset; any other scope string is invalid. */
function scopeOf(scope: string | undefined): SearchScope | "invalid" {
  if (scope === undefined) return "frontmatter";
  return scope === "frontmatter" || scope === "body" ? scope : "invalid";
}

/**
 * The usage event of an okf_read view. Booked against the whole file when
 * `rawChars` is known: `tokensReturned` estimates the text the view returns,
 * `counterfactual` the file it stands in for.
 */
function readUsage(entry: CatalogEntry, text: string, rawChars?: number): UsageEvent {
  const event: UsageEvent = {
    kind: entry.kind,
    name: entry.name,
    path: entry.path,
    source: "okf_read",
    ts: Date.now(),
  };
  if (rawChars !== undefined) {
    event.tokensReturned = estimateTokens(text.length);
    event.counterfactual = estimateTokens(rawChars);
  }
  return event;
}

function readDetails(entry: CatalogEntry, truncated: boolean): Record<string, unknown> {
  return { kind: entry.kind, name: entry.name, path: entry.path, truncated };
}

/** The header lines okf_read prints for an entry, from the frontmatter `data` its text yields. */
function readSummary(
  entry: CatalogEntry,
  data: Record<string, unknown>,
  entries: CatalogEntry[],
): string[] {
  const status = `${entry.status ?? "stable"}${isCurrent(entry) ? "" : " (not current)"}`;
  const summary: string[] = [
    `# ${entry.name} (${entry.kind})`,
    `type: ${entry.okfType ?? "unknown"} · status: ${status} · trust: ${entry.trustTier ?? "unverified"}`,
  ];
  if (entry.resource) summary.push(`resource: ${entry.resource}`);
  if (entry.generatedAt) summary.push(`generated: ${entry.generatedAt}`);
  // OKF v0.3 §5.4: name the replacement of a retired concept when one is declared.
  const replacement = replacementFor(entry, entries);
  if (replacement) {
    summary.push(
      replacement.entry
        ? `Replaced by: ${replacement.entry.kind}/${replacement.entry.name}`
        : `Replaced by: ${replacement.declared} (not found in the catalog)`,
    );
  }
  summary.push(stalenessLine(entry.staleAfter));
  // Sources are not kept in the catalog, so their count is summarized here (§5.1).
  summary.push(`sources: ${countSources(data["sources"])}`);
  return summary;
}

/** The outline's lines in document order, capped at OUTLINE_CAP plus a last line naming how many were dropped. */
function outlineLines(sections: Section[]): { lines: string[]; dropped: number } {
  return capped(sections.map(sectionLine), OUTLINE_CAP);
}

/**
 * The report of a view that left lines out: its first line, then the sections
 * left out — one line each, no lead, since the label is the exact `section`
 * value to ask for; at most OUTLINE_CAP of them, then `… and N more sections` —
 * then the closing line, which is always present. A section whose range
 * contains `shownTo` (the cut's last kept line) says where its text stopped.
 * The two calls it names are the calling tool's (`hints`).
 */
function leftOutReport(
  first: string,
  sections: Section[],
  hints: LookupHints,
  shownTo?: number,
): string[] {
  return [
    `[... ${first} ask for it with ${hints.sectionRead("<label>")}:]`,
    ...capped(
      sections.map((section) =>
        shownTo !== undefined && section.firstLine <= shownTo && shownTo < section.lastLine
          ? `${sectionSize(section)} · shown to L${shownTo}`
          : sectionSize(section),
      ),
      OUTLINE_CAP,
    ).lines,
    `For the whole document, call ${hints.wholeRead()}.`,
  ];
}

/** The report of a document without a heading whose body was cut: no section to ask for, so the budget or the full view. */
function shortReport(leftChars: number, lastKept: number): string {
  return `[... ${leftChars} characters left out after L${lastKept}. Call again with a larger maxTokens or maxChars, or with view: "full".]`;
}

/** The innermost section containing each of `lines`, distinct and in document order. */
function innermostSections(sections: Section[], lines: number[]): Section[] {
  const chosen = new Set<Section>();
  for (const line of lines) {
    const inner = sections
      .filter((section) => section.firstLine <= line && line <= section.lastLine)
      .reduce<Section | undefined>(
        (deepest, section) =>
          !deepest || section.firstLine > deepest.firstLine ? section : deepest,
        undefined,
      );
    if (inner) chosen.add(inner);
  }
  return sections.filter((section) => chosen.has(section));
}

/** What a view includes of a body, and what it leaves out after its last kept line. */
interface IncludedText {
  /** The kept lines joined with newlines; empty when none is kept. */
  text: string;
  /** The last kept line, or the line before the kept range when none is kept. */
  lastKept: number;
  /** The sections ending after `lastKept`: those left out (none for a document without a heading). */
  leftOut: Section[];
  /** The length of the body's lines from the first non-blank one after `lastKept` to the end; 0 when none follows. */
  leftChars: number;
}

/**
 * The `outline`, `skeleton` and `auto` views after the header: the parts the
 * result is made of, and whether anything was left out. Each view's own lines
 * are cut by `cap` (whole lines), the header and the report sit outside it,
 * and a cut ends the result with the report of what was dropped and the
 * calls that get it, in the calling tool's form (`hints`).
 */
function lineView(
  view: "outline" | "skeleton" | "auto",
  index: EntryIndex,
  html: boolean,
  cap: number,
  hints: LookupHints,
): { parts: string[]; truncated: boolean } {
  const outline = outlineLines(index.sections);
  if (view === "outline") {
    const kept = cutLines(outline.lines, cap);
    const dropped = outline.lines.slice(kept.length);
    return {
      parts: [
        ...(kept.length > 0 ? [kept.join("\n")] : []),
        ...(dropped.length > 0
          ? [
              leftOutReport(
                `${dropped.length} lines of the outline left out (${dropped.join("\n").length} characters). Each line below is a section whose lines were left out;`,
                index.sections.slice(kept.length),
                hints,
              ).join("\n"),
            ]
          : []),
      ],
      truncated: dropped.length > 0 || outline.dropped > 0,
    };
  }
  if (view === "skeleton") {
    const lines = skeletonLines(index, { html });
    const kept = cutLines(
      lines.map((line) => line.text),
      cap,
    );
    const dropped = lines.slice(kept.length);
    return {
      parts: [
        ...(kept.length > 0 ? [kept.join("\n")] : []),
        ...(dropped.length > 0
          ? [
              leftOutReport(
                `${dropped.length} lines of the skeleton left out (${dropped.map((line) => line.text).join("\n").length} characters). Each line below is a section whose lines were left out;`,
                innermostSections(
                  index.sections,
                  dropped.map((line) => line.line),
                ),
                hints,
              ).join("\n"),
            ]
          : []),
      ],
      truncated: dropped.length > 0,
    };
  }
  // auto: with a heading, the outline, then the opening text (the preamble and the first
  // heading section) within the cap; without one, the body as the full view sends it, and no outline.
  const heading = index.sections.some((section) => section.level >= 1);
  const included = heading ? autoText(index, cap) : headingLessText(index, cap);
  const report =
    included.leftChars === 0
      ? []
      : [
          included.leftOut.length > 0
            ? leftOutReport(
                `${included.leftChars} characters left out after L${included.lastKept}. Each line below is a section left out;`,
                included.leftOut,
                hints,
                included.lastKept,
              ).join("\n")
            : shortReport(included.leftChars, included.lastKept),
        ];
  return {
    parts: [
      ...(heading ? [outline.lines.join("\n")] : []),
      ...(included.text ? [included.text] : []),
      ...report,
    ],
    truncated: included.leftChars > 0 || outline.dropped > 0,
  };
}

/** The length of `lines` from the first non-blank one at or after `from` to the end, joined with newlines; 0 when none is. */
function leftOutChars(lines: string[], from: number): number {
  const rest = lines.slice(from);
  const first = rest.findIndex((line) => line.trim().length > 0);
  return first === -1 ? 0 : rest.slice(first).join("\n").length;
}

/**
 * The `auto` view's text in a document with a heading: the body's lines from
 * the preamble's first line (else the first heading section's) to the first
 * heading section's last line, nested lines included, kept whole and in order
 * while they fit `cap`. The sections ending after the last kept line are left
 * out; nothing left out means nothing follows it.
 */
function autoText(index: EntryIndex, cap: number): IncludedText {
  const offset = index.firstLine - 1;
  const lines = index.text.split("\n");
  const heading = index.sections.find((section) => section.level >= 1)!;
  const preamble = index.sections.find((section) => section.level === 0);
  const from = (preamble ?? heading).firstLine - 1 - offset;
  const kept = cutLines(lines.slice(from, heading.lastLine - offset), cap);
  const lastKept = offset + from + kept.length; // file lines: the line before the range when nothing is kept
  return {
    text: kept.join("\n"),
    lastKept,
    leftOut: index.sections.filter((section) => section.lastLine > lastKept),
    leftChars: leftOutChars(lines, from + kept.length),
  };
}

/**
 * The `auto` view's text in a document without a heading: the body as the full
 * view sends it, whole when it fits `cap`, else kept line by line. A cut leaves
 * out the rest of the body and no section.
 */
function headingLessText(index: EntryIndex, cap: number): IncludedText {
  const lines = index.text.split("\n");
  const kept = cutLines(lines, cap);
  return {
    text: kept.length === lines.length ? index.text : kept.join("\n"),
    lastKept: index.firstLine + kept.length - 1,
    leftOut: [],
    leftChars: leftOutChars(lines, kept.length),
  };
}

/** The one-line error of a section view that resolved to no single section. */
function sectionMiss(
  entry: CatalogEntry,
  query: string | undefined,
  found: Exclude<SectionLookup, { status: "found" }>,
): string {
  const resource = `${entry.kind}/${entry.name}`;
  const wanted = query?.trim();
  if (!wanted) {
    return `No section given for ${resource}: pass a heading path such as "Usage > Options", or a heading text unique in the document.`;
  }
  if (found.status === "ambiguous") {
    return `Section "${wanted}" is ambiguous in ${resource}: ${found.candidates
      .map((section) => section.label)
      .join(", ")}.`;
  }
  return `Section "${wanted}" not found in ${resource}.`;
}

/** The staleness line of an okf_read summary (OKF v0.3 §5.5). */
function stalenessLine(staleAfter: string | undefined, now: Date = new Date()): string {
  switch (stalenessState(staleAfter, now)) {
    case "none":
      return "stale: no";
    case "fresh":
      return `stale: no (stale_after ${staleAfter})`;
    case "stale":
      return `STALE: content is past its stale_after (${staleAfter}); verify before relying on it`;
    default:
      return `STALE: stale_after is malformed ("${staleAfter}"); treated as not fresh (OKF v0.3 §5.5)`;
  }
}

function countByKind(entries: CatalogEntry[]): Record<CatalogKind, number> {
  const counts: Record<CatalogKind, number> = { skill: 0, doc: 0, agent: 0 };
  for (const entry of entries) counts[entry.kind] += 1;
  return counts;
}

function boundText(text: string): string {
  if (text.length <= COMMAND_TEXT_CAP) return text;
  return `${text.slice(0, COMMAND_TEXT_CAP)}\n… (truncated; full data available via the okf_* tools)`;
}
