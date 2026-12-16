/**
 * Export the knowledge graph: the projection of a bundle that other tools
 * can load. Markdown stays canonical; every export is a derived artifact that
 * can be rebuilt at any time and never written back.
 *
 * One projection model feeds every format: a vertex per catalog concept,
 * keyed by its OKF Concept ID (the bundle-relative path without extension),
 * and one edge per (source, predicate, target) with its occurrence count, the
 * carriers that asserted it and the lines it was asserted on. Repeated
 * assertions of the same relation collapse into one edge.
 *
 * - `json`: nodes, edges (one per occurrence, lossless), bundles, ontology.
 * - `mermaid`: the typed graph, unbounded.
 * - `jsonld`: an inline context (`@vocab` okf, the bundle base, CURIE
 *   prefixes, every predicate grounded to its IRI) and `@graph` of nodes.
 * - `ntriples`: the same facts as RDF 1.1 N-Triples, one triple per line.
 * - `arcadedb`: a deterministic SQL script that builds the projection from
 *   scratch (vertex types extending `Concept`, edge types, vertices, edges).
 */
import { basename, dirname, relative } from "node:path";
import type { CatalogEntry } from "./catalog.ts";
import type { LinkEdge, LinkGraph } from "./graph.ts";
import type { Ontology } from "./ontology.ts";
import { expandCurie, type Vocabulary } from "./vocabulary.ts";

export type ExportFormat = "json" | "mermaid" | "jsonld" | "ntriples" | "arcadedb";

export const EXPORT_FORMATS: readonly ExportFormat[] = [
  "json",
  "mermaid",
  "jsonld",
  "ntriples",
  "arcadedb",
];

export const EXPORT_FILE_NAMES: Record<ExportFormat, string> = {
  json: "okf-graph.json",
  mermaid: "okf-graph.mmd",
  jsonld: "okf-graph.jsonld",
  ntriples: "okf-graph.nt",
  arcadedb: "okf-graph.sql",
};

export interface ExportInput {
  graph: LinkGraph;
  ontology: Ontology;
}

/** Default vocabulary IRI for OKF terms that have no more specific home. */
export const OKF_VOCAB = "https://open-knowledge-format.github.io/okf/";
/** Edge type used for plain, untyped links in the projection. */
export const UNTYPED_EDGE = "links";

export interface Vertex {
  /** OKF Concept ID: bundle-relative path without extension. */
  id: string;
  entry: CatalogEntry;
  /** OKF `type`, or "" when the concept has none. */
  type: string;
  /** Base IRI of the concept's bundle. */
  base: string;
}

export interface ProjectionEdge {
  from: string;
  to: string;
  /** Predicate, or `links` for untyped links. */
  kind: string;
  /** Carriers that asserted it. */
  carriers: string[];
  occurrences: number;
  lines: number[];
  /** First assertion's edge, for its properties. */
  first: LinkEdge;
}

export interface Projection {
  vertices: Vertex[];
  edges: ProjectionEdge[];
  /** Distinct OKF types in use, sorted. */
  types: string[];
  /** Distinct edge kinds in use, sorted. */
  kinds: string[];
}

/** The OKF Concept ID of an entry: bundle-relative path without its extension. */
export function conceptId(entry: CatalogEntry): string {
  const rel = entry.root ? relative(entry.root, entry.path) : entry.path;
  return rel
    .split("\\")
    .join("/")
    .replace(/\.(md|html)$/i, "");
}

/**
 * Unique ids for a set of entries. A Concept ID is bundle-relative, so two
 * bundle roots can both contain `notes.md`; a collision is disambiguated
 * with the bundle directory's name (`docs/notes`, `typed/notes`), and, if
 * even those clash, with the path relative to the common ancestor of the
 * roots. Ids that are unique stay exactly as OKF defines them.
 */
