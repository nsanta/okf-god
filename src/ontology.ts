/**
 * Emergent ontology: the shape of a bundle as the graph actually has it.
 *
 * Everything here is discovered, never authored: classes are the OKF `type`
 * values concepts carry, predicates are the kinds edges carry (from any
 * carrier), sections are the directory layout (the only hierarchy OKF
 * defines, §2), hubs are the most connected concepts, orphans the ones with
 * no edge at all. Rebuilt on every graph build; nothing is written back.
 *
 * The result is the "map before searching": an agent reads it to learn which
 * kinds of concept exist, how they relate, and where the dead ends are,
 * before spending tokens on bodies. Declared predicates (a bundle's own
 * schema concepts, Phase 2) appear with `declared: true`; the starter
 * vocabulary is listed with a zero count so the map also shows what could be
 * asserted.
 */
import type { BundleMeta } from "./bundle.ts";
import type { CatalogEntry } from "./catalog.ts";
import type { EdgeCarrier, GraphStats, LinkGraph } from "./graph.ts";
import {
  defaultVocabulary,
  lookupPredicate,
  type PredicateDef,
  type Vocabulary,
  type VocabularyDiagnostic,
} from "./vocabulary.ts";

/** Class name used for concepts without an OKF `type`. */
export const UNKNOWN_TYPE = "(unknown)";

export interface ClassInfo {
  name: string;
  count: number;
  declared: boolean;
  description?: string | undefined;
  uri?: string | undefined;
}

export interface EdgeTypeInfo {
  name: string;
  /** Edges carrying this predicate, resolved or not. */
  count: number;
  /** Of those, the ones whose target is a catalog concept. */
  resolved: number;
  carriers: EdgeCarrier[];
  /** Observed source types (OKF `type` values) with counts. */
  fromTypes: Record<string, number>;
  /** Observed target types with counts. */
  toTypes: Record<string, number>;
  declared: boolean;
  description?: string | undefined;
  uri?: string | undefined;
  symmetric?: boolean | undefined;
  inverseOf?: string | undefined;
}

export interface HubInfo {
  entry: CatalogEntry;
  inDegree: number;
  outDegree: number;
}

export interface SectionInfo {
  /** Bundle root the section belongs to. */
  root: string;
  /** Root-relative directory in POSIX form; "" at the bundle root. */
  path: string;
  concepts: number;
  /** Names of the immediate subdirectories that hold concepts. */
  subsections: string[];
}

export interface Ontology {
  bundles: BundleMeta[];
  classes: Map<string, ClassInfo>;
  edgeTypes: Map<string, EdgeTypeInfo>;
  /** Edges without a predicate. */
  untyped: number;
  sections: SectionInfo[];
  hubs: HubInfo[];
  orphans: CatalogEntry[];
  stats: GraphStats;
  vocabulary: Vocabulary;
}

export interface DiscoverOptions {
  bundles?: BundleMeta[] | undefined;
  vocabulary?: Vocabulary | undefined;
  /** How many hubs to list (default 5). */
  maxHubs?: number | undefined;
}

const DEFAULT_MAX_HUBS = 5;

