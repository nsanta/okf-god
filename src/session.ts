/**
 * The okf session state and handlers: lazy catalog/graph/ontology/vocabulary
 * promises, the section index memo, usage registry and the handler logic the
 * tools, commands and events call. `src/index.ts` wires the registrations onto
 * this session; nothing here touches pi's registration API except appending
 * usage entries.
 */
import { existsSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import { checkDocument, describeFindings } from "./check.ts";
import { readBundleMetaAll } from "./bundle.ts";
import type { BundleMeta } from "./bundle.ts";
import { CatalogCache, scanCatalog, CATALOG_KINDS } from "./catalog.ts";
import type { CatalogEntry, CatalogKind, CatalogRoots } from "./catalog.ts";
import { DOCTOR_SECTIONS } from "./doctor.ts";
import { buildLinkGraph } from "./graph.ts";
import type { LinkEdge, LinkGraph } from "./graph.ts";
import { discoverOntology } from "./ontology.ts";
import type { Ontology } from "./ontology.ts";
import { isHtmlPath } from "./htmlmeta.ts";
import { describeEntry, sectionRange } from "./map.ts";
import { cutSection, readResource, resolveCap, SectionIndexCache } from "./reader.ts";
import { findSection, sliceSection, truncate } from "./sections.ts";
import type { Section } from "./sections.ts";
import { isCurrent } from "./policy.ts";
import { configExclude, loadConfig, resolveRoots } from "./roots.ts";
import type { OkfConfig } from "./roots.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { resolveCatalogEntry } from "./resolve.ts";
import { searchEntries, tokenize } from "./search.ts";
import type { SectionMap } from "./search.ts";
import { loadVocabulary } from "./vocabulary.ts";
import type { Vocabulary } from "./vocabulary.ts";
import { isUsageEvent, UsageRegistry } from "./usage.ts";
import type { UsageEvent } from "./usage.ts";
import {
  FIND_LIMIT,
  bestSectionOf,
  boundText,
  displayPath,
  isCheckedWrite,
  isQuery,
  lineView,
  outlineHeadings,
  outlineLines,
  readDetails,
  readPathFrom,
  readSummary,
  readUsage,
  scopeOf,
  sectionMiss,
  toolResultText,
  usageSourceForKind,
  viewOf,
  wholeFileRead,
  withoutInfoLines,
} from "./view.ts";
import type {
  FindParams,
  ListParams,
  LookupHints,
  ReadParams,
  SearchParams,
  TextResult,
} from "./view.ts";

const USAGE_ENTRY_TYPE = "okf-god:usage";
const WIDGET_ID = "okf-god";
const LIST_DESCRIPTION_WIDTH = 80;
const LINK_NAME_CAP = 5;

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

export function createSession(pi: ExtensionAPI) {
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

  // --- knowledge graph and ontology tools ----------------------------------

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

  const doctorCompletions = (prefix: string) => {
    const filtered = DOCTOR_SECTIONS.filter((section) => section.startsWith(prefix));
    return filtered.length > 0
      ? filtered.map((section) => ({ value: section, label: section }))
      : null;
  };

  // --- session lifecycle ------------------------------------------------------

  function usageRestoreFromBranch(ctx: ExtensionContext): void {
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "custom") continue;
      const custom = entry as { type: "custom"; customType?: string; data?: unknown };
      if (custom.customType !== USAGE_ENTRY_TYPE) continue;
      if (isUsageEvent(custom.data)) usage.record(custom.data);
    }
  }

  // --- native activity detection ---------------------------------------------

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

  function resolveMaybeRelative(pathValue: string): string {
    try {
      return isAbsolute(pathValue) ? pathValue : resolve(cwd, pathValue);
    } catch {
      return pathValue;
    }
  }

  return {
    get cwd(): string {
      return cwd;
    },
    set cwd(value: string) {
      cwd = value;
    },
    get docRootsMemo(): string[] | undefined {
      return docRootsMemo;
    },
    set docRootsMemo(value: string[] | undefined) {
      docRootsMemo = value;
    },
    get okfUsedThisSession(): boolean {
      return okfUsedThisSession;
    },
    set okfUsedThisSession(value: boolean) {
      okfUsedThisSession = value;
    },
    get okfHintedThisSession(): boolean {
      return okfHintedThisSession;
    },
    set okfHintedThisSession(value: boolean) {
      okfHintedThisSession = value;
    },
    describeEdge,
    ensureCatalog,
    ensureGraph,
    ensureOntology,
    ensureVocabulary,
    findView,
    invalidateCaches,
    linkEntry,
    listView,
    reachDetails,
    reachLine,
    readView,
    resolveEntry,
    resolveLinkTarget,
    resolveQuery,
    searchView,
    sectionIndexes,
    spellTarget,
    textResult,
    usage,
    viaLabel,
    warn,
    checkText,
    doctorCompletions,
    kindCompletions,
    listText,
    bookPendingRead,
    checkAfterWrite,
    hintAfterGrep,
    hintAfterRead,
    okfHint,
    pendingReads,
    recordUsage,
    resolveMaybeRelative,
    updateUsageWidget,
    usageRestoreFromBranch,
  };
}

export type OkfSession = ReturnType<typeof createSession>;