export function uniqueConceptIds(entries: readonly CatalogEntry[]): Map<CatalogEntry, string> {
  const plain = new Map(entries.map((entry) => [entry, conceptId(entry)]));
  const counts = new Map<string, number>();
  for (const id of plain.values()) counts.set(id, (counts.get(id) ?? 0) + 1);
  if ([...counts.values()].every((count) => count === 1)) return plain;

  const common = commonAncestor(entries.map((entry) => entry.root ?? dirname(entry.path)));
  const result = new Map<CatalogEntry, string>();
  for (const entry of entries) {
    const id = plain.get(entry)!;
    if (counts.get(id) === 1) {
      result.set(entry, id);
      continue;
    }
    const root = entry.root ?? dirname(entry.path);
    const prefixed = `${basename(root)}/${id}`;
    result.set(entry, prefixed);
    void common;
  }
  // A second round of collisions (two roots with the same directory name).
  const seen = new Map<string, number>();
  for (const id of result.values()) seen.set(id, (seen.get(id) ?? 0) + 1);
  if ([...seen.values()].every((count) => count === 1)) return result;
  for (const [entry, id] of result) {
    if (seen.get(id) === 1) continue;
    result.set(
      entry,
      relative(common, entry.path)
        .split("\\")
        .join("/")
        .replace(/\.(md|html)$/i, ""),
    );
  }
  return result;
}

/** The deepest directory that contains every path (POSIX segments; "/" when there is none). */
function commonAncestor(paths: readonly string[]): string {
  if (paths.length === 0) return "/";
  const segments = paths.map((path) => path.split("\\").join("/").split("/").filter(Boolean));
  const first = segments[0]!;
  const shared: string[] = [];
  for (let i = 0; i < first.length; i++) {
    const segment = first[i]!;
    if (segments.every((parts) => parts[i] === segment)) shared.push(segment);
    else break;
  }
  return `/${shared.join("/")}`;
}

/** Base IRI for a bundle root: the declared `x-okf-god-base`, else a file URL. */
export function baseIri(root: string | undefined, vocabulary: Vocabulary): string {
  if (vocabulary.base) return vocabulary.base;
  const clean = (root ?? "").split("\\").join("/");
  return `file://${clean.startsWith("/") ? "" : "/"}${clean}${clean.endsWith("/") ? "" : "/"}`;
}

/** Build the shared projection of a graph. */
export function projection(input: ExportInput): Projection {
  const { graph, ontology } = input;
  const vocabulary = ontology.vocabulary;
  const nodes = graph.nodes();
  const ids = uniqueConceptIds(nodes);
  const vertices: Vertex[] = nodes.map((entry) => ({
    id: ids.get(entry)!,
    entry,
    type: entry.okfType?.trim() ?? "",
    base: baseIri(entry.root, vocabulary),
  }));
  const byPath = new Map(vertices.map((vertex) => [vertex.entry.path, vertex]));

  const edges = new Map<string, ProjectionEdge>();
  for (const edge of graph.edges()) {
    const from = byPath.get(edge.sourcePath);
    const to = edge.entry ? byPath.get(edge.entry.path) : undefined;
    if (!from || !to) continue; // unresolved targets are not projection edges
    const kind = edge.kind ?? UNTYPED_EDGE;
    const key = `${from.id}\u0000${kind}\u0000${to.id}`;
    const existing = edges.get(key);
    if (existing) {
      existing.occurrences += 1;
      if (edge.line && !existing.lines.includes(edge.line)) existing.lines.push(edge.line);
      if (!existing.carriers.includes(edge.carrier)) existing.carriers.push(edge.carrier);
      continue;
    }
    edges.set(key, {
      from: from.id,
      to: to.id,
      kind,
      carriers: [edge.carrier],
      occurrences: 1,
      lines: edge.line ? [edge.line] : [],
      first: edge,
    });
  }

  const sortedEdges = [...edges.values()].sort(
    (a, b) =>
      a.from.localeCompare(b.from) || a.kind.localeCompare(b.kind) || a.to.localeCompare(b.to),
  );
  const types = [
    ...new Set(vertices.map((vertex) => vertex.type).filter((type) => type.length > 0)),
  ].sort();
  const kinds = [...new Set(sortedEdges.map((edge) => edge.kind))].sort();
  return {
    vertices: vertices.sort((a, b) => a.id.localeCompare(b.id)),
    edges: sortedEdges,
    types,
    kinds,
  };
}

