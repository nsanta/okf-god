/**
 * The okf tools: schemas, prompts and one-line dispatch to the session's view
 * handlers. Registration only; no catalog, graph or usage state lives here.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { Type } from "typebox";
import { checkDocument, describeFindings } from "./check.ts";
import type { Finding } from "./check.ts";
import type { LinkEdge } from "./graph.ts";
import { describeDiagnostics, describeOntology, diagnose } from "./ontology.ts";
import { mapBundle } from "./map.ts";
import {
  proposeScaffold,
  renderScaffold,
  settleLinks,
  siblingEdgesOf,
  suggestLinks,
  suggestedLinkDetails,
  suggestionBlock,
  suggestionCount,
} from "./scaffold.ts";
import type { NamedLink, ScaffoldRequest, SuggestedLinkDetails } from "./scaffold.ts";
import { impact, MAX_DEPTH, neighborhood, shortestPaths, treeAround } from "./traverse.ts";
import type { TraverseOptions } from "./traverse.ts";
import { normalizePredicate } from "./vocabulary.ts";
import { HIDDEN_HINTS, OKF_HINTS, displayPath } from "./view.ts";
import type { FindParams } from "./view.ts";
import type { OkfSession } from "./session.ts";

export function registerTools(pi: ExtensionAPI, session: OkfSession): void {
  const kindSchema = Type.Union([
    Type.Literal("skill"),
    Type.Literal("doc"),
    Type.Literal("agent"),
  ]);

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
        return session.textResult(error, { error });
      }
      if (operation === "find") return session.findView(params as FindParams, ctx, OKF_HINTS);
      if (operation === "search") {
        if (params.query === undefined) {
          const error = 'okf { operation: "search" } needs a query.';
          return session.textResult(error, { error });
        }
        return session.searchView({ ...params, query: params.query }, ctx, OKF_HINTS);
      }
      if (operation === "read") return session.readView(params, ctx, OKF_HINTS);
      if (operation === "list") return session.listView(params, ctx, OKF_HINTS);
      const error = `Unknown operation "${String(operation)}" for okf: use "find", "search", "read" or "list".`;
      return session.textResult(error, { error });
    },
  });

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
      return session.searchView(params, ctx, HIDDEN_HINTS);
    },
  });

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
      return session.readView(params, ctx, HIDDEN_HINTS);
    },
  });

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
        const resolved = await session.resolveEntry(params, OKF_HINTS);
        if (typeof resolved === "string") {
          return session.textResult(resolved, { error: resolved });
        }
        const entry = resolved;
        const graph = await session.ensureGraph();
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
            lines.push(session.describeEdge(edge));
          }
        }
        if (direction !== "out") {
          for (const edge of graph.backlinks(entry.path).filter(keep).slice(0, cap)) {
            listed.push(edge);
            const source = graph.entryAt(edge.sourcePath);
            lines.push(
              source
                ? `← ${source.kind}/${source.name} · ${source.status ?? "stable"}${edge.kind ? ` · ${session.viaLabel(edge)}` : ""}`
                : `← (unknown source) ${edge.sourcePath}`,
            );
          }
        }
        const total = listed.length;
        if (total === 0) lines.push("(no links in this direction)");
        return session.textResult(lines.join("\n"), {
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
        session.warn(ctx, error);
        return session.textResult(
          `okf_links failed: ${error instanceof Error ? error.message : String(error)}`,
          { error: String(error) },
        );
      }
    },
  });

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
      return session.listView(params, ctx, HIDDEN_HINTS);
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
        const state = await session.ensureCatalog();
        // Degrees are half the ranking: a failed graph build leaves every entry at 0, with a warning.
        const graph = await session.ensureGraph().catch((error) => {
          session.warn(ctx, error);
          return undefined;
        });
        const { text, details } = await mapBundle({
          entries: state.entries,
          events: session.usage.events(),
          degreeOf: (path) => graph?.neighbors(path).length ?? 0,
          maxTokens: params.maxTokens,
          sectionsOf: async (entry) => (await session.sectionIndexes.get(entry)).sections,
        });
        // No usage event and no ledger entry: the map must not lift its own ranking.
        return session.textResult(text, details);
      } catch (error) {
        session.warn(ctx, error);
        return session.textResult(
          `okf_map failed: ${error instanceof Error ? error.message : String(error)}`,
          { error: String(error) },
        );
      }
    },
  });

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
        const ontology = await session.ensureOntology();
        const text = describeOntology(ontology, { type: params.type });
        if (params.type) {
          return session.textResult(text, { type: params.type });
        }
        let diagnostics = undefined;
        let fullText = text;
        if (params.diagnostics) {
          diagnostics = diagnose({ vocabulary: ontology.vocabulary, ontology });
          const section = describeDiagnostics(diagnostics);
          fullText = section ? `${text}\n${section}` : `${text}\nDiagnostics: none.`;
        }
        return session.textResult(fullText, {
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
        session.warn(ctx, error);
        return session.textResult(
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
        const graph = await session.ensureGraph();
        const vocabulary = await session.ensureVocabulary();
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
            return session.textResult(
              "`to` needs `from`: pass both concepts to find the chains between them.",
              {
                error: "to requires from.",
              },
            );
          }
          const from = await session.resolveQuery(params.from);
          if (typeof from === "string") return session.textResult(from, { error: from });
          const to = await session.resolveQuery(params.to);
          if (typeof to === "string") return session.textResult(to, { error: to });
          const paths = shortestPaths(graph, from, to, traverse);
          if (paths.length === 0) {
            return session.textResult(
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
              if (i < path.edges.length) parts.push(`→(${session.viaLabel(path.edges[i]!)})`);
            });
            lines.push(`${index + 1}. ${parts.join(" ")}`);
          });
          return session.textResult(lines.join("\n"), {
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
          const from = await session.resolveQuery(params.impact);
          if (typeof from === "string") return session.textResult(from, { error: from });
          const reached = impact(graph, from, traverse);
          const lines = [
            `Impact of ${from.kind}/${from.name} (what points at it, nearest first):`,
            ...reached.map((reach) => session.reachLine(reach)),
          ];
          if (reached.length === 0) lines.push("(nothing points at it)");
          return session.textResult(lines.join("\n"), {
            results: reached.map(session.reachDetails),
          });
        }

        if (!params.from) {
          return session.textResult(
            "Provide one of: `from` (a concept to start from, optionally with `to` for the chains between two), or `impact` (a concept).",
            { error: "Provide from (with optional to) or impact." },
          );
        }
        const from = await session.resolveQuery(params.from);
        if (typeof from === "string") return session.textResult(from, { error: from });

        if (params.via?.trim() === "tree") {
          const tree = treeAround(graph, from);
          const lines = [
            `Around ${from.kind}/${from.name}:`,
            `section: ${tree.section || "(root)"} · parent: ${tree.parentSection === undefined ? "none (bundle root)" : tree.parentSection || "(root)"} · subsections: ${tree.subsections.length > 0 ? tree.subsections.join(", ") : "none"}`,
            `siblings (${tree.siblings.length}): ${tree.siblings.length > 0 ? tree.siblings.map((sibling) => `${sibling.kind}/${sibling.name}`).join(", ") : "none"}`,
          ];
          return session.textResult(lines.join("\n"), {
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
          return session.textResult(
            `No concepts reachable from ${from.kind}/${from.name} ${viaLabelText}.${hint}`,
            {
              results: [],
            },
          );
        }
        return session.textResult([header, ...reached.map(session.reachLine)].join("\n"), {
          results: reached.map(session.reachDetails),
        });
      } catch (error) {
        session.warn(ctx, error);
        return session.textResult(
          `okf_query failed: ${error instanceof Error ? error.message : String(error)}`,
          { error: String(error) },
        );
      }
    },
  });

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
        const [state, vocabulary] = await Promise.all([
          session.ensureCatalog(),
          session.ensureVocabulary(),
        ]);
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
          return session.textResult(`${proposal.error}${suggestions}`, {
            error: proposal.error,
            suggestions: proposal.suggestions ?? [],
            written: false,
          });
        }

        // Each entry's target resolves as before; an entry that resolves to nothing is listed and its predicate never read.
        const named: NamedLink[] = [];
        const unresolvedLinks: string[] = [];
        for (const item of (params.links ?? []) as unknown[]) {
          const { target, predicate } = session.linkEntry(item);
          if (typeof target === "string" && target.trim()) {
            const entry = await session.resolveLinkTarget(target.trim());
            if (entry) {
              const href = relative(dirname(proposal.path), entry.path).split(sep).join("/");
              named.push({ entry, href, target, predicate });
              continue;
            }
          }
          unresolvedLinks.push(session.spellTarget(target));
        }
        const settled = settleLinks(named, proposal, vocabulary);
        if (!settled.ok)
          return session.textResult(settled.error, { error: settled.error, written: false });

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
            return session.textResult(error, { ...details, error });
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
          const graph = await session.ensureGraph().catch((error) => {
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
          return session.textResult([...head, ...blockLines, skeleton].join("\n"), resultDetails);
        await mkdir(dirname(proposal.path), { recursive: true });
        try {
          // wx (O_EXCL): the file is created only when absent, closing the stat-then-write gap.
          await writeFile(proposal.path, skeleton, { encoding: "utf8", flag: "wx" });
        } catch (writeError) {
          if ((writeError as NodeJS.ErrnoException).code === "EEXIST") {
            const error = `Refusing to write ${proposal.path}: it already exists. okf-god never overwrites a concept.`;
            return session.textResult(error, { ...resultDetails, error });
          }
          throw writeError;
        }
        session.invalidateCaches();
        const wrote = `Wrote ${proposal.path} as a draft (unverified). Fill the body from sources, then run okf_check on it.`;
        return session.textResult([...head, ...blockLines, wrote].join("\n"), {
          ...resultDetails,
          written: true,
        });
      } catch (error) {
        session.warn(ctx, error);
        return session.textResult(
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
        const [state, vocabulary] = await Promise.all([
          session.ensureCatalog(),
          session.ensureVocabulary(),
        ]);
        const file = isAbsolute(params.path) ? params.path : resolve(session.cwd, params.path);
        const findings = await checkDocument(file, {
          entries: state.entries,
          roots: state.roots,
          bundles: state.bundles,
          vocabulary,
        });
        const text = describeFindings(displayPath(file, session.cwd), findings);
        return session.textResult(text, {
          findings,
          ok: !findings.some((finding: Finding) => finding.severity !== "info"),
        });
      } catch (error) {
        session.warn(ctx, error);
        return session.textResult(
          `okf_check failed: ${error instanceof Error ? error.message : String(error)}`,
          { error: String(error) },
        );
      }
    },
  });
}
