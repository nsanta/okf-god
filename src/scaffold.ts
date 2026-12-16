/**
 * Scaffold a concept from the live bundle: the "contract" half of
 * documentation generation.
 *
 * okf-god does not write documentation; it knows the bundle (types in use,
 * section tree, naming, format, provenance rules), so it can propose where a
 * new concept goes and emit a skeleton that already satisfies the contract:
 *
 * - a path in an existing section of a doc root, with a slug from the title,
 *   never a reserved name, never a name that would be shadowed by an existing
 *   concept (the catalog keeps the first of two same-named concepts);
 * - a type taken explicitly, else from the section's neighbours, else from the
 *   root, else `Reference`;
 * - Markdown, the canonical OKF format (v0.3); OKF-HTML only when asked for,
 *   as the per-document exception the profile defines;
 * - frontmatter with honest provenance only: `status: draft`,
 *   `generated: { by, at }` and no `verified`; the body is a placeholder for
 *   the author, plus links to concepts that exist, written relative to the
 *   file so they render everywhere;
 * - a skeleton shaped by the type (Markdown only): an `Edge Type` draft
 *   declares `from: []` and `to: []` (the vocabulary's "any type"), a `Class`
 *   draft its synonyms; every other type gets the generic skeleton;
 * - suggested typed links, printed with the proposal and never written: the
 *   declared predicates the type may emit, the concepts a search for the
 *   title finds, and the targets the same-type siblings reach through typed
 *   links;
 * - `links` entries that name a predicate, rendered as PGM link titles (or
 *   an HTML `rel`); one the vocabulary forbids for the type refuses the call.
 *
 * The skeleton invents nothing: what was not provided is omitted, not guessed.
 */
import { join, relative } from "node:path";
import type { BundleMeta } from "./bundle.ts";
import { RESERVED_FILENAMES, type CatalogEntry, type CatalogRoots } from "./catalog.ts";
import { searchEntries } from "./search.ts";
import { truncate } from "./sections.ts";
import {
  CLASS_CONCEPT,
  EDGE_TYPE_CONCEPT,
  normalizePredicate,
  type PredicateDef,
  type Vocabulary,
} from "./vocabulary.ts";

export type ScaffoldFormat = "md" | "html";

export type TypeSource = "explicit" | "section-majority" | "root-majority" | "default";

export interface ScaffoldRequest {
  /** Display title; also the source of the slug when `name` is omitted. */
  title: string;
  /** OKF type; omit to follow the neighbours. */
  type?: string | undefined;
  /** Directory inside the root, POSIX-separated (for example `runbooks`); omit for the root. */
  section?: string | undefined;
  /** Doc root to place the concept in; omit for the root with the most concepts. */
  root?: string | undefined;
  /** File name without extension; omit to derive it from the title. */
  name?: string | undefined;
  /** Markdown by default; OKF-HTML on request, as a per-document exception. */
  format?: ScaffoldFormat | undefined;
  description?: string | undefined;
  tags?: string[] | undefined;
  /** `generated.by` actor, for example `pi/<model>`; the caller supplies its own. */
  actor?: string | undefined;
  /** `generated.at` instant; the current time by default. */
  now?: Date | undefined;
  /** Suggested typed links to print: a finite number ≥ 0 (its floor), 5 by default, 0 for none. */
  suggest?: number | undefined;
}

export interface ScaffoldProposal {
  root: string;
  /** Root-relative directory, "" at the root. */
  section: string;
  name: string;
  /** Absolute path the concept would have. */
  path: string;
  format: ScaffoldFormat;
  type: string;
  typeSource: TypeSource;
  title: string;
  /** Non-blocking notes, for example a case-only twin. */
  warnings: string[];
}

export interface ScaffoldFailure {
  error: string;
  /** Free names to consider, when the failure is a collision. */
  suggestions?: string[];
}

export type ScaffoldResult = ScaffoldProposal | ScaffoldFailure;

/** A concept to link from the new document; `href` is already relative to it. */
export interface ScaffoldLink {
  entry: CatalogEntry;
  href: string;
  /** Normalized predicate the link carries, as a PGM title or an HTML `rel`; absent for a plain link. */
  predicate?: string;
}

/** The type a concept gets when neither the request nor the bundle suggests one. */
export const DEFAULT_TYPE = "Reference";

/** Suggested links printed when the request names no `suggest`. */
export const DEFAULT_SUGGEST = 5;