/** Render the graph in one of the export formats. */
export function exportGraph(input: ExportInput, format: ExportFormat): string {
  switch (format) {
    case "json":
      return exportJson(input);
    case "mermaid":
      return exportMermaid(input);
    case "jsonld":
      return exportJsonLd(input);
    case "ntriples":
      return exportNTriples(input);
    case "arcadedb":
      return exportArcadeSql(input);
    default:
      throw new Error(
        `Unknown export format "${String(format)}". Known: ${EXPORT_FORMATS.join(", ")}.`,
      );
  }
}

// --- json ---------------------------------------------------------------------

function exportJson(input: ExportInput): string {
  const { graph, ontology } = input;
  const nodes = graph.nodes();
  const ids = uniqueConceptIds(nodes);
  const byId = new Map(nodes.map((entry) => [entry.path, ids.get(entry)!]));
  const listed = nodes.map((entry) => ({
    id: ids.get(entry)!,
    kind: entry.kind,
    name: entry.name,
    path: entry.path,
    type: entry.okfType ?? null,
    title: entry.title ?? null,
    description: entry.description || null,
    tags: entry.tags,
    status: entry.status ?? null,
    trustTier: entry.trustTier ?? null,
    staleAfter: entry.staleAfter ?? null,
    section: entry.section ?? null,
    supersededBy: entry.supersededBy ?? null,
  }));
  const edges = graph.edges().map((edge) => ({
    from: byId.get(edge.sourcePath) ?? edge.sourcePath,
    to: edge.entry ? (byId.get(edge.entry.path) ?? null) : null,
    rawTarget: edge.rawTarget,
    carrier: edge.carrier,
    kind: edge.kind ?? null,
    kindSource: edge.kindSource ?? null,
    field: edge.field ?? null,
    props: edge.props ?? null,
    line: edge.line ?? null,
    broken: edge.broken,
    targetState: edge.targetState,
  }));
  const doc = {
    format: "okf-god/graph",
    bundles: ontology.bundles.map((bundle) => ({
      root: bundle.root,
      okfVersion: bundle.okfVersion ?? null,
      title: bundle.title ?? null,
      description: bundle.description ?? null,
    })),
    ontology: {
      classes: [...ontology.classes.values()].map((info) => ({
        name: info.name,
        count: info.count,
      })),
      predicates: [...ontology.edgeTypes.values()]
        .filter((info) => info.count > 0)
        .map((info) => ({
          name: info.name,
          count: info.count,
          carriers: info.carriers,
          uri: info.uri ?? null,
        })),
      untyped: ontology.untyped,
      hubs: ontology.hubs.map((hub) => ({
        id: ids.get(hub.entry)!,
        inDegree: hub.inDegree,
        outDegree: hub.outDegree,
      })),
      orphans: ontology.orphans.map((entry) => ids.get(entry)!),
    },
    nodes: listed,
    edges,
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

// --- mermaid ------------------------------------------------------------------

function exportMermaid(input: ExportInput): string {
  const { graph } = input;
  const header = [
    `%% okf-god graph export: ${graph.nodes().length} concepts, ${graph.edges().length} edges`,
    "%% typed edges read A -- predicate --> B; plain links read A --> B",
  ];
  return `${header.join("\n")}\n${graph.toMermaid(graph.nodes().length, { typed: true })}\n`;
}

// --- json-ld ------------------------------------------------------------------

/** `okf:` term for a type or predicate without its own IRI: identifier-safe. */
function okfTerm(name: string): string {
  const slug = name.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return `okf:${slug.length > 0 && /[A-Za-z_]/.test(slug[0]!) ? slug : `_${slug}`}`;
}

function classIri(type: string, vocabulary: Vocabulary): string {
  if (type.length === 0) return `${OKF_VOCAB}Concept`;
  const declared = vocabulary.classes.get(type)?.uri;
  if (declared) return expandCurie(vocabulary, declared) ?? declared;
  return expandCurie(vocabulary, okfTerm(type)) ?? okfTerm(type);
}

function predicateIri(kind: string, vocabulary: Vocabulary): string {
  if (kind === UNTYPED_EDGE) return `${OKF_VOCAB}links`;
  const declared = vocabulary.predicates.get(kind)?.uri;
  if (declared) return expandCurie(vocabulary, declared) ?? declared;
  return `${OKF_VOCAB}${kind.replace(/[^A-Za-z0-9_]/g, "_")}`;
}

function exportJsonLd(input: ExportInput): string {
  const proj = projection(input);
  const vocabulary = input.ontology.vocabulary;
  const context: Record<string, unknown> = {
    "@vocab": OKF_VOCAB,
    "@base": vocabulary.base ?? proj.vertices[0]?.base ?? "file:///",
    schema: "https://schema.org/",
    title: "schema:name",
    description: "schema:description",
    status: { "@id": "okf:status" },
    tags: { "@id": "okf:tags", "@container": "@set" },
  };
  for (const [prefix, iri] of vocabulary.prefixes) {
    if (prefix !== "schema" && prefix !== "okf") context[prefix] = iri;
  }
  for (const kind of proj.kinds) {
    const def = kind === UNTYPED_EDGE ? undefined : vocabulary.predicates.get(kind);
    if (def?.uri) context[kind] = expandCurie(vocabulary, def.uri) ?? def.uri;
  }

  const graph = proj.vertices.map((vertex) => {
    const entry = vertex.entry;
    const node: Record<string, unknown> = {
      "@id": `${vertex.base}${vertex.id}`,
      "@type": classIri(vertex.type, vocabulary),
    };
    if (entry.title) node["title"] = entry.title;
    if (entry.description) node["description"] = entry.description;
    if (entry.status) node["status"] = entry.status;
    if (entry.tags.length > 0) node["tags"] = entry.tags;
    return node;
  });
  const nodeById = new Map(proj.vertices.map((vertex, index) => [vertex.id, graph[index]!]));
  for (const edge of proj.edges) {
    const source = nodeById.get(edge.from);
    const target = nodeById.get(edge.to);
    if (!source || !target) continue;
    const reference = { "@id": target["@id"] };
    const existing = source[edge.kind];
    if (existing === undefined) source[edge.kind] = reference;
    else if (Array.isArray(existing)) existing.push(reference);
    else source[edge.kind] = [existing, reference];
  }
  return `${JSON.stringify({ "@context": context, "@graph": graph }, null, 2)}\n`;
}

// --- n-triples ----------------------------------------------------------------

function ntIri(iri: string): string {
  return `<${iri.replace(/[<>"{}|^`\\\s]/g, (ch) => encodeURIComponent(ch))}>`;
}

function ntLiteral(text: string): string {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")}"`;
}

