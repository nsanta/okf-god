import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { bundleAllowsRootFallback, type BundleMeta } from "./bundle.ts";
import type { CatalogEntry, CatalogKind, CatalogRoots } from "./catalog.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { isHtmlPath, parseHtmlMeta, parseTagAttributes } from "./htmlmeta.ts";
import {
  defaultVocabulary,
  isKnownPredicate,
  normalizePredicate,
  type Vocabulary,
} from "./vocabulary.ts";
import { parse as parseYaml } from "yaml";

/**
 * OKF §6 link graph, read per OKF v0.3.
 *
 * Two kinds of directed edges make up the bundle graph (§6.4):
 *
 * - **Links** (§6.1): every `[text](target "title")` concept link in a
 *   markdown body, including reference-style links, and every `<a href>`
 *   concept link in an OKF-HTML body (OKF-HTML v0.1 rule 6). In a mixed
 *   bundle the formats link each other: a target ending in `.md` or `.html`
 *   is a concept link from either side. Only links a CommonMark parser would
 *   produce count: fenced code blocks, inline code, and images hold none.
 *   Every occurrence is kept (two links to the same
 *   target are two edges); `extractLinks` stays as the deduplicated view.
 * - **Path fields** (§6.2, §6.4): `superseded_by`, `resource`,
 *   `computation`, `executor.resource`, `attester.resource`, and
 *   `sources[].resource`. A path field becomes an edge only when it resolves
 *   to a concept in the bundle; an external URL, a scope descriptor, or a
 *   dangling path is not an edge and never a broken one.
 *
 * Resolution (§6): a URI scheme is external; a leading `/` resolves from the
 * bundle root (the entry's own scan root first, then each root of its kind);
 * anything else resolves from the source file's directory. Targets are URI
 * references: percent-escapes are decoded and `<angle>` destinations are
 * unwrapped. For bundles that declare `okf_version` 0.2 or earlier, or no
 * version, a path field that misses from its own directory is retried from
 * the bundle root (§6.2 compatibility, §12.1).
 *
 * An unresolved link target is kept, never rejected (§6.1), and classified:
 * `missing` (nothing there, knowledge not yet written) or `non-concept` (a
 * file exists but is not a cataloged concept, such as an asset, a reserved
 * `index.md`, or a file outside every scan root).
 */

/** One concept-link occurrence in a markdown body. */
export interface LinkOccurrence {
  /** Target exactly as written (angle brackets removed, escapes kept). */
  target: string;
  /** Link title, when present, unquoted. */
  title?: string | undefined;
  /** 1-based line of the occurrence in the source. */
  line: number;
}

/** One `<a href>` concept-link occurrence in an OKF-HTML body. */
export interface HtmlLinkOccurrence {
  target: string;
  /** `rel` tokens as written (OKF-HTML link-type carrier). */
  rel?: string | undefined;
  line: number;
}

/** A spec-defined path field (§6.2) read from frontmatter. */
export interface PathFieldSeed {
  /** Field name, dotted for nested fields (e.g. `sources.resource`). */
  field: string;
  value: string;
}

/** Where the edge's target ended up. */
export type TargetState = "resolved" | "missing" | "non-concept";

/** Syntactic carrier of the assertion. */
export type EdgeCarrier = "link" | "html" | "path-field" | "frontmatter";

/** What supplied a predicate. */
export type KindSource = "title" | "rel" | "field" | "entry";

/** One directed edge from a source document to its target. */
export interface LinkEdge {
  sourcePath: string;
  /** Target exactly as written. */
  rawTarget: string;
  /** Absolute path the target resolved to, when a path could be derived. */
  targetPath?: string | undefined;
  /** Catalog entry at the target, when the target exists in the catalog. */
  entry?: CatalogEntry | undefined;
  /** True when the target is not a cataloged concept (OKF §6.1 tolerates this). */
  broken: boolean;
  /** Fine-grained reading of `broken`: resolved, missing, or non-concept. */
  targetState: TargetState;
  /** What carried the assertion. */
  carrier: EdgeCarrier;
  /** Predicate for edges that have one by definition (`superseded_by`, `source`, …). */
  kind?: string | undefined;
  /** Path-field name for `carrier: "path-field"`. */
  field?: string | undefined;
  /** Markdown link title, when present. */
  title?: string | undefined;
  /** HTML `rel` tokens, when present. */
  rel?: string | undefined;
  /** Properties carried by the assertion: a PGM title mapping, a `token:` context, or a relations entry. */
  props?: Record<string, unknown> | undefined;
  /** What supplied the predicate: the link title, the HTML rel, a path field, or a relations entry. */
  kindSource?: KindSource | undefined;
  /** 1-based line of the assertion in the source file, when known. */
  line?: number | undefined;
}

export interface GraphStats {
  nodes: number;
  edges: number;
  broken: number;
}

