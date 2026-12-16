/**
 * OKF doctor: what the bundle asserts but does not declare, as to-dos.
 *
 * One read-only report over a built graph and its ontology, in ten sections:
 * the OKF type pairs that untyped links connect (the candidate predicates),
 * the documentation concepts without a `type`, the schema concepts without a
 * `description`, the vocabulary predicates no edge carries, the diagnostics
 * of `diagnose` split by code, the orphaned documentation, the broken links
 * (`missing` against `non-concept`) and the stale concepts. Everything is
 * already in the graph and the ontology; this module groups and renders it,
 * and never rebuilds the graph or reads a file.
 *
 * `missing-types` and `orphans` cover documentation concepts only: pi skills
 * and agents never carry `type` by design, so on the default roots a
 * whole-graph section would bury the one real finding under every home skill
 * and agent. Every other section is whole-graph.
 *
 * The doctor reports and never fixes: it writes no file and edits no
 * frontmatter. Pure, and it never throws on an empty graph, an empty
 * vocabulary or a hand-built entry.
 */
import type { CatalogEntry } from "./catalog.ts";
import type { GraphStats, LinkGraph } from "./graph.ts";
import { diagnose, UNKNOWN_TYPE, type Diagnostic, type Ontology } from "./ontology.ts";
import { stalenessState } from "./trust.ts";
import { CLASS_CONCEPT, EDGE_TYPE_CONCEPT, type PredicateDef } from "./vocabulary.ts";

/** The report's sections, in the order the whole view prints them. */
export const DOCTOR_SECTIONS = [
  "untyped-pairs",
  "missing-types",
  "undescribed",
  "unused-predicates",
  "undeclared-observed",
  "direction-violations",
  "declaration-problems",
  "orphans",
  "broken-links",
  "stale",
] as const;

export type DoctorSection = (typeof DOCTOR_SECTIONS)[number];

/** Item lines a section prints in the whole view; a section view is complete. */
export const DOCTOR_ITEM_CAP = 5;

/** Examples an untyped pair carries: its first edges, in edge order. */
const EXAMPLE_CAP = 3;

/** How every untyped-pair line ends: the two ways to type the pair. */
const UNTYPED_PAIR_HINT = "declare an Edge Type for this pair, or type the links";

/** Untyped links from one OKF type to another, with example edges. */
export interface UntypedPair {
  /** The source concept's OKF `type`, or `UNKNOWN_TYPE`. */
  from: string;
  /** The target concept's type; `UNKNOWN_TYPE` for a type-less or unresolved target. */
  to: string;
  count: number;
  /** Up to three edges as `kind/name → kind/name`, or the raw target and its state. */
  examples: string[];
}

/** A link whose target is not a catalog concept (OKF §6.1 keeps it). */
export interface BrokenLink {
  /** The source concept as `kind/name` (its path when the graph holds no entry there). */
  source: string;
  rawTarget: string;
  state: "missing" | "non-concept";
}

export interface StaleConcept {
  entry: CatalogEntry;
  state: "stale" | "malformed";
}

export interface DoctorOptions {
  /** The instant staleness is read at (default: now). */
  now?: Date | undefined;
}

/** Ten findings, one per section, over the graph's stats. */
export interface DoctorReport {
  stats: GraphStats;
  "untyped-pairs": UntypedPair[];
  "missing-types": CatalogEntry[];
  undescribed: CatalogEntry[];
  "unused-predicates": PredicateDef[];
  "undeclared-observed": Diagnostic[];
  "direction-violations": Diagnostic[];
  "declaration-problems": Diagnostic[];
  orphans: CatalogEntry[];
  "broken-links": BrokenLink[];
  stale: StaleConcept[];
}

/** The display form of a catalog entry every tool prints. */
function display(entry: CatalogEntry): string {
  return `${entry.kind}/${entry.name}`;
}