function exportNTriples(input: ExportInput): string {
  const proj = projection(input);
  const vocabulary = input.ontology.vocabulary;
  const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";
  const lines: string[] = [];
  for (const vertex of proj.vertices) {
    const subject = ntIri(`${vertex.base}${vertex.id}`);
    const entry = vertex.entry;
    lines.push(`${subject} ${ntIri(RDF_TYPE)} ${ntIri(classIri(vertex.type, vocabulary))} .`);
    if (entry.title)
      lines.push(`${subject} ${ntIri("https://schema.org/name")} ${ntLiteral(entry.title)} .`);
    if (entry.description) {
      lines.push(
        `${subject} ${ntIri("https://schema.org/description")} ${ntLiteral(entry.description)} .`,
      );
    }
    if (entry.status)
      lines.push(`${subject} ${ntIri(`${OKF_VOCAB}status`)} ${ntLiteral(entry.status)} .`);
    for (const tag of entry.tags)
      lines.push(`${subject} ${ntIri(`${OKF_VOCAB}tags`)} ${ntLiteral(tag)} .`);
  }
  for (const edge of proj.edges) {
    const from = proj.vertices.find((vertex) => vertex.id === edge.from)!;
    const to = proj.vertices.find((vertex) => vertex.id === edge.to)!;
    lines.push(
      `${ntIri(`${from.base}${from.id}`)} ${ntIri(predicateIri(edge.kind, vocabulary))} ${ntIri(`${to.base}${to.id}`)} .`,
    );
  }
  return `${lines.join("\n")}\n`;
}

// --- arcadedb sql ---------------------------------------------------------------

/** Identifier-safe ArcadeDB type name for an OKF type; `Concept` when there is none. */
export function arcadeTypeName(type: string): string {
  if (type.trim().length === 0) return "Concept";
  const name = type.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return /[A-Za-z_]/.test(name[0] ?? "") ? name : `T_${name}`;
}