export interface BuildGraphOptions {
  /** Roots used to resolve bundle-relative `/x.md` targets, per kind. */
  roots?: CatalogRoots | undefined;
  /** Bundle metadata per scan root; `okf_version` gates the v0.2 path-field fallback. */
  bundles?: BundleMeta[] | undefined;
  /** Predicate vocabulary the title/rel carriers are read against (default: the starter vocabulary). */
  vocabulary?: Vocabulary | undefined;
  /** Body reader override (defaults to fs.readFile); useful for tests. */
  read?: ((path: string) => Promise<string>) | undefined;
}

type EdgeSeed =
  | { carrier: "path-field"; field: string; value: string; kind: string }
  | {
      carrier: "frontmatter";
      field: string;
      rawTarget: string;
      kind?: string | undefined;
      props?: Record<string, unknown> | undefined;
    }
  | { carrier: "link"; rawTarget: string; title?: string | undefined; line: number }
  | { carrier: "html"; rawTarget: string; rel?: string | undefined; line: number };

// --- markdown link extraction ----------------------------------------------

/**
 * Blank out fenced code blocks and inline code spans. CommonMark produces no
 * links inside either. Newlines are preserved so line numbers stay true.
 */
export function maskCode(body: string): string {
  const lines = body.split("\n");
  let fence: { char: string; length: number } | undefined;
  const masked = lines.map((line) => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      const run = marker?.[1];
      if (run && run[0] === fence.char && run.length >= fence.length && !marker[2]!.trim()) {
        fence = undefined;
      }
      return blank(line);
    }
    if (marker && !(marker[1]!.charAt(0) === "`" && marker[2]!.includes("`"))) {
      fence = { char: marker[1]!.charAt(0), length: marker[1]!.length };
      return blank(line);
    }
    return line;
  });
  return masked
    .join("\n")
    .replace(/(`+)([^\n]*?)\1/g, (_match, run: string, inner: string) =>
      " ".repeat(run.length + inner.length + run.length),
    );
}

function blank(line: string): string {
  return " ".repeat(line.length);
}

// Reference definition: `[label]: destination "title"` on its own line.
const REFERENCE_DEFINITION =
  /^ {0,3}\[((?:\\.|[^\\[\]])+)\]:[ \t]*(<[^<>]*>|(?:\\.|[^\s()\\]|\([^)]*\))+)(?:[ \t]+(?:"([^"\n]*)"|'([^'\n]*)'|\(([^)\n]*)\)))?[ \t]*$/;

// Inline link: `[text](destination "title")`; the leading `!` marks an image.
const INLINE_LINK =
  /(!?)\[((?:\\.|[^\\[\]])*)\]\([ \t]*(<[^<>]*>|(?:\\.|[^\s()\\]|\([^)]*\))*)(?:[ \t]+(?:"([^"\n]*)"|'([^'\n]*)'|\(([^)\n]*)\)))?[ \t]*\)/g;

// Reference link: `[text][label]` (full), `[text][]` (collapsed), `[text]` (shortcut).
// The whole `[label]` part is optional; only a defined label makes a link.
const REFERENCE_LINK = /(!?)\[((?:\\.|[^\\[\]])+)\](?:\[((?:\\.|[^\\[\]])*)\])?/g;

interface ReferenceDefinition {
  target: string;
  title?: string | undefined;
}

/**
 * Every concept-link occurrence in a markdown body, in document order, with
 * its title and line. Repeated links stay repeated (§6.4 counts occurrences).
 * `startLine` is the body's first line in its source file (default 1), so
 * callers that strip frontmatter can keep file-relative line numbers.
 */
export function extractLinkOccurrences(body: string, startLine = 1): LinkOccurrence[] {
  if (typeof body !== "string" || body.length === 0) return [];
  const masked = maskCode(body);

  // Reference definitions can appear anywhere, including after their uses.
  const definitions = new Map<string, ReferenceDefinition>();
  const lines = masked.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const match = REFERENCE_DEFINITION.exec(lines[index]!);
    if (!match) continue;
    definitions.set(normalizeLabel(match[1]!), {
      target: unwrap(match[2]!),
      title: unescapeTitle(match[3] ?? match[4] ?? match[5]),
    });
    lines[index] = blank(lines[index]!); // a definition line is not a shortcut link
  }
  const text = lines.join("\n");
  const lineOf = lineCounter(text);

  const occurrences: LinkOccurrence[] = [];

  for (const match of text.matchAll(INLINE_LINK)) {
    if (match[1] === "!") continue; // image, not a link
    const target = unwrap(match[3] ?? "");
    if (!isConceptLink(target)) continue;
    occurrences.push({
      target,
      title: unescapeTitle(match[4] ?? match[5] ?? match[6]),
      line: startLine + lineOf(match.index) - 1,
    });
  }

  for (const match of text.matchAll(REFERENCE_LINK)) {
    if (match[1] === "!") continue; // reference image
    // An inline link was already recorded: `[text](` is not a shortcut reference.
    if (text.charAt(match.index + match[0].length) === "(") continue;
    // Group 2 is the link text, group 3 the bracketed label (empty when collapsed).
    const label = normalizeLabel(match[3] && match[3].length > 0 ? match[3] : match[2]!);
    const definition = definitions.get(label);
    if (!definition || !isConceptLink(definition.target)) continue;
    occurrences.push({
      target: definition.target,
      title: definition.title,
      line: startLine + lineOf(match.index) - 1,
    });
  }

  // matchAll runs each pattern over the whole text; restore document order.
  return occurrences.sort((a, b) => a.line - b.line || 0);
}

/**
 * Deduplicated concept-link targets of a markdown body, first-seen order.
 * The historical view; see `extractLinkOccurrences` for occurrences.
 */
export function extractLinks(body: string): string[] {
  const seen = new Set<string>();
  const links: string[] = [];
  for (const occurrence of extractLinkOccurrences(body)) {
    if (seen.has(occurrence.target)) continue;
    seen.add(occurrence.target);
    links.push(occurrence.target);
  }
  return links;
}

/** Concept-link targets of a markdown body: `.md` and `.html` (OKF-HTML v0.1 rule 6). */
function isConceptLink(target: string): boolean {
  const lower = target.toLowerCase();
  if (!lower.endsWith(".md") && !lower.endsWith(".html")) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return false; // http:, https:, mailto:, …
  if (target.startsWith("#")) return false; // pure in-page anchor
  return true;
}

function unwrap(target: string): string {
  return target.startsWith("<") && target.endsWith(">") ? target.slice(1, -1) : target;
}

function unescapeTitle(title: string | undefined): string | undefined {
  if (title === undefined) return undefined;
  const unescaped = title.replace(/\\"/g, '"').replace(/\\'/g, "'").trim();
  return unescaped.length > 0 ? unescaped : undefined;
}

/** Reference labels match case-insensitively with whitespace collapsed (CommonMark). */
function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Incremental 1-based line lookup for indices visited in increasing order. */
function lineCounter(text: string): (index: number) => number {
  let line = 1;
  let scanned = 0;
  return (index) => {
    for (let i = scanned; i < index; i++) {
      if (text.charCodeAt(i) === 10) line += 1;
    }
    scanned = Math.min(index, text.length);
    return line;
  };
}

/**
 * 1-based line at which `body` starts inside `text`: the number of lines
 * before it, plus one. `body` is normally a suffix or a slice of `text`;
 * when it cannot be located the body is assumed to start at line 1.
 */
function startLineOf(text: string, body: string): number {
  let head = "";
  if (text.endsWith(body)) head = text.slice(0, text.length - body.length);
  else {
    const at = text.indexOf(body);
    head = at > 0 ? text.slice(0, at) : "";
  }
  let newlines = 0;
  for (let i = 0; i < head.length; i++) {
    if (head.charCodeAt(i) === 10) newlines += 1;
  }
  return 1 + newlines;
}

// --- OKF-HTML link extraction ----------------------------------------------

const HTML_ANCHOR_TAG = /<a\b([^>]*)>/gi;

/**
 * Every `<a href>` concept-link occurrence in an OKF-HTML body, in document
 * order, with its `rel` tokens and line. `<link>`/`<meta>` are never anchors.
 * `startLine` is the body's first line in its source file (default 1).
 */
export function extractHtmlLinkOccurrences(body: string, startLine = 1): HtmlLinkOccurrence[] {
  if (typeof body !== "string" || body.length === 0) return [];
  const lineOf = lineCounter(body);
  const occurrences: HtmlLinkOccurrence[] = [];
  for (const match of body.matchAll(HTML_ANCHOR_TAG)) {
    const attrs = parseTagAttributes(match[1] ?? "");
    const href = attrs.get("href")?.trim();
    if (!href || !isHtmlConceptLink(href)) continue;
    const rel = attrs.get("rel")?.trim();
    occurrences.push({
      target: href,
      rel: rel && rel.length > 0 ? rel : undefined,
      line: startLine + lineOf(match.index) - 1,
    });
  }
  return occurrences;
}

/**
 * Deduplicated concept-link targets of an OKF-HTML body, first-seen order.
 * The historical view; see `extractHtmlLinkOccurrences` for occurrences.
 */
export function extractHtmlLinks(body: string): string[] {
  const seen = new Set<string>();
  const links: string[] = [];
  for (const occurrence of extractHtmlLinkOccurrences(body)) {
    if (seen.has(occurrence.target)) continue;
    seen.add(occurrence.target);
    links.push(occurrence.target);
  }
  return links;
}

function isHtmlConceptLink(target: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return false; // http:, https:, mailto:, …
  if (target.startsWith("#")) return false; // pure in-page anchor
  const path = target.split("#")[0]!;
  if (/\.(html|md)$/i.test(path)) return true;
  // Extension-less targets are bundle-relative only when /-rooted (rule 6).
  if (!path.startsWith("/")) return false;
  const lastSegment = path.slice(path.lastIndexOf("/") + 1);
  return lastSegment.length > 0 && !lastSegment.includes(".");
}

// --- path fields (§6.2, §6.4) -----------------------------------------------

/** Path fields OKF v0.3 §6.2 defines, with the predicate each edge carries. */
const PATH_FIELDS: ReadonlyArray<{ field: string; kind: string }> = [
  { field: "superseded_by", kind: "superseded_by" },
  { field: "resource", kind: "resource" },
  { field: "computation", kind: "computation" },
  { field: "executor.resource", kind: "executor" },
  { field: "attester.resource", kind: "attester" },
  { field: "sources.resource", kind: "source" },
];

/**
 * Spec-defined path values in a frontmatter mapping, in field order. A value
 * counts only when it names a path: no URI scheme, no whitespace (a scope
 * descriptor is not a path), and either a `/` or a concept-file extension.
 */
export function extractPathFields(data: Record<string, unknown>): PathFieldSeed[] {
  const seeds: PathFieldSeed[] = [];
  const add = (field: string, value: unknown): void => {
    const path = pathValue(value);
    if (path !== undefined) seeds.push({ field, value: path });
  };

  add("superseded_by", data["superseded_by"]);
  add("resource", data["resource"]);
  add("computation", data["computation"]);
  addResourceOf(seeds, "executor.resource", data["executor"]);
  addResourceOf(seeds, "attester.resource", data["attester"]);
  for (const source of listOf(data["sources"])) {
    if (typeof source === "object" && source !== null && !Array.isArray(source)) {
      add("sources.resource", (source as Record<string, unknown>)["resource"]);
    }
  }
  return seeds;
}

function addResourceOf(seeds: PathFieldSeed[], field: string, value: unknown): void {
  if (typeof value === "string") {
    // A bare string stands in for `{ resource: ... }` (§11.2 rule 2).
    const path = pathValue(value);
    if (path !== undefined) seeds.push({ field, value: path });
    return;
  }
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const resource = (value as Record<string, unknown>)["resource"];
    const path = pathValue(resource);
    if (path !== undefined) seeds.push({ field, value: path });
  }
}

function listOf(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined) return [];
  return [value];
}

function pathValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (text.length === 0) return undefined;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return undefined; // absolute URL
  if (text.startsWith("#")) return undefined;
  if (/\s/.test(text)) return undefined; // scope descriptor (§5.1)
  if (!text.includes("/") && !/\.(md|html)$/i.test(text)) return undefined; // an id, not a path
  return text;
}

function kindForField(field: string): string {
  return PATH_FIELDS.find((candidate) => candidate.field === field)?.kind ?? field;
}

// --- typed carriers (OKF v0.3 §12.2: experiment until one form is agreed) ---

/** A predicate plus the properties its carrier supplied. */
export interface TypedCarrier {
  kind?: string | undefined;
  props?: Record<string, unknown> | undefined;
}

const TOKEN_TITLE = /^([A-Za-z][\w-]*):\s*(.*)$/;

/**
 * Read a markdown link title as a predicate carrier.
 *
 * - A title that is one YAML flow mapping (`"{type: depends_on, since: 2024}"`,
 *   the PGM 0.4 carrier) supplies the whole mapping as properties; a
 *   non-empty string `type` is the predicate. A brace-leading title that does
 *   not parse is an ordinary title: the baseline link stays, nothing is
 *   partially recovered.
 * - A `token: context` title (OKF #101) supplies a predicate only when the
 *   token is a known one; otherwise it is an ordinary descriptive title.
 */
export function parseLinkTitle(
  title: string | undefined,
  vocabulary: Vocabulary = defaultVocabulary(),
): TypedCarrier {
  const text = title?.trim() ?? "";
  if (text.length === 0) return {};

  if (text.startsWith("{") && text.endsWith("}")) {
    try {
      const parsed: unknown = parseYaml(text);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const props = parsed as Record<string, unknown>;
        const type = props["type"];
        const kind =
          typeof type === "string" && type.trim().length > 0 ? normalizePredicate(type) : undefined;
        return { kind, props };
      }
    } catch {
      // fall through: an unusable annotation leaves an ordinary link
    }
    return {};
  }

  const token = TOKEN_TITLE.exec(text);
  if (token) {
    const kind = normalizePredicate(token[1]!);
    if (isKnownPredicate(vocabulary, kind)) return { kind, props: { context: token[2] } };
  }
  return {};
}

/** The first known predicate among HTML `rel` tokens, when there is one. */
export function kindFromRel(
  rel: string | undefined,
  vocabulary: Vocabulary = defaultVocabulary(),
): string | undefined {
  if (!rel) return undefined;
  for (const token of rel.split(/\s+/)) {
    const kind = normalizePredicate(token);
    if (isKnownPredicate(vocabulary, kind)) return kind;
  }
  return undefined;
}

/** Frontmatter keys that may carry a list of typed relations. */
export const RELATION_KEYS: readonly string[] = ["relations", "relationships"];

/**
 * Keys that are OKF's own or already read as path fields: never read again
 * as a flat relation, so `resource: /tables/x.md` yields one edge, not two.
 */
/** Frontmatter keys never read as a flat relation (OKF's own and the relation lists). */
export const FRONTMATTER_RESERVED_KEYS: ReadonlySet<string> = new Set([
  "type",
  "title",
  "description",
  "resource",
  "tags",
  "status",
  "stale_after",
  "generated",
  "verified",
  "sources",
  "computation",
  "executor",
  "attester",
  "superseded_by",
  "okf_version",
  "license",
  "name",
  ...RELATION_KEYS,
]);

/**
 * Flat frontmatter keys that name a known predicate and point at concept
 * paths (`depends_on: [/tables/raw.md]`). Only keys the vocabulary declares
 * become edges: an arbitrary key such as `owner: team:data` never does.
 */
export function extractFlatRelations(
  data: Record<string, unknown>,
  vocabulary: Vocabulary = defaultVocabulary(),
): RelationSeed[] {
  const seeds: RelationSeed[] = [];
  for (const [key, value] of Object.entries(data)) {
    if (FRONTMATTER_RESERVED_KEYS.has(key)) continue;
    const kind = normalizePredicate(key);
    if (!isKnownPredicate(vocabulary, kind)) continue;
    for (const item of listOf(value)) {
      if (typeof item !== "string") continue;
      const target = item.trim();
      if (pathValue(target)) seeds.push({ field: key, target, kind });
    }
  }
  return seeds;
}

/** A typed relation read from frontmatter. */
export interface RelationSeed {
  field: string;
  target: string;
  kind?: string | undefined;
  props?: Record<string, unknown> | undefined;
}

const RELATION_TYPE_KEYS: readonly string[] = ["type", "predicate", "rel", "relation"];

/**
 * Typed relations from frontmatter (the `relations:` list of OKF #11, also
 * accepted as `relationships`). Each entry names a `target` and optionally a
 * predicate (`type`, `predicate`, `rel` or `relation`); every other key is
 * kept as a property (`evidence`, `note`, `kind`, …). A bare string entry is
 * JSON when it parses, otherwise an untyped target. Entries without a usable
 * target are ignored; nothing here ever throws.
 */
export function extractRelations(
  data: Record<string, unknown>,
  vocabulary: Vocabulary = defaultVocabulary(),
): RelationSeed[] {
  const seeds: RelationSeed[] = [];
  for (const field of RELATION_KEYS) {
    for (const entry of listOf(data[field])) {
      const seed = readRelationEntry(entry, field, vocabulary);
      if (seed) seeds.push(seed);
    }
  }
  return seeds;
}

function readRelationEntry(
  entry: unknown,
  field: string,
  _vocabulary: Vocabulary,
): RelationSeed | undefined {
  if (typeof entry === "string") {
    const text = entry.trim();
    if (text.startsWith("{") || text.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          return readRelationMapping(parsed as Record<string, unknown>, field);
        }
      } catch {
        // not JSON: an untyped target below
      }
    }
    return pathValue(text) ? { field, target: text } : undefined;
  }
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return undefined;
  return readRelationMapping(entry as Record<string, unknown>, field);
}

function readRelationMapping(
  record: Record<string, unknown>,
  field: string,
): RelationSeed | undefined {
  const rawTarget = record["target"];
  if (typeof rawTarget !== "string") return undefined;
  const target = rawTarget.trim();
  if (target.length === 0) return undefined;

  const props: Record<string, unknown> = {};
  let kind: string | undefined;
  for (const [key, value] of Object.entries(record)) {
    if (key === "target") continue;
    if (kind === undefined && RELATION_TYPE_KEYS.includes(key) && typeof value === "string") {
      const name = value.trim();
      if (name.length > 0) kind = normalizePredicate(name);
    }
    props[key] = value;
  }
  // An unknown predicate keeps its normalized spelling: nothing is dropped.
  return { field, target, kind, props };
}

// --- graph ------------------------------------------------------------------

interface FileFingerprint {
  mtimeMs: number;
  size: number;
}

/**
 * Directed graph over catalog entries, with `{mtimeMs, size}` cache
 * invalidation mirroring CatalogCache: rebuilds re-read only changed files.
 */
export class LinkGraph {
  private nodesByPath = new Map<string, CatalogEntry>();
  private outgoingBySource = new Map<string, LinkEdge[]>();
  private backlinksByTarget = new Map<string, LinkEdge[]>();
  private fingerprints = new Map<string, FileFingerprint>();
  private seedCache = new Map<string, EdgeSeed[]>(); // path -> assertions in file order
  private roots: CatalogRoots | undefined;
  private bundles: BundleMeta[] = [];
  private vocabulary: Vocabulary = defaultVocabulary();
  private existsCache = new Map<string, boolean>();
  private edgeCount = 0;
  private brokenCount = 0;

  /**
   * (Re)build the graph from catalog entries. Files whose fingerprint is
   * unchanged keep their cached extraction.
   */
  async rebuild(entries: CatalogEntry[], opts: BuildGraphOptions = {}): Promise<void> {
    this.nodesByPath = new Map(entries.map((entry) => [entry.path, entry]));
    this.outgoingBySource = new Map();
    this.backlinksByTarget = new Map();
    this.roots = opts.roots;
    this.bundles = opts.bundles ?? [];
    this.vocabulary = opts.vocabulary ?? defaultVocabulary();
    this.existsCache = new Map();
    this.edgeCount = 0;
    this.brokenCount = 0;

    // Drop cache entries for files that vanished.
    const livePaths = new Set(entries.map((entry) => entry.path));
    for (const path of this.seedCache.keys()) {
      if (!livePaths.has(path)) {
        this.seedCache.delete(path);
        this.fingerprints.delete(path);
      }
    }

    const read = opts.read ?? ((path: string) => readFile(path, "utf8"));
    for (const entry of entries) {
      const seeds = await this.seedsFor(entry, read);
      const edges: LinkEdge[] = [];
      for (const seed of seeds) {
        const edge = await this.resolveSeed(entry, seed);
        if (edge) edges.push(edge);
      }
      this.outgoingBySource.set(entry.path, edges);
      for (const edge of edges) {
        this.edgeCount += 1;
        if (edge.broken) this.brokenCount += 1;
        if (edge.entry) {
          const backlinks = this.backlinksByTarget.get(edge.entry.path) ?? [];
          backlinks.push(edge);
          this.backlinksByTarget.set(edge.entry.path, backlinks);
        }
      }
    }
  }

  /** Asserted edges in file order: path fields (frontmatter) first, then body links. */
  private async seedsFor(
    entry: CatalogEntry,
    read: (path: string) => Promise<string>,
  ): Promise<EdgeSeed[]> {
    let fingerprint: FileFingerprint;
    try {
      const info = await stat(entry.path);
      fingerprint = { mtimeMs: info.mtimeMs, size: info.size };
    } catch {
      return [];
    }

    const cached = this.fingerprints.get(entry.path);
    if (
      cached &&
      cached.mtimeMs === fingerprint.mtimeMs &&
      cached.size === fingerprint.size &&
      this.seedCache.has(entry.path)
    ) {
      return this.seedCache.get(entry.path)!;
    }

    let text = "";
    try {
      text = await read(entry.path);
    } catch {
      text = "";
    }

    const html = isHtmlPath(entry.path);
    const parsed = html ? parseHtmlMeta(text) : parseFrontmatter(text);
    const data = parsed.ok ? parsed.data : {};
    const body = parsed.ok ? parsed.body : text;
    const startLine = parsed.ok ? startLineOf(text, body) : 1;

    const seeds: EdgeSeed[] = extractPathFields(data).map((seed) => ({
      carrier: "path-field" as const,
      field: seed.field,
      value: seed.value,
      kind: kindForField(seed.field),
    }));
    for (const relation of extractRelations(data, this.vocabulary)) {
      seeds.push({
        carrier: "frontmatter",
        field: relation.field,
        rawTarget: relation.target,
        kind: relation.kind,
        props: relation.props,
      });
    }
    for (const relation of extractFlatRelations(data, this.vocabulary)) {
      seeds.push({
        carrier: "frontmatter",
        field: relation.field,
        rawTarget: relation.target,
        kind: relation.kind,
        props: relation.props,
      });
    }
    if (html) {
      for (const occurrence of extractHtmlLinkOccurrences(body, startLine)) {
        seeds.push({
          carrier: "html",
          rawTarget: occurrence.target,
          rel: occurrence.rel,
          line: occurrence.line,
        });
      }
    } else {
      for (const occurrence of extractLinkOccurrences(body, startLine)) {
        seeds.push({
          carrier: "link",
          rawTarget: occurrence.target,
          title: occurrence.title,
          line: occurrence.line,
        });
      }
    }

    this.fingerprints.set(entry.path, fingerprint);
    this.seedCache.set(entry.path, seeds);
    return seeds;
  }

  /** Predicate and properties a carrier supplies, and what supplied the predicate. */
  private typingOf(seed: EdgeSeed): TypedCarrier & { kindSource?: KindSource | undefined } {
    switch (seed.carrier) {
      case "link": {
        const parsed = parseLinkTitle(seed.title, this.vocabulary);
        return { ...parsed, kindSource: parsed.kind ? "title" : undefined };
      }
      case "html": {
        const kind = kindFromRel(seed.rel, this.vocabulary);
        return { kind, kindSource: kind ? "rel" : undefined };
      }
      case "frontmatter":
        return { kind: seed.kind, props: seed.props, kindSource: seed.kind ? "entry" : undefined };
      default:
        return {};
    }
  }

  private async resolveSeed(entry: CatalogEntry, seed: EdgeSeed): Promise<LinkEdge | undefined> {
    if (seed.carrier === "path-field") {
      const targetPath = this.resolvePathField(entry, seed.value);
      if (!targetPath) return undefined; // only resolved path fields are edges (§6.4)
      const target = this.nodesByPath.get(targetPath);
      if (!target) return undefined;
      return {
        sourcePath: entry.path,
        rawTarget: seed.value,
        targetPath,
        entry: target,
        broken: false,
        targetState: "resolved",
        carrier: "path-field",
        kind: seed.kind,
        field: seed.field,
      };
    }

    // Carrier-specific provenance and typing.
    const typed = this.typingOf(seed);

    // Relation targets resolve like path references (relative or bundle-root,
    // with extension probes); link targets like links.
    const targetPath =
      seed.carrier === "frontmatter"
        ? this.resolveReference(entry, seed.rawTarget)
        : this.resolveTarget(entry, seed.rawTarget);
    const base = {
      sourcePath: entry.path,
      rawTarget: seed.rawTarget,
      carrier: seed.carrier as EdgeCarrier,
      kind: typed.kind,
      kindSource: typed.kindSource,
      props: typed.props,
      field: seed.carrier === "frontmatter" ? seed.field : undefined,
      title: seed.carrier === "link" ? seed.title : undefined,
      rel: seed.carrier === "html" ? seed.rel : undefined,
      line: seed.carrier === "link" || seed.carrier === "html" ? seed.line : undefined,
    };
    if (targetPath === undefined) {
      return { ...base, broken: true, targetState: "missing" };
    }
    const target = this.nodesByPath.get(targetPath);
    if (target) {
      return { ...base, targetPath, entry: target, broken: false, targetState: "resolved" };
    }
    const targetState = (await this.exists(targetPath)) ? "non-concept" : "missing";
    return { ...base, targetPath, broken: true, targetState };
  }

  private async exists(path: string): Promise<boolean> {
    const cached = this.existsCache.get(path);
    if (cached !== undefined) return cached;
    let present = false;
    try {
      present = (await stat(path)).isFile();
    } catch {
      present = false;
    }
    this.existsCache.set(path, present);
    return present;
  }

  private resolveTarget(entry: CatalogEntry, rawTarget: string): string | undefined {
    const decoded = percentDecode(unwrap(rawTarget.split("#")[0] ?? ""));
    if (decoded.length === 0) return undefined;

    if (decoded.startsWith("/")) {
      // Bundle-relative (§6.1): the entry's own root first, then each
      // configured root of the entry's kind. Prefer the candidate that
      // actually exists in the catalog; otherwise keep the first candidate
      // as a (broken) target path.
      const candidates = this.rootCandidates(entry);
      if (candidates.length === 0) return undefined;
      const attempts = this.probes(candidates, decoded.slice(1));
      for (const attempt of attempts) {
        if (this.nodesByPath.has(attempt)) return attempt;
      }
      return attempts[0];
    }

    // Relative target: resolve against the source file's directory.
    return join(dirname(entry.path), decoded);
  }

  private resolvePathField(entry: CatalogEntry, value: string): string | undefined {
    const candidate = this.resolveReference(entry, value);
    if (!candidate || !this.nodesByPath.has(candidate)) return undefined;
    return candidate;
  }

  /**
   * Resolve a path reference the way §6 resolves links and path fields: a
   * leading `/` from the bundle root, anything else from the file's own
   * directory, with the v0.2 bundle-root fallback for older or unversioned
   * bundles. Returns the candidate that is a catalog concept when there is
   * one, otherwise the first candidate (so a caller can report it as
   * missing or non-concept), or undefined when nothing could be derived.
   */
  private resolveReference(entry: CatalogEntry, value: string): string | undefined {
    const decoded = percentDecode(unwrap(value.split("#")[0] ?? ""));
    if (decoded.length === 0) return undefined;

    if (decoded.startsWith("/")) {
      const attempts = this.probes(this.rootCandidates(entry), decoded.slice(1));
      return attempts.find((attempt) => this.nodesByPath.has(attempt)) ?? attempts[0];
    }

    const fromFile = this.probes([dirname(entry.path)], decoded);
    const fromFileHit = fromFile.find((attempt) => this.nodesByPath.has(attempt));
    if (fromFileHit) return fromFileHit;
    if (this.allowsRootFallback(entry.root)) {
      const fromRoot = this.probes(this.rootCandidates(entry), decoded);
      const fromRootHit = fromRoot.find((attempt) => this.nodesByPath.has(attempt));
      if (fromRootHit) return fromRootHit;
    }
    return fromFile[0];
  }

  private rootCandidates(entry: CatalogEntry): string[] {
    const candidates: string[] = [];
    if (entry.root) candidates.push(entry.root);
    for (const root of this.roots?.[entry.kind as CatalogKind] ?? []) {
      if (!candidates.includes(root)) candidates.push(root);
    }
    return candidates;
  }

  /**
   * Candidate paths for a relative reference under each base: an
   * extension-less name probes `.html` first, then `.md` (OKF-HTML rule 6).
   */
  private probes(bases: string[], relative: string): string[] {
    const attempts: string[] = [];
    for (const base of bases) {
      if (hasExtension(relative)) {
        attempts.push(join(base, relative));
      } else {
        attempts.push(join(base, `${relative}.html`), join(base, `${relative}.md`));
      }
    }
    return attempts;
  }

  private allowsRootFallback(root: string | undefined): boolean {
    if (!root) return true;
    const meta = this.bundles.find((candidate) => candidate.root === root);
    return bundleAllowsRootFallback(meta);
  }

  /** Edges leaving `path`, in source-file order (path fields, then body links). */
  outgoing(path: string): LinkEdge[] {
    return [...(this.outgoingBySource.get(path) ?? [])];
  }

  /** Every edge in the graph. */
  edges(): LinkEdge[] {
    const edges: LinkEdge[] = [];
    for (const list of this.outgoingBySource.values()) edges.push(...list);
    return edges;
  }

  /** The catalog entry at `path`, when the graph was built over it. */
  entryAt(path: string): CatalogEntry | undefined {
    return this.nodesByPath.get(path);
  }

  /** All catalog entries in the graph (for whole-graph views). */
  nodes(): CatalogEntry[] {
    return [...this.nodesByPath.values()];
  }

  /** Edges from other documents into `path`. */
  backlinks(path: string): LinkEdge[] {
    return [...(this.backlinksByTarget.get(path) ?? [])];
  }

  /** Distinct catalog entries connected to `path` in either direction. */
  neighbors(path: string): CatalogEntry[] {
    const seen = new Set<string>([path]);
    const result: CatalogEntry[] = [];
    const push = (connected?: string): void => {
      if (!connected || seen.has(connected)) return;
      seen.add(connected);
      const entry = this.nodesByPath.get(connected);
      if (entry) result.push(entry);
    };
    for (const edge of this.outgoing(path)) push(edge.entry?.path);
    // For backlinks the neighbor is the linking document (the edge source).
    for (const edge of this.backlinks(path)) push(edge.sourcePath);
    return result;
  }

  graphStats(): GraphStats {
    return { nodes: this.nodesByPath.size, edges: this.edgeCount, broken: this.brokenCount };
  }

  /**
   * Bounded Mermaid `flowchart LR` source. Nodes are ranked by degree
   * (highest first, ties broken by path for stable output) and capped at
   * `maxNodes`; only edges between selected nodes are drawn, once per
   * distinct pair. With `typed`, an edge that carries a predicate is drawn
   * as `A -- predicate --> B`; a plain link is always `A --> B`.
   */
  toMermaid(maxNodes: number = 40, opts: { typed?: boolean } = {}): string {
    const degrees = new Map<string, number>();
    for (const path of this.nodesByPath.keys()) degrees.set(path, 0);
    const edges: LinkEdge[] = [];
    for (const list of this.outgoingBySource.values()) edges.push(...list);

    for (const edge of edges) {
      if (edge.entry) {
        degrees.set(edge.entry.path, (degrees.get(edge.entry.path) ?? 0) + 1);
      }
      degrees.set(edge.sourcePath, (degrees.get(edge.sourcePath) ?? 0) + 1);
    }

    const selected = [...degrees.entries()]
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .slice(0, Math.max(0, Math.floor(maxNodes)));
    const lines: string[] = ["flowchart LR"];
    if (selected.length === 0) {
      lines.push("    %% empty graph");
      return lines.join("\n");
    }

    const ids = new Map<string, string>();
    selected.forEach(([path], index) => {
      const id = `n${index}`;
      ids.set(path, id);
      const entry = this.nodesByPath.get(path);
      lines.push(`    ${id}["${mermaidLabel(entry?.name ?? path)}"]`);
    });

    let drawn = 0;
    const drawnPairs = new Set<string>();
    for (const edge of edges) {
      if (drawn >= MERMAID_MAX_EDGES) break;
      const sourceId = ids.get(edge.sourcePath);
      const targetId = edge.entry ? ids.get(edge.entry.path) : undefined;
      if (!sourceId || !targetId) continue;
      const kind = opts.typed ? edge.kind : undefined;
      const pair = `${sourceId}->${targetId}->${kind ?? ""}`;
      if (drawnPairs.has(pair)) continue;
      drawnPairs.add(pair);
      lines.push(
        kind
          ? `    ${sourceId} -- ${mermaidLabel(kind)} --> ${targetId}`
          : `    ${sourceId} --> ${targetId}`,
      );
      drawn += 1;
    }
    if (drawn === 0) lines.push("    %% no edges within selected nodes");
    return lines.join("\n");
  }
}

const MERMAID_MAX_EDGES = 120;

function mermaidLabel(label: string): string {
  return label.replace(/["\\]/g, " ").trim() || "unnamed";
}

function percentDecode(value: string): string {
  if (!value.includes("%")) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value; // malformed escape: keep as written
  }
}

function hasExtension(relative: string): boolean {
  const lastSegment = relative.slice(relative.lastIndexOf("/") + 1);
  const dot = lastSegment.lastIndexOf(".");
  return dot > 0 && dot < lastSegment.length - 1;
}

/** Convenience factory: build a fully-populated graph in one call. */
export async function buildLinkGraph(
  entries: CatalogEntry[],
  opts: BuildGraphOptions = {},
): Promise<LinkGraph> {
  const graph = new LinkGraph();
  await graph.rebuild(entries, opts);
  return graph;
}