/** An entry's OKF `type`, trimmed; `(unknown)` without one. */
function typeOf(entry: CatalogEntry | undefined): string {
  return entry?.okfType?.trim() || UNKNOWN_TYPE;
}

/** True for a `type: Edge Type` or `type: Class` concept (matched as `loadVocabulary` reads it). */
function isSchemaConcept(entry: CatalogEntry): boolean {
  const type = entry.okfType?.trim().toLowerCase() ?? "";
  return type === EDGE_TYPE_CONCEPT || type === CLASS_CONCEPT;
}

/**
 * The doctor report of a built graph and its ontology. The entries are the
 * graph's nodes and there is no other input: `diagnose` is called once, the
 * untyped count, the edge types and the orphans are the ontology's own.
 * Never throws.
 */
export function doctorBundle(
  graph: LinkGraph,
  ontology: Ontology,
  opts: DoctorOptions = {},
): DoctorReport {
  const now = opts.now ?? new Date();
  const entries = graph.nodes();
  const displayAt = (path: string): string => {
    const entry = graph.entryAt(path);
    return entry ? display(entry) : path;
  };

  // Every edge without a predicate, grouped by the source's type → the target's.
  const pairs = new Map<string, UntypedPair>();
  const brokenLinks: BrokenLink[] = [];
  for (const edge of graph.edges()) {
    if (edge.broken) {
      brokenLinks.push({
        source: displayAt(edge.sourcePath),
        rawTarget: edge.rawTarget,
        state: edge.targetState === "non-concept" ? "non-concept" : "missing",
      });
    }
    if (edge.kind) continue;
    const from = typeOf(graph.entryAt(edge.sourcePath));
    const to = typeOf(edge.entry);
    const key = `${from}\u0000${to}`;
    const pair = pairs.get(key) ?? { from, to, count: 0, examples: [] };
    pair.count += 1;
    if (pair.examples.length < EXAMPLE_CAP) {
      const source = displayAt(edge.sourcePath);
      pair.examples.push(
        edge.entry
          ? `${source} → ${display(edge.entry)}`
          : `${source} → ${edge.rawTarget} (${edge.targetState})`,
      );
    }
    pairs.set(key, pair);
  }

  const diagnostics = diagnose({ vocabulary: ontology.vocabulary, ontology });
  const withCode = (...codes: Diagnostic["code"][]): Diagnostic[] =>
    diagnostics.filter((diagnostic) => codes.includes(diagnostic.code));

  const stale: StaleConcept[] = [];
  for (const entry of entries) {
    const state = stalenessState(entry.staleAfter, now);
    if (state === "stale" || state === "malformed") stale.push({ entry, state });
  }

  return {
    stats: ontology.stats,
    "untyped-pairs": [...pairs.values()].sort(
      (a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to),
    ),
    "missing-types": entries.filter((entry) => entry.kind === "doc" && !entry.okfType?.trim()),
    undescribed: entries.filter((entry) => isSchemaConcept(entry) && !entry.description?.trim()),
    "unused-predicates": [...ontology.vocabulary.predicates.values()].filter(
      (predicate) => (ontology.edgeTypes.get(predicate.name)?.count ?? 0) === 0,
    ),
    "undeclared-observed": withCode("unknown-predicate"),
    "direction-violations": withCode("direction-violation"),
    "declaration-problems": withCode("duplicate-declaration", "inverse-unknown"),
    orphans: ontology.orphans.filter((entry) => entry.kind === "doc"),
    "broken-links": brokenLinks,
    stale,
  };
}