const BODY_PLACEHOLDER = [
  "<!-- One to three paragraphs: what the concept is, its grain or scope, how people use it,",
  "     and its caveats. Write only what a source supports; list the sources in `sources`. -->",
];

const EDGE_TYPE_GUIDE = [
  "<!-- `from` and `to` are the OKF types a concept may have for this predicate to leave it or arrive at",
  "     it; `[]` means any type. `inverse_of` names the predicate that goes the other way, when one is declared. -->",
];

const CLASS_GUIDE = [
  "<!-- The class's other names, one per line, each mirrored in the frontmatter `tags` so search finds it. -->",
];

/** Kebab-case slug: ASCII, lowercase, punctuation and whitespace folded to `-`. */
export function slugify(title: string): string {
  return title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function inScope(entries: readonly CatalogEntry[], root: string, section: string): CatalogEntry[] {
  return entries.filter((entry) => entry.root === root && (entry.section ?? "") === section);
}

function majorityType(entries: readonly CatalogEntry[]): string | undefined {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const type = entry.okfType?.trim();
    if (type) counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  let best: string | undefined;
  let bestCount = 0;
  for (const [type, count] of counts) {
    if (
      count > bestCount ||
      (count === bestCount && best !== undefined && type.localeCompare(best) < 0)
    ) {
      best = type;
      bestCount = count;
    }
  }
  return best;
}

/** A schema concept (`type: Edge Type` or `type: Class`), matched trimmed and lowercased; never a suggested target. */
export function isSchemaConcept(entry: CatalogEntry): boolean {
  const type = entry.okfType?.trim().toLowerCase();
  return type === EDGE_TYPE_CONCEPT || type === CLASS_CONCEPT;
}

/**
 * The concepts a new one sits beside and may take after: the same root and
 * section, typed like the proposal (trimmed, case-insensitive).
 */
export function sameTypeSiblings(
  entries: readonly CatalogEntry[],
  proposal: ScaffoldProposal,
): CatalogEntry[] {
  const type = proposal.type.trim().toLowerCase();
  return entries.filter(
    (entry) =>
      entry.root === proposal.root &&
      (entry.section ?? "") === proposal.section &&
      entry.okfType?.trim().toLowerCase() === type,
  );
}

/** What the suggestion ranking needs of the link graph: the edges leaving a path. */
export interface OutgoingView {
  outgoing(
    path: string,
  ): readonly { kind?: string | undefined; entry?: CatalogEntry | undefined }[];
}

/**
 * The typed edges leaving a proposal's same-type siblings, as the ranking
 * takes them: one per edge that carries a predicate and reaches a concept.
 * The graph is read through `outgoing` alone, so nothing here is built.
 */
export function siblingEdgesOf(
  entries: readonly CatalogEntry[],
  proposal: ScaffoldProposal,
  graph: OutgoingView,
): SiblingEdge[] {
  const edges: SiblingEdge[] = [];
  for (const sibling of sameTypeSiblings(entries, proposal)) {
    for (const edge of graph.outgoing(sibling.path)) {
      if (edge.kind && edge.entry)
        edges.push({ sibling, predicate: edge.kind, target: edge.entry });
    }
  }
  return edges;
}

function isReserved(name: string): boolean {
  const lower = name.toLowerCase();
  return RESERVED_FILENAMES.has(`${lower}.md`) || RESERVED_FILENAMES.has(`${lower}.html`);
}

/**
 * Decide where a new concept goes and what it is called. Returns a failure
 * (never throws) for an unknown root, a path trick in `section`, a reserved or
 * colliding name, or a title that yields no file name.
 */
export function proposeScaffold(
  entries: readonly CatalogEntry[],
  roots: CatalogRoots,
  _bundles: readonly BundleMeta[],
  request: ScaffoldRequest,
): ScaffoldResult {
  const docRoots = roots.doc ?? [];
  let root = request.root?.trim();
  if (root) {
    if (!docRoots.includes(root)) {
      return {
        error: `Root "${root}" is not one of the cataloged doc roots: ${docRoots.join(", ") || "(none)"}.`,
      };
    }
  } else {
    const bySize = [...docRoots].sort(
      (a, b) =>
        entries.filter((e) => e.root === b).length - entries.filter((e) => e.root === a).length,
    );
    root = bySize[0];
    if (!root) return { error: "No doc root is configured; pass root explicitly." };
  }

  const rawSection = request.section?.trim() ?? "";
  const segments = rawSection.split(/[\\/]/).filter((segment) => segment.length > 0);
  if (
    rawSection.length > 0 &&
    (/^[/\\]/.test(rawSection) ||
      /^[A-Za-z]:/.test(rawSection) ||
      segments.some((segment) => segment === ".." || segment === "."))
  ) {
    return {
      error: `Section "${request.section}" must be a relative directory path inside the root, for example "runbooks" or "guides/deploy".`,
    };
  }
  const section = segments.join("/");

  let name = request.name?.trim() ?? "";
  if (name.length === 0) name = slugify(request.title);
  if (name.length === 0) {
    return { error: `The title "${request.title}" yields no file name; pass name explicitly.` };
  }
  if (/[\\/]/.test(name) || name.startsWith(".") || /^[A-Za-z]:/.test(name)) {
    return {
      error: `Name "${name}" must be a single file name without directories or a leading dot.`,
    };
  }
  if (isReserved(name)) {
    return {
      error: `"${name}" is a reserved OKF file name (index, log) at any level of a bundle.`,
    };
  }

  const siblings = inScope(entries, root, section);
  const exact = siblings.filter((entry) => entry.name === name);
  if (exact.length > 0) {
    const taken = new Set(siblings.map((entry) => entry.name.toLowerCase()));
    const suggestions = [`${name}-2`, `${name}-notes`, `${name}-alt`].filter(
      (candidate) => !taken.has(candidate.toLowerCase()),
    );
    return {
      error: `A concept named "${name}" already exists in ${relative(root, join(root, section)) || "(root)"}: ${exact
        .map((entry) => relative(root, entry.path))
        .join(", ")}.`,
      suggestions,
    };
  }
  const warnings: string[] = [];
  const twin = siblings.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
  if (twin) {
    warnings.push(
      `"${name}" differs from "${twin.name}" only in case; OKF v0.3 §6 asks producers not to make two paths that differ only in case.`,
    );
  }

  let type = request.type?.trim();
  let typeSource: TypeSource = "explicit";
  if (!type) {
    type = majorityType(siblings) ?? "";
    typeSource = "section-majority";
  }
  if (!type) {
    type = majorityType(entries.filter((entry) => entry.root === root)) ?? "";
    typeSource = "root-majority";
  }
  if (!type) {
    type = DEFAULT_TYPE;
    typeSource = "default";
  }

  const format: ScaffoldFormat = request.format ?? "md";
  const path = join(root, ...segments, `${name}.${format}`);
  return {
    root,
    section,
    name,
    path,
    format,
    type,
    typeSource,
    title: request.title.trim(),
    warnings,
  };
}

/** RFC 3339 UTC instant without fractional seconds. */
function rfc3339(instant: Date): string {
  return instant.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function yamlString(text: string): string {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function yamlScalar(text: string): string {
  return /^[A-Za-z0-9_][A-Za-z0-9 _./-]*$/.test(text) && !/^(true|false|null|~|yes|no)$/i.test(text)
    ? text
    : yamlString(text);
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/"/g, "&quot;");
}

function meta(name: string, content: string): string {
  return `<meta name="okf:${name}" content="${escapeAttr(content)}">`;
}

/** A predicate inside a `{type: …}` link title: bare for a plain word YAML reads as a string, else single-quoted. */
function linkTitleScalar(predicate: string): string {
  return /^[A-Za-z_-][A-Za-z0-9_-]*$/.test(predicate) && !/^(true|false|null|~)$/i.test(predicate)
    ? predicate
    : `'${predicate.replace(/'/g, "''")}'`;
}

/** The skeleton a type renders: `Edge Type` and `Class` have their own, matched trimmed and lowercased. */
export type SkeletonKind = "generic" | "edge-type" | "class";

export function skeletonKind(type: string): SkeletonKind {
  const lower = type.trim().toLowerCase();
  if (lower === EDGE_TYPE_CONCEPT) return "edge-type";
  if (lower === CLASS_CONCEPT) return "class";
  return "generic";
}

function linkSuffix(entry: CatalogEntry): string {
  return entry.description ? ` — ${entry.description}` : "";
}

/**
 * Render the skeleton. Markdown per OKF v0.3, or OKF-HTML v0.1 with `okf:`
 * metas, a `<title>` and a semantic body: no script, style, or controls, so
 * the document stays a concept and not an artifact. In Markdown, an `Edge
 * Type` draft declares `from: []` and `to: []` under a section that says what
 * they mean, and a `Class` draft a section for its synonyms; each starts with
 * a visible `description: ""` slot. OKF-HTML keeps the generic skeleton.
 */
export function renderScaffold(
  proposal: ScaffoldProposal,
  request: ScaffoldRequest,
  links: readonly ScaffoldLink[],
): string {
  const at = rfc3339(request.now ?? new Date());
  const actor = request.actor?.trim() || "pi/unknown";

  if (proposal.format === "md") {
    const kind = skeletonKind(proposal.type);
    const description = request.description?.trim();
    const frontmatter = [
      "---",
      `type: ${yamlScalar(proposal.type)}`,
      `title: ${yamlString(proposal.title)}`,
    ];
    if (description) frontmatter.push(`description: ${yamlString(description)}`);
    else if (kind !== "generic") frontmatter.push('description: ""');
    if (kind === "edge-type") frontmatter.push("from: []", "to: []");
    if (request.tags && request.tags.length > 0) {
      frontmatter.push(`tags: [${request.tags.map((tag) => yamlScalar(tag.trim())).join(", ")}]`);
    }
    frontmatter.push(
      "status: draft",
      `generated: { by: ${yamlString(actor)}, at: ${yamlString(at)} }`,
      "---",
    );
    const related = links.map(
      (link) =>
        `- [${link.entry.title ?? link.entry.name}](${link.href}${link.predicate ? ` "{type: ${linkTitleScalar(link.predicate)}}"` : ""})${linkSuffix(link.entry)}`,
    );
    return [
      ...frontmatter,
      "",
      `# ${proposal.title}`,
      "",
      ...BODY_PLACEHOLDER,
      "",
      ...(kind === "edge-type"
        ? ["## Allowed from / to / inverse", "", ...EDGE_TYPE_GUIDE, ""]
        : []),
      ...(kind === "class" ? ["## Synonyms (tags)", "", ...CLASS_GUIDE, ""] : []),
      "## Related",
      "",
      ...related,
      "",
    ].join("\n");
  }

  const head = [
    '<meta charset="utf-8">',
    `<title>${escapeHtml(proposal.title)}</title>`,
    meta("type", proposal.type),
  ];
  if (request.description?.trim()) head.push(meta("description", request.description.trim()));
  for (const tag of request.tags ?? []) {
    if (tag.trim()) head.push(meta("tags", tag.trim()));
  }
  head.push(meta("status", "draft"), meta("generated.by", actor), meta("generated.at", at));
  const items = links.map((link) => {
    const rel = link.predicate ? ` rel="${escapeAttr(link.predicate)}"` : "";
    return `<li><a href="${escapeAttr(link.href)}"${rel}>${escapeHtml(link.entry.title ?? link.entry.name)}${escapeHtml(linkSuffix(link.entry))}</a></li>`;
  });
  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    ...head,
    "</head>",
    "<body>",
    `<h1>${escapeHtml(proposal.title)}</h1>`,
    "",
    ...BODY_PLACEHOLDER,
    "",
    "<h2>Related</h2>",
    ...(items.length > 0 ? ["<ul>", ...items, "</ul>"] : ["<!-- no related concepts yet -->"]),
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

// --- predicated links -------------------------------------------------------

/** A `links` entry the catalog resolved: the concept, its href, and the target and predicate as the request gave them. */
export interface NamedLink {
  entry: CatalogEntry;
  href: string;
  /** The target as the request wrote it. */
  target: string;
  /** The predicate as the request gave it; anything but a string counts as none. */
  predicate?: unknown;
}

/** The links to render, or the refusal that names the first entry the vocabulary forbids. */
export type SettledLinks =
  | { ok: true; links: ScaffoldLink[]; warnings: string[] }
  | { ok: false; error: string };

/**
 * True when a concept of `type` may emit a known predicate: a declared `from`
 * is a closed list, compared exact after trim as the diagnostics compare it,
 * and an empty one is any type.
 */
export function mayEmit(predicate: PredicateDef, type: string): boolean {
  return !predicate.from?.length || predicate.from.includes(type.trim());
}

/**
 * Settle each resolved link's predicate against the vocabulary for a proposal.
 * A known predicate the type may not emit refuses the call (the first
 * offending entry decides); a known one passes without a word; an unknown one
 * is kept under its normalized spelling with a warning (OKF §11: nothing is
 * rejected for a name the vocabulary does not know). A Markdown link title
 * carries no double quote, so such a predicate is dropped with a warning and
 * the link is rendered plain.
 */
export function settleLinks(
  links: readonly NamedLink[],
  proposal: ScaffoldProposal,
  vocabulary: Vocabulary,
): SettledLinks {
  const warnings: string[] = [];
  const settled: ScaffoldLink[] = [];
  for (const link of links) {
    const name = typeof link.predicate === "string" ? normalizePredicate(link.predicate) : "";
    const plain: ScaffoldLink = { entry: link.entry, href: link.href };
    if (name.length === 0) {
      settled.push(plain);
      continue;
    }
    const declared = vocabulary.predicates.get(name);
    if (declared && !mayEmit(declared, proposal.type)) {
      return {
        ok: false,
        error: `Refusing to scaffold: links entry "${link.target}" names predicate "${link.predicate}", which leaves only concepts of type ${(declared.from ?? []).join(", ")}; this concept is a ${proposal.type}.`,
      };
    }
    if (proposal.format === "md" && name.includes('"')) {
      warnings.push(
        `links entry "${link.target}" names predicate "${link.predicate}", which cannot be written as a link title; linked without one.`,
      );
      settled.push(plain);
      continue;
    }
    if (!declared) {
      warnings.push(
        `links entry "${link.target}" names predicate "${link.predicate}", which nothing declares; linked as ${name}.`,
      );
    }
    settled.push({ ...plain, predicate: name });
  }
  return { ok: true, links: settled, warnings };
}

// --- suggested typed links --------------------------------------------------

/** A typed edge leaving a same-type sibling, as the link graph read it. */
export interface SiblingEdge {
  sibling: CatalogEntry;
  /** The edge's predicate, as the graph names it. */
  predicate: string;
  target: CatalogEntry;
}

/** One suggestion: a predicate, the concept it would point at, and why that concept. */
export interface SuggestedLink {
  predicate: string;
  target: CatalogEntry;
  /** The search hit's score, when the target is one. */
  score?: number;
  /** How many distinct same-type siblings reach the target, when any do. */
  siblings?: number;
}

/** A suggestion as `details` carries it; `target` is the `kind/name` form `links` accepts. */
export interface SuggestedLinkDetails {
  predicate: string;
  target: string;
  path: string;
  score?: number;
  siblings?: number;
}

export interface SuggestionSet {
  /** The declared predicates the type may emit: the allowed list's first two tiers. */
  declared: PredicateDef[];
  /** At most `suggest` suggestions, best first. */
  links: SuggestedLink[];
}

/** How many suggestions a request asks for: a finite number ≥ 0 by its floor, else the default. */
export function suggestionCount(suggest: number | undefined): number {
  return typeof suggest === "number" && Number.isFinite(suggest) && suggest >= 0
    ? Math.floor(suggest)
    : DEFAULT_SUGGEST;
}

/** Predicates a draft never suggests: it replaces nothing and is replaced by nothing. */
const UNSUGGESTED: ReadonlySet<string> = new Set(["superseded_by", "supersedes"]);

/**
 * The predicates a concept of `type` may emit, in tiers, each in the
 * vocabulary's declaration order: those declared with a `from` naming the
 * type, those declared for any type, then `related_to`, the other starter
 * relations and the spec predicates. Never empty.
 */
export function allowedPredicates(vocabulary: Vocabulary, type: string): PredicateDef[] {
  const all = [...vocabulary.predicates.values()];
  const declared = all.filter((predicate) => predicate.source === "declared");
  const builtIn = all.filter(
    (predicate) => predicate.source !== "declared" && !UNSUGGESTED.has(predicate.name),
  );
  return [
    ...declared.filter(
      (predicate) => (predicate.from?.length ?? 0) > 0 && mayEmit(predicate, type),
    ),
    ...declared.filter((predicate) => !predicate.from?.length),
    ...builtIn.filter((predicate) => predicate.name === "related_to"),
    ...builtIn.filter(
      (predicate) => predicate.source === "okf-god" && predicate.name !== "related_to",
    ),
    ...builtIn.filter((predicate) => predicate.source === "okf-v0.3"),
  ];
}

/**
 * The suggested typed links for a proposal, at most `suggest`, best first:
 * the targets the same-type siblings reach through an allowed predicate (the
 * most-reached first, then by search score, then in catalog order), then the
 * search hits for the title and the description that no sibling reached, in
 * ranking order. A schema concept is never a target, and a sibling edge under
 * a predicate the type may not emit is ignored, never re-labelled. A sibling
 * target takes the allowed predicate the most siblings use to reach it, a
 * search hit the first allowed one.
 */
export function suggestLinks(
  vocabulary: Vocabulary,
  entries: readonly CatalogEntry[],
  proposal: ScaffoldProposal,
  description: string | undefined,
  siblingEdges: readonly SiblingEdge[],
  suggest: number,
): SuggestionSet {
  const allowed = allowedPredicates(vocabulary, proposal.type);
  const allowedNames = new Set(allowed.map((predicate) => predicate.name));
  const order = new Map(entries.map((entry, index) => [entry.path, index]));
  const hits = new Map(
    searchEntries(
      entries.filter((entry) => !isSchemaConcept(entry)),
      [proposal.title, description?.trim()].filter(Boolean).join(" "),
      { limit: suggest },
    ).map((hit) => [hit.entry.path, hit]),
  );

  // The targets the siblings reach: per target, the distinct siblings and the predicates they use.
  const reached = new Map<
    string,
    { target: CatalogEntry; siblings: Set<CatalogEntry>; uses: Map<string, Set<CatalogEntry>> }
  >();
  for (const { sibling, predicate, target } of siblingEdges) {
    if (!allowedNames.has(predicate) || isSchemaConcept(target)) continue;
    const group = reached.get(target.path) ?? { target, siblings: new Set(), uses: new Map() };
    group.siblings.add(sibling);
    const users = group.uses.get(predicate) ?? new Set();
    users.add(sibling);
    group.uses.set(predicate, users);
    reached.set(target.path, group);
  }
  const scoreOf = (path: string): number => hits.get(path)?.score ?? 0;
  const siblingTargets = [...reached.values()]
    .sort(
      (a, b) =>
        b.siblings.size - a.siblings.size ||
        scoreOf(b.target.path) - scoreOf(a.target.path) ||
        order.get(a.target.path)! - order.get(b.target.path)!,
    )
    .map((group) => {
      // The allowed predicate the most siblings use to reach the target; ties go to the earlier allowed.
      const predicate = allowed.reduce((best, candidate) =>
        (group.uses.get(candidate.name)?.size ?? 0) > (group.uses.get(best.name)?.size ?? 0)
          ? candidate
          : best,
      );
      const link: SuggestedLink = {
        predicate: predicate.name,
        target: group.target,
        siblings: group.siblings.size,
      };
      const hit = hits.get(group.target.path);
      if (hit) link.score = hit.score;
      return link;
    });
  const searchHits = [...hits.values()]
    .filter((hit) => !reached.has(hit.entry.path))
    .map((hit): SuggestedLink => ({
      predicate: allowed[0]!.name,
      target: hit.entry,
      score: hit.score,
    }));
  return {
    declared: allowed.filter((predicate) => predicate.source === "declared"),
    links: [...siblingTargets, ...searchHits].slice(0, suggest),
  };
}

/** One suggestion line: `<n>. <predicate> → <kind>/<name> (<score, siblings>) — <description cut to 100 characters>`. */
export function suggestionLine(index: number, link: SuggestedLink): string {
  const tail = [
    link.score !== undefined ? `score ${link.score.toFixed(1)}` : undefined,
    link.siblings !== undefined
      ? `${link.siblings} sibling${link.siblings === 1 ? "" : "s"}`
      : undefined,
  ]
    .filter((part): part is string => part !== undefined)
    .join(" · ");
  const description = link.target.description ? ` — ${truncate(link.target.description, 100)}` : "";
  return `${index + 1}. ${link.predicate} → ${link.target.kind}/${link.target.name} (${tail})${description}`;
}

/** The suggestion block as the result prints it: the declared predicates the type may emit, then one line per suggestion. */
export function suggestionBlock(set: SuggestionSet, type: string): string[] {
  const predicates =
    set.declared.length > 0
      ? [
          `Predicates a ${type} may emit: ${set.declared
            .map((predicate) => `${predicate.name} (${predicate.description})`)
            .join(", ")}`,
        ]
      : [];
  if (set.links.length === 0) {
    return [
      ...predicates,
      "Suggested links (0): no concept matched the title or description, and no same-type sibling here carries a typed link.",
    ];
  }
  return [
    ...predicates,
    `Suggested links (${set.links.length}; printed, not written):`,
    ...set.links.map((link, index) => suggestionLine(index, link)),
  ];
}

/** A suggestion in the shape `details.suggestedLinks` carries. */
export function suggestedLinkDetails(link: SuggestedLink): SuggestedLinkDetails {
  const details: SuggestedLinkDetails = {
    predicate: link.predicate,
    target: `${link.target.kind}/${link.target.name}`,
    path: link.target.path,
  };
  if (link.score !== undefined) details.score = link.score;
  if (link.siblings !== undefined) details.siblings = link.siblings;
  return details;
}