/** Discover the ontology of a built graph. Never throws. */
export function discoverOntology(
  entries: readonly CatalogEntry[],
  graph: LinkGraph,
  opts: DiscoverOptions = {},
): Ontology {
  const vocabulary = opts.vocabulary ?? defaultVocabulary();
  const classNameOf = (entry: CatalogEntry | undefined): string =>
    entry?.okfType?.trim() || UNKNOWN_TYPE;

  const classes = new Map<string, ClassInfo>();
  for (const entry of entries) {
    const name = classNameOf(entry);
    const info = classes.get(name) ?? { name, count: 0, declared: false };
    info.count += 1;
    classes.set(name, info);
  }

  const edgeTypes = new Map<string, EdgeTypeInfo>();
  const ensureEdgeType = (name: string): EdgeTypeInfo => {
    const existing = edgeTypes.get(name);
    if (existing) return existing;
    const def = lookupPredicate(vocabulary, name);
    const created: EdgeTypeInfo = {
      name,
      count: 0,
      resolved: 0,
      carriers: [],
      fromTypes: {},
      toTypes: {},
      declared: def?.source === "declared",
      description: def?.description,
      uri: def?.uri,
      symmetric: def?.symmetric,
      inverseOf: def?.inverseOf,
    };
    edgeTypes.set(name, created);
    return created;
  };
  // Vocabulary predicates first (zero counts until seen), in declaration order.
  for (const def of vocabulary.predicates.values()) ensureEdgeType(def.name);

  const inDegree = new Map<string, number>();
  const outDegree = new Map<string, number>();
  const bump = (map: Map<string, number>, key: string): void => {
    map.set(key, (map.get(key) ?? 0) + 1);
  };

  let untyped = 0;
  for (const edge of graph.edges()) {
    if (edge.entry) {
      bump(outDegree, edge.sourcePath);
      bump(inDegree, edge.entry.path);
    }
    if (!edge.kind) {
      untyped += 1;
      continue;
    }
    const info = ensureEdgeType(edge.kind);
    info.count += 1;
    if (!edge.broken) info.resolved += 1;
    if (!info.carriers.includes(edge.carrier)) info.carriers.push(edge.carrier);
    const source = graph.entryAt(edge.sourcePath);
    const from = classNameOf(source);
    info.fromTypes[from] = (info.fromTypes[from] ?? 0) + 1;
    if (edge.entry) {
      const to = classNameOf(edge.entry);
      info.toTypes[to] = (info.toTypes[to] ?? 0) + 1;
    }
  }

  const maxHubs = Math.max(0, Math.floor(opts.maxHubs ?? DEFAULT_MAX_HUBS));
  const hubs: HubInfo[] = entries
    .map((entry) => ({
      entry,
      inDegree: inDegree.get(entry.path) ?? 0,
      outDegree: outDegree.get(entry.path) ?? 0,
    }))
    .filter((hub) => hub.inDegree + hub.outDegree > 0)
    .sort(
      (a, b) =>
        b.inDegree + b.outDegree - (a.inDegree + a.outDegree) ||
        (a.entry.path < b.entry.path ? -1 : a.entry.path > b.entry.path ? 1 : 0),
    )
    .slice(0, maxHubs);
  const orphans = entries.filter(
    (entry) => (inDegree.get(entry.path) ?? 0) + (outDegree.get(entry.path) ?? 0) === 0,
  );

  return {
    bundles: opts.bundles ?? [],
    classes,
    edgeTypes,
    untyped,
    sections: sectionTree(entries),
    hubs,
    orphans,
    stats: graph.graphStats(),
    vocabulary,
  };
}

/** Sections (directories) that hold concepts, with their immediate subsections. */
function sectionTree(entries: readonly CatalogEntry[]): SectionInfo[] {
  const byKey = new Map<string, SectionInfo>();
  for (const entry of entries) {
    const root = entry.root ?? "";
    const path = entry.section ?? "";
    const key = `${root}\u0000${path}`;
    const section = byKey.get(key) ?? { root, path, concepts: 0, subsections: [] };
    section.concepts += 1;
    byKey.set(key, section);
  }
  for (const section of byKey.values()) {
    for (const other of byKey.values()) {
      if (other.root !== section.root || other === section) continue;
      const child = subsectionOf(section.path, other.path);
      if (child && !section.subsections.includes(child)) section.subsections.push(child);
    }
    section.subsections.sort();
  }
  return [...byKey.values()].sort((a, b) =>
    a.root === b.root ? a.path.localeCompare(b.path) : a.root.localeCompare(b.root),
  );
}

/** The immediate subdirectory of `parent` that `child` sits under, if any. */
function subsectionOf(parent: string, child: string): string | undefined {
  if (child === parent) return undefined;
  if (parent === "") return child.includes("/") ? child.slice(0, child.indexOf("/")) : child;
  if (!child.startsWith(`${parent}/`)) return undefined;
  const rest = child.slice(parent.length + 1);
  return rest.includes("/") ? rest.slice(0, rest.indexOf("/")) : rest;
}

export interface DescribeOptions {
  /** Name of one class (OKF `type`) or predicate to describe in detail. */
  type?: string | undefined;
  /** How many class and predicate lines to print (default 25 each). */
  maxLines?: number | undefined;
}