/** A count with its noun, singular at 1 (`1 link`, `2 links`). */
function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** One section of the report: its count line and every item line, uncapped. */
function sectionView(
  report: DoctorReport,
  section: DoctorSection,
): { count: string; items: string[] } {
  const listed = (items: Diagnostic[]): string[] =>
    items.map((diagnostic) => `- [${diagnostic.code}] ${diagnostic.message}`);
  switch (section) {
    case "untyped-pairs": {
      const pairs = report["untyped-pairs"];
      const links = pairs.reduce((sum, pair) => sum + pair.count, 0);
      return {
        count: `Untyped pairs (${plural(pairs.length, "pair")}, ${plural(links, "link")})`,
        items: pairs.map(
          (pair) =>
            `- ${pair.from} → ${pair.to} (${pair.count}) · ${pair.examples.join("; ")} — ${UNTYPED_PAIR_HINT}`,
        ),
      };
    }
    case "missing-types":
      return {
        count: `Missing types (${report["missing-types"].length}, docs only)`,
        items: report["missing-types"].map((entry) => `- ${display(entry)}`),
      };
    case "undescribed":
      return {
        count: `Undescribed schema concepts (${report.undescribed.length})`,
        items: report.undescribed.map((entry) => `- ${display(entry)} (${entry.okfType})`),
      };
    case "unused-predicates":
      return {
        count: `Unused predicates (${report["unused-predicates"].length})`,
        items: report["unused-predicates"].map(
          (predicate) =>
            `- ${predicate.name}${predicate.source === "declared" ? " [declared]" : ""}`,
        ),
      };
    case "undeclared-observed":
      return {
        count: `Undeclared predicates in use (${report["undeclared-observed"].length})`,
        items: listed(report["undeclared-observed"]),
      };
    case "direction-violations":
      return {
        count: `Direction violations (${report["direction-violations"].length})`,
        items: listed(report["direction-violations"]),
      };
    case "declaration-problems":
      return {
        count: `Declaration problems (${report["declaration-problems"].length})`,
        items: listed(report["declaration-problems"]),
      };
    case "orphans":
      return {
        count: `Orphans (${report.orphans.length}, docs only)`,
        items: report.orphans.map((entry) => `- ${display(entry)}`),
      };
    case "broken-links": {
      const missing = report["broken-links"].filter((link) => link.state === "missing").length;
      return {
        count: `Broken links (${report["broken-links"].length}: ${missing} missing, ${report["broken-links"].length - missing} not a concept)`,
        items: report["broken-links"].map(
          (link) => `- ${link.source} → ${link.rawTarget} (${link.state})`,
        ),
      };
    }
    case "stale":
      return {
        count: `Stale concepts (${report.stale.length})`,
        items: report.stale.map(({ entry, state }) =>
          state === "stale"
            ? `- ${display(entry)} · stale_after ${entry.staleAfter} has passed`
            : `- ${display(entry)} · stale_after "${entry.staleAfter}" is malformed`,
        ),
      };
  }
}

/**
 * The report as text. Without `section`: one header from the stats, then
 * every section in `DOCTOR_SECTIONS` order — its count line, at most
 * `DOCTOR_ITEM_CAP` items, and `… and N more (/okf-doctor <section>)` only
 * when items were left out — or the single `nothing to report` line when all
 * ten are empty. With a section: its count line and every item. A section
 * that is not one of `DOCTOR_SECTIONS` renders the whole view.
 */
export function describeDoctor(report: DoctorReport, section?: DoctorSection): string {
  if (section !== undefined && DOCTOR_SECTIONS.includes(section)) {
    const view = sectionView(report, section);
    return [view.count, ...view.items].join("\n");
  }
  const { nodes, edges } = report.stats;
  const size = `${plural(nodes, "concept")}, ${plural(edges, "edge")}`;
  const views = DOCTOR_SECTIONS.map((name) => ({ name, ...sectionView(report, name) }));
  if (views.every((view) => view.items.length === 0)) {
    return `OKF doctor: nothing to report (${size}).`;
  }
  const lines = [`OKF doctor — ${size}`];
  for (const { name, count, items } of views) {
    lines.push(count, ...items.slice(0, DOCTOR_ITEM_CAP));
    if (items.length > DOCTOR_ITEM_CAP) {
      lines.push(`… and ${items.length - DOCTOR_ITEM_CAP} more (/okf-doctor ${name})`);
    }
  }
  return lines.join("\n");
}
