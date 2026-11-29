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
 * - a format that follows the scope (the majority format, HTML on a tie or an
 *   empty scope, as the OKF-HTML profile defaults);
 * - frontmatter with honest provenance only: `status: draft`,
 *   `generated: { by, at }` and no `verified`; the body is a placeholder for
 *   the author, plus links to concepts that exist, written relative to the
 *   file so they render everywhere.
 *
 * The skeleton invents nothing: what was not provided is omitted, not guessed.
 */
import { join, relative } from "node:path";
import type { BundleMeta } from "./bundle.ts";
import { RESERVED_FILENAMES, type CatalogEntry, type CatalogRoots } from "./catalog.ts";
import { isHtmlPath } from "./htmlmeta.ts";

export type ScaffoldFormat = "md" | "html";

export type TypeSource = "explicit" | "section-majority" | "root-majority" | "default";

export interface ScaffoldRequest {
  /** Display title; also the source of the slug when `name` is omitted. */
  title: string;
  /** OKF type; omit to follow the neighbours. */
  type?: string;
  /** Directory inside the root, POSIX-separated (for example `runbooks`); omit for the root. */
  section?: string;
  /** Doc root to place the concept in; omit for the root with the most concepts. */
  root?: string;
  /** File name without extension; omit to derive it from the title. */
  name?: string;
  /** `auto` follows the scope (default). */
  format?: "auto" | ScaffoldFormat;
  description?: string;
  tags?: string[];
  /** `generated.by` actor, for example `pi/<model>`; the caller supplies its own. */
  actor?: string;
  /** `generated.at` instant; the current time by default. */
  now?: Date;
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
}

/** The type a concept gets when neither the request nor the bundle suggests one. */
export const DEFAULT_TYPE = "Reference";

const BODY_PLACEHOLDER = [
  "<!-- One to three paragraphs: what the concept is, its grain or scope, how people use it,",
  "     and its caveats. Write only what a source supports; list the sources in `sources`. -->",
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

/**
 * The format to follow: the one most concepts of the section use; when the
 * section has none, the root's; when the root has none either, the
 * OKF-HTML profile default (HTML).
 */
export function majorityFormat(
  entries: readonly CatalogEntry[],
  root: string,
  section?: string,
): ScaffoldFormat {
  return countFormat(entries.filter((entry) => entry.root === root && (section === undefined || (entry.section ?? "") === section)))
    ?? countFormat(entries.filter((entry) => entry.root === root))
    ?? "html";
}

/** The majority format of a non-empty set, or undefined when it is empty. */
function countFormat(entries: readonly CatalogEntry[]): ScaffoldFormat | undefined {
  let markdown = 0;
  let html = 0;
  for (const entry of entries) {
    if (isHtmlPath(entry.path)) html += 1;
    else markdown += 1;
  }
  if (markdown === 0 && html === 0) return undefined;
  return html > markdown ? "html" : "md";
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
    if (count > bestCount || (count === bestCount && best !== undefined && type.localeCompare(best) < 0)) {
      best = type;
      bestCount = count;
    }
  }
  return best;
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
      (a, b) => entries.filter((e) => e.root === b).length - entries.filter((e) => e.root === a).length,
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
    return { error: `Name "${name}" must be a single file name without directories or a leading dot.` };
  }
  if (isReserved(name)) {
    return { error: `"${name}" is a reserved OKF file name (index, log) at any level of a bundle.` };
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

  const format: ScaffoldFormat =
    request.format && request.format !== "auto" ? request.format : majorityFormat(entries, root, section);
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

function linkSuffix(entry: CatalogEntry): string {
  return entry.description ? ` — ${entry.description}` : "";
}

/**
 * Render the skeleton. Markdown per OKF v0.3, or OKF-HTML v0.1 with `okf:`
 * metas, a `<title>` and a semantic body: no script, style, or controls, so
 * the document stays a concept and not an artifact.
 */
export function renderScaffold(
  proposal: ScaffoldProposal,
  request: ScaffoldRequest,
  links: readonly ScaffoldLink[],
): string {
  const at = rfc3339(request.now ?? new Date());
  const actor = request.actor?.trim() || "pi/unknown";

  if (proposal.format === "md") {
    const frontmatter = ["---", `type: ${yamlScalar(proposal.type)}`, `title: ${yamlString(proposal.title)}`];
    if (request.description?.trim()) frontmatter.push(`description: ${yamlString(request.description.trim())}`);
    if (request.tags && request.tags.length > 0) {
      frontmatter.push(`tags: [${request.tags.map((tag) => yamlScalar(tag.trim())).join(", ")}]`);
    }
    frontmatter.push("status: draft", `generated: { by: ${yamlString(actor)}, at: ${yamlString(at)} }`, "---");
    const related = links.map(
      (link) => `- [${link.entry.title ?? link.entry.name}](${link.href})${linkSuffix(link.entry)}`,
    );
    return [
      ...frontmatter,
      "",
      `# ${proposal.title}`,
      "",
      ...BODY_PLACEHOLDER,
      "",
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
  const items = links.map(
    (link) =>
      `<li><a href="${escapeAttr(link.href)}">${escapeHtml(link.entry.title ?? link.entry.name)}${escapeHtml(linkSuffix(link.entry))}</a></li>`,
  );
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