/**
 * Compact, model-facing text. Without options: an overview (counts, types,
 * predicates with carriers and observed from → to types, hubs, orphans,
 * sections). With `type`: the detail of one class or predicate.
 */
export function describeOntology(ontology: Ontology, opts: DescribeOptions = {}): string {
  if (opts.type) return describeOne(ontology, opts.type);
  const max = Math.max(1, Math.floor(opts.maxLines ?? 25));
  const conceptCount = ontology.stats.nodes;
  const bundleLabel =
    ontology.bundles.length === 0
      ? ""
      : ` (${ontology.bundles
          .map(
            (bundle) =>
              `bundle ${bundle.title ? `"${bundle.title}"` : bundle.root}${bundle.okfVersion ? `, okf_version ${bundle.okfVersion}` : ""}`,
          )
          .join("; ")})`;
  const predicateCount = [...ontology.edgeTypes.values()].filter((info) => info.count > 0).length;

  const lines: string[] = [
    `OKF schema: ${conceptCount} concepts in ${ontology.classes.size} types, ${predicateCount} predicates in use, ${ontology.untyped} untyped link${ontology.untyped === 1 ? "" : "s"}, ${ontology.stats.edges} edges (${ontology.stats.broken} unresolved)${bundleLabel}`,
  ];

  lines.push("Types:");
  const classes = [...ontology.classes.values()].sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name),
  );
  if (classes.length === 0) lines.push("- (none)");
  for (const info of classes.slice(0, max)) {
    lines.push(`- ${info.name} (${info.count})${info.declared ? " [declared]" : ""}`);
  }
  if (classes.length > max) lines.push(`- … and ${classes.length - max} more`);

  lines.push("Predicates:");
  const predicates = [...ontology.edgeTypes.values()].sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name),
  );
  const used = predicates.filter((info) => info.count > 0);
  if (used.length === 0) lines.push("- (none)");
  for (const info of used.slice(0, max)) {
    lines.push(
      `- ${info.name} (${info.count}) · ${info.carriers.join("+")} · ${flow(info)}${info.declared ? " [declared]" : ""}`,
    );
  }
  const unused = predicates.filter((info) => info.count === 0).map((info) => info.name);
  if (unused.length > 0) lines.push(`- declared, not yet used: ${unused.join(", ")}`);

  lines.push("Hubs:");
  if (ontology.hubs.length === 0) lines.push("- (none)");
  for (const hub of ontology.hubs) {
    lines.push(
      `- ${hub.entry.kind}/${hub.entry.name} · in ${hub.inDegree} · out ${hub.outDegree}${hub.entry.okfType ? ` · ${hub.entry.okfType}` : ""}`,
    );
  }

  lines.push("Orphans:");
  if (ontology.orphans.length === 0) lines.push("- (none)");
  else {
    const names = ontology.orphans.slice(0, max).map((entry) => `${entry.kind}/${entry.name}`);
    lines.push(
      `- ${ontology.orphans.length}: ${names.join(", ")}${ontology.orphans.length > max ? " …" : ""}`,
    );
  }

  lines.push("Sections:");
  if (ontology.sections.length === 0) lines.push("- (none)");
  for (const section of ontology.sections.slice(0, max)) {
    const label = section.path === "" ? "(root)" : section.path;
    lines.push(
      `- ${label} (${section.concepts})${section.subsections.length > 0 ? ` › ${section.subsections.join(", ")}` : ""}`,
    );
  }

  return lines.join("\n");
}

function flow(info: EdgeTypeInfo): string {
  const from = Object.keys(info.fromTypes).sort();
  const to = Object.keys(info.toTypes).sort();
  if (from.length === 0 && to.length === 0) return "no edges yet";
  return `${from.length > 0 ? from.join("|") : "?"} → ${to.length > 0 ? to.join("|") : "?"}`;
}