export function arcadeEdgeTypeName(kind: string): string {
  const name = kind.replace(/[^A-Za-z0-9_]+/g, "_");
  return /[A-Za-z_]/.test(name[0] ?? "") ? name : `E_${name}`;
}

/** An ArcadeDB SQL literal: strings quoted with '' escaping, lists of literals, null. */
export function sqlLiteral(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (value === null) return "null";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "string") return `'${value.replace(/'/g, "''")}'`;
  if (Array.isArray(value)) {
    const items = value.map(sqlLiteral).filter((item): item is string => item !== undefined);
    return `[${items.join(", ")}]`;
  }
  return undefined; // nested structures are not projected
}

function setClause(props: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(props)) {
    const literal = sqlLiteral(value);
    if (literal !== undefined) parts.push(`${key} = ${literal}`);
  }
  return parts.join(", ");
}

function exportArcadeSql(input: ExportInput): string {
  const proj = projection(input);
  const lines: string[] = [
    "-- okf-god projection: a derived view of an OKF bundle. Markdown stays canonical.",
    `-- ${proj.vertices.length} concepts, ${proj.edges.length} edges, ${proj.types.length} concept types.`,
    "-- Load into an empty database (sqlscript); re-running replaces the projection.",
    "CREATE VERTEX TYPE `Concept` IF NOT EXISTS;",
  ];
  // ArcadeDB 26.x grammar: IF NOT EXISTS follows the type name (verified on a live server).
  for (const type of proj.types) {
    lines.push(`CREATE VERTEX TYPE \`${arcadeTypeName(type)}\` IF NOT EXISTS EXTENDS \`Concept\`;`);
  }
  for (const kind of proj.kinds) {
    lines.push(`CREATE EDGE TYPE \`${arcadeEdgeTypeName(kind)}\` IF NOT EXISTS;`);
  }
  // Types exist now, also in a fresh database. TRUNCATE (not DELETE, which a
  // mixed script resolves before its own DDL lands) clears a previous
  // projection; it does not cascade to subtypes, so every vertex type is
  // truncated explicitly. Verified on a live 26.11.1 server.
  lines.push("TRUNCATE TYPE `Concept` UNSAFE;");
  for (const type of proj.types) lines.push(`TRUNCATE TYPE \`${arcadeTypeName(type)}\` UNSAFE;`);
  for (const vertex of proj.vertices) {
    const entry = vertex.entry;
    const type = arcadeTypeName(vertex.type);
    const props: Record<string, unknown> = {
      id: vertex.id,
      kind: entry.kind,
      name: entry.name,
      okf_type: vertex.type || null,
      title: entry.title,
      description: entry.description || undefined,
      status: entry.status,
      trust_tier: entry.trustTier,
      stale_after: entry.staleAfter,
      section: entry.section,
      superseded_by: entry.supersededBy,
      path: entry.path,
      tags: entry.tags,
    };
    lines.push(`CREATE VERTEX \`${type}\` SET ${setClause(props)};`);
  }
  for (const edge of proj.edges) {
    const props: Record<string, unknown> = {
      carrier: edge.first.carrier,
      carriers: edge.carriers,
      kind_source: edge.first.kindSource,
      occurrences: edge.occurrences,
      line: edge.lines[0],
      lines: edge.lines,
    };
    const extra = edgeScalarProps(edge.first);
    lines.push(
      `CREATE EDGE \`${arcadeEdgeTypeName(edge.kind)}\` FROM (SELECT FROM \`Concept\` WHERE id = ${sqlLiteral(edge.from)}) TO (SELECT FROM \`Concept\` WHERE id = ${sqlLiteral(edge.to)}) SET ${setClause({ ...props, ...extra })};`,
    );
  }
  return `${lines.join("\n")}\n`;
}

/** Scalar properties of an edge's title mapping or relations entry. */
function edgeScalarProps(edge: LinkEdge): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(edge.props ?? {})) {
    if (["type", "predicate", "rel", "relation", "target"].includes(key)) continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      result[`p_${key.replace(/[^A-Za-z0-9_]/g, "_")}`] = value;
    }
  }
  return result;
}