function describeOne(ontology: Ontology, name: string): string {
  const klass = ontology.classes.get(name);
  if (klass) {
    const members = [...ontology.hubs, ...ontology.orphans]
      .map((item) => ("entry" in item ? item.entry : item))
      .filter((entry) => (entry.okfType?.trim() || UNKNOWN_TYPE) === name)
      .map((entry) => entry.name);
    return [
      `Type: ${klass.name} (${klass.count})${klass.declared ? " [declared]" : ""}`,
      klass.description ?? "",
      members.length > 0 ? `Connected members among hubs/orphans: ${members.join(", ")}` : "",
    ]
      .filter((line) => line.length > 0)
      .join("\n");
  }
  const predicate = ontology.edgeTypes.get(name);
  if (predicate) {
    const def: PredicateDef | undefined = lookupPredicate(ontology.vocabulary, name);
    const lines = [
      `Predicate: ${predicate.name} (${predicate.count} edge${predicate.count === 1 ? "" : "s"}, ${predicate.resolved} resolved)${predicate.declared ? " [declared]" : ""}`,
      predicate.description ?? "(no description)",
      `carriers: ${predicate.carriers.length > 0 ? predicate.carriers.join(", ") : "none yet"}`,
      `observed: ${flow(predicate)}`,
    ];
    if (def?.symmetric) lines.push("symmetric: yes");
    if (def?.inverseOf) lines.push(`inverse of: ${def.inverseOf}`);
    if (def?.uri) lines.push(`uri: ${def.uri}`);
    return lines.join("\n");
  }
  return `Unknown type or predicate "${name}". Use okf_schema without arguments for the overview.`;
}

// --- diagnostics (advisory) ---------------------------------------------------

/** A diagnostic over a built graph: advice for the bundle's author, never a rejection. */
export interface Diagnostic {
  code: "unknown-predicate" | "direction-violation" | VocabularyDiagnostic["code"];
  message: string;
  /** Edges or declarations the diagnostic refers to. */
  count: number;
  path?: string | undefined;
}

export interface DiagnoseOptions {
  vocabulary: Vocabulary;
  ontology: Ontology;
}

/**
 * Compare what the bundle asserts with what it declares:
 *
 * - `unknown-predicate`: an edge carries a predicate nothing declares (the
 *   starter vocabulary, an Edge Type concept, or a path field);
 * - `direction-violation`: an edge leaves or arrives at a concept whose OKF
 *   type the declared Edge Type does not allow (`from` / `to`);
 * - plus the vocabulary's own `duplicate-declaration` and `inverse-unknown`.
 *
 * Nothing here removes a node or an edge; the graph stays as authored.
 */
export function diagnose(opts: DiagnoseOptions): Diagnostic[] {
  const result: Diagnostic[] = opts.vocabulary.diagnostics.map((diagnostic) => ({
    ...diagnostic,
    count: 1,
  }));
  for (const info of opts.ontology.edgeTypes.values()) {
    if (info.count === 0) continue;
    const def: PredicateDef | undefined = opts.vocabulary.predicates.get(info.name);
    if (!def) {
      result.push({
        code: "unknown-predicate",
        message: `Predicate "${info.name}" is carried by ${info.count} edge${info.count === 1 ? "" : "s"} but nothing declares it: add an Edge Type concept or use a starter predicate.`,
        count: info.count,
      });
      continue;
    }
    if (def.from && def.from.length > 0) {
      for (const [type, count] of Object.entries(info.fromTypes)) {
        if (def.from.includes(type)) continue;
        result.push({
          code: "direction-violation",
          message: `${info.name}: ${count} edge${count === 1 ? "" : "s"} leave${count === 1 ? "s" : ""} a concept of type "${type}", but its declared from-types are ${def.from.join(", ")}.`,
          count,
        });
      }
    }
    if (def.to && def.to.length > 0) {
      for (const [type, count] of Object.entries(info.toTypes)) {
        if (def.to.includes(type)) continue;
        result.push({
          code: "direction-violation",
          message: `${info.name}: ${count} edge${count === 1 ? "" : "s"} arrive${count === 1 ? "s" : ""} at a concept of type "${type}", but its declared to-types are ${def.to.join(", ")}.`,
          count,
        });
      }
    }
  }
  return result;
}

/** The diagnostics section of a schema overview; empty text when all is well. */
export function describeDiagnostics(diagnostics: readonly Diagnostic[]): string {
  if (diagnostics.length === 0) return "";
  const lines = [`Diagnostics (${diagnostics.length}):`];
  for (const diagnostic of diagnostics) {
    lines.push(`- [${diagnostic.code}] ${diagnostic.message}`);
  }
  return lines.join("\n");
}
