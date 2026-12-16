/**
 * The gate a draft passes through before it enters the bundle.
 *
 * okf-god does not write documentation; it reads a draft the way it will
 * read it once cataloged and reports what would be wrong with it, as advice:
 * nothing here modifies a file and nothing is rejected. The findings are the
 * contract okf-god already enforces when reading, applied before the fact:
 *
 * - the one required field (`type`), parseable frontmatter, reserved names;
 * - honest provenance the way v0.3 reads it: `generated.by` with
 *   `generated.at`, RFC 3339 instants, `verified` entries that carry `by`
 *   and `at`, and a generator that does not verify its own content;
 * - lifecycle values a consumer can trust: the status vocabulary, a parseable
 *   `stale_after`, `superseded_by` that resolves and is used with
 *   `status: deprecated`;
 * - links that resolve, typed carriers read against the vocabulary;
 * - a name the catalog will not shadow or confuse with another path.
 *
 * Severity: `error` means the file is not a concept or would not be indexed
 * as one; `warning` means a consumer will misread it; `info` is advice.
 */
import { stat } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import type { BundleMeta } from "./bundle.ts";
import {
  readMap,
  readString,
  RESERVED_FILENAMES,
  type CatalogEntry,
  type CatalogRoots,
} from "./catalog.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import {
  FRONTMATTER_RESERVED_KEYS,
  extractHtmlLinkOccurrences,
  extractLinkOccurrences,
  extractRelations,
  parseLinkTitle,
} from "./graph.ts";
import { isHtmlPath, parseHtmlMeta } from "./htmlmeta.ts";
import { MAX_DOC_BYTES, readTextBounded } from "./limits.ts";
import { replacementFor } from "./policy.ts";
import { normalizeStatus, normalizeVerifiedList, parseInstant } from "./trust.ts";
import {
  defaultVocabulary,
  isKnownPredicate,
  normalizePredicate,
  type Vocabulary,
} from "./vocabulary.ts";

export type Severity = "error" | "warning" | "info";

export interface Finding {
  severity: Severity;
  code: string;
  message: string;
  /** 1-based line in the file, when the finding can be located. */
  line?: number;
}

export interface CheckOptions {
  /** The catalog as scanned today; the draft may or may not be in it. */
  entries: readonly CatalogEntry[];
  roots?: CatalogRoots;
  bundles?: readonly BundleMeta[];
  vocabulary?: Vocabulary;
  /** File reader override (defaults to a capped UTF-8 read, `readTextBounded`). */
  read?: (path: string) => Promise<string>;
  now?: Date;
}

const STATUSES: ReadonlySet<string> = new Set(["stable", "draft", "deprecated"]);
const TOKEN_TITLE = /^([A-Za-z][\w-]*):\s*(.*)$/;

type TargetState = "resolved" | "non-concept" | "missing";

/** Read a draft and report what a consumer would trip over. Never throws. */
export async function checkDocument(path: string, opts: CheckOptions): Promise<Finding[]> {
  let truncatedBySize = false;
  const read =
    opts.read ??
    (async (file: string): Promise<string> => {
      const bounded = await readTextBounded(file);
      truncatedBySize = bounded.truncated;
      return bounded.text;
    });
  let raw: string;
  try {
    raw = await read(path);
  } catch (error) {
    return [
      {
        severity: "error",
        code: "unreadable",
        message: `Cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`,
      },
    ];
  }

  const html = isHtmlPath(path);
  const parsed = html ? parseHtmlMeta(raw) : parseFrontmatter(raw);
  const ok = parsed.ok;
  const data = ok ? parsed.data : {};
  const body = ok ? parsed.body : raw;
  const vocabulary = opts.vocabulary ?? defaultVocabulary();
  const now = opts.now ?? new Date();
  const findings: Finding[] = [];
  const add = (severity: Severity, code: string, message: string, line?: number): void => {
    findings.push(
      line === undefined ? { severity, code, message } : { severity, code, message, line },
    );
  };
  if (truncatedBySize) {
    add(
      "warning",
      "oversize-file",
      `The file is larger than ${MAX_DOC_BYTES} bytes; only its first ${raw.length} characters were checked.`,
    );
  }
  const lineOf = (key: string): number | undefined =>
    lineOfKey(raw, html, key, newlinesBefore(raw, body));

  // Identity.
  const file = basename(path);
  if (RESERVED_FILENAMES.has(file)) {
    add(
      "error",
      "reserved-filename",
      `"${file}" is a reserved OKF file name (§3.1); it is never indexed as a concept.`,
    );
  }
  if (!html && !ok) {
    add(
      "error",
      "frontmatter-missing",
      "No YAML frontmatter block: a concept starts with `---`, its fields, then `---`.",
      1,
    );
  }
  const type = readString(data["type"]);
  if (!type) {
    add(
      "error",
      "type-required",
      "`type` is the one required field of an OKF concept (§4.1): a short descriptive name the bundle already uses, or a new one.",
      lineOf("type"),
    );
  }
  if (!readString(data["description"])) {
    add(
      "info",
      "description-missing",
      "No `description`: one sentence that index files, search and previews show (§4.1 recommended).",
      lineOf("description"),
    );
  }

  // Provenance.
  const generated = readMap(data["generated"]);
  const generatedBy = readString(generated?.["by"] ?? data["generated.by"]);
  const generatedAtRaw = generated?.["at"] ?? data["generated.at"];
  const generatedAt =
    readString(generatedAtRaw) ??
    (typeof generatedAtRaw === "number" ? String(generatedAtRaw) : undefined);
  if (generatedAt && !generatedBy) {
    add(
      "warning",
      "generated-by-missing",
      "`generated.at` is set but `generated.by` is not; §5.2 requires the actor that produced the content, for example `pi/<model>`.",
      lineOf("generated"),
    );
  } else if (generatedBy && !generatedAt) {
    add(
      "warning",
      "generated-at-missing",
      "`generated.by` is set but `generated.at` is not; §5.2 wants the instant of the last meaningful change.",
      lineOf("generated"),
    );
  } else if (!generatedBy && !generatedAt) {
    add(
      "info",
      "generated-absent",
      'No `generated`: record who wrote the concept and when (§5.2), for example `generated: { by: "pi/<model>", at: "2026-11-28T15:00:00Z" }`.',
    );
  }
  if (generatedAt && !parseInstant(generatedAt)) {
    add(
      "warning",
      "generated-at-malformed",
      `"${generatedAt}" is not an RFC 3339 instant with an offset; the trust-tier currency check reads it as absent.`,
      lineOf("generated"),
    );
  }

  let invalidVerified = 0;
  let selfVerified = false;
  for (const event of normalizeVerifiedList(data["verified"])) {
    const record = readMap(event);
    const by = readString(record?.["by"]);
    const at = record?.["at"];
    if (!by || !parseInstant(at)) invalidVerified += 1;
    if (by && generatedBy && by === generatedBy) selfVerified = true;
  }
  if (invalidVerified > 0) {
    add(
      "warning",
      "verified-entry-invalid",
      `${invalidVerified} verified entr${invalidVerified === 1 ? "y lacks" : "ies lack"} a usable \`by\` or \`at\`; §5.2 requires both, with an RFC 3339 instant.`,
      lineOf("verified"),
    );
  }
  if (selfVerified) {
    add(
      "warning",
      "self-verification",
      `"${generatedBy}" wrote the concept and also appears in \`verified\`; a generator must not verify its own content (okf-generate rule 4).`,
      lineOf("verified"),
    );
  }

  // Lifecycle.
  const statusRaw = data["status"];
  if (typeof statusRaw === "string" && statusRaw.trim() && !STATUSES.has(statusRaw.trim())) {
    add(
      "warning",
      "status-unknown",
      `"${statusRaw.trim()}" is not in the status vocabulary (stable, draft, deprecated); okf-god and other v0.3 consumers treat the concept as not current.`,
      lineOf("status"),
    );
  }
  const staleAfter = readString(data["stale_after"]);
  if (staleAfter) {
    const instant = parseInstant(staleAfter);
    if (!instant) {
      add(
        "warning",
        "stale-after-malformed",
        `"${staleAfter}" is not an RFC 3339 instant; v0.3 §5.5 says a consumer must not treat an unparseable value as fresh.`,
        lineOf("stale_after"),
      );
    } else if (now.getTime() >= instant.getTime()) {
      add(
        "info",
        "stale",
        `stale_after (${staleAfter}) has passed: the content needs a check, it is not declared false.`,
        lineOf("stale_after"),
      );
    }
  }
  const supersededBy = readString(data["superseded_by"]);
  const docRoots = opts.roots?.doc ?? [];
  const root = docRootFor(path, docRoots);
  if (supersededBy) {
    const replacement = replacementFor(
      { kind: "doc", name: "", description: "", tags: [], path, root, supersededBy },
      opts.entries,
    );
    if (!replacement?.resolved) {
      add(
        "warning",
        "superseded-by-unresolved",
        `"${supersededBy}" does not resolve to a cataloged concept (§6.2: \`/\` from the bundle root, else from this file).`,
        lineOf("superseded_by"),
      );
    }
    if (normalizeStatus(statusRaw) !== "deprecated") {
      add(
        "warning",
        "superseded-by-without-deprecated",
        "`superseded_by` has a meaning only with `status: deprecated` (§5.4).",
        lineOf("superseded_by"),
      );
    }
  }

  // Names, as the catalog will see them.
  if (root) {
    const name = html
      ? (readString(data["name"]) ?? file.replace(/\.html$/i, ""))
      : file.replace(/\.md$/i, "");
    const shadow = opts.entries.find(
      (entry) =>
        entry.kind === "doc" &&
        entry.name === name &&
        isHtmlPath(entry.path) === html &&
        entry.path !== path,
    );
    if (shadow) {
      add(
        "warning",
        "name-shadowed",
        `Another concept is already named "${name}" (${displayPath(shadow.path)}); the catalog keeps the first one, so this file would not be listed or found by name. Rename one of them.`,
      );
    }
    const twin = opts.entries.find(
      (entry) =>
        entry.kind === "doc" &&
        entry.path !== path &&
        entry.name !== name &&
        entry.name.toLowerCase() === name.toLowerCase(),
    );
    if (twin) {
      add(
        "warning",
        "name-case-collision",
        `"${name}" differs from "${twin.name}" only in case; §6: paths are case-sensitive and producers should not differ only by case.`,
      );
    }
  }

  // Typed carriers and links.
  const unknownPredicates = new Set<string>();
  const catalogPaths = new Set(opts.entries.map((entry) => entry.path));
  for (const seed of extractRelations(data, vocabulary)) {
    if (seed.kind && !isKnownPredicate(vocabulary, seed.kind)) unknownPredicates.add(seed.kind);
    const state = (await resolveTarget(seed.target, path, root, docRoots, catalogPaths)).state;
    if (state !== "resolved") {
      add(
        "warning",
        "relation-target-unresolved",
        `"${seed.target}" (${seed.kind ?? "relation"}) does not resolve to a cataloged concept.`,
        lineOf("relations"),
      );
    }
  }
  for (const [key, value] of Object.entries(data)) {
    if (FRONTMATTER_RESERVED_KEYS.has(key) || !looksPathValued(value)) continue;
    const kind = normalizePredicate(key);
    if (!isKnownPredicate(vocabulary, kind)) unknownPredicates.add(kind);
  }

  const occurrences = html ? extractHtmlLinkOccurrences(body) : extractLinkOccurrences(body);
  const broken = new Map<string, number>();
  const nonConcept = new Set<string>();
  for (const occurrence of occurrences) {
    const state = (await resolveTarget(occurrence.target, path, root, docRoots, catalogPaths))
      .state;
    if (state === "missing")
      broken.set(occurrence.target, newlinesBefore(raw, body) + occurrence.line);
    else if (state === "non-concept") nonConcept.add(occurrence.target);
    // Markdown titles carry predicates (HTML `rel` tokens count only when known, as in the graph).
    const title = "title" in occurrence ? occurrence.title : undefined;
    const typed = parseLinkTitle(title, vocabulary);
    if (typed.kind && !isKnownPredicate(vocabulary, typed.kind)) unknownPredicates.add(typed.kind);
    else if (title) {
      // A `token: context` title naming an undeclared predicate stays an
      // ordinary title in the graph; the author meant a predicate.
      const token = TOKEN_TITLE.exec(title.trim());
      if (token && !isKnownPredicate(vocabulary, normalizePredicate(token[1]!))) {
        unknownPredicates.add(normalizePredicate(token[1]!));
      }
    }
  }
  if (nonConcept.size > 0) {
    add(
      "info",
      "link-non-concept",
      `${nonConcept.size} link(s) point at files that exist but are not cataloged concepts: ${[...nonConcept].sort().join(", ")}.`,
    );
  }
  if (broken.size > 0) {
    const first = [...broken.values()].sort((a, b) => a - b)[0]!;
    add(
      "warning",
      "link-broken",
      `${broken.size} link(s) do not resolve: ${[...broken.keys()].sort().join(", ")}.`,
      first,
    );
  }
  if (unknownPredicates.size > 0) {
    add(
      "warning",
      "predicate-unknown",
      `Predicate(s) nothing declares: ${[...unknownPredicates].sort().join(", ")}. Declare them with an Edge Type concept, or use a starter predicate.`,
    );
  }

  return findings;
}

/** Render findings for a person; "OK" when there is nothing to report. */
export function describeFindings(path: string, findings: readonly Finding[]): string {
  if (findings.length === 0) return `OK: no findings for ${path}.`;
  const count = (severity: Severity): number =>
    findings.filter((f) => f.severity === severity).length;
  const order: Severity[] = ["error", "warning", "info"];
  const lines = [
    `${path}: ${count("error")} error(s), ${count("warning")} warning(s), ${count("info")} info(s)`,
  ];
  for (const severity of order) {
    for (const finding of findings) {
      if (finding.severity !== severity) continue;
      lines.push(
        `- [${severity}] ${finding.code}${finding.line ? ` (line ${finding.line})` : ""}: ${finding.message}`,
      );
    }
  }
  return lines.join("\n");
}

// --- helpers -----------------------------------------------------------------

function newlinesBefore(raw: string, body: string): number {
  let head = "";
  if (raw.endsWith(body)) head = raw.slice(0, raw.length - body.length);
  else {
    const at = raw.indexOf(body);
    head = at > 0 ? raw.slice(0, at) : "";
  }
  let newlines = 0;
  for (let i = 0; i < head.length; i++) {
    if (head.charCodeAt(i) === 10) newlines += 1;
  }
  return newlines;
}

function lineOfKey(
  raw: string,
  html: boolean,
  key: string,
  frontmatterLines: number,
): number | undefined {
  const lines = raw.split("\n");
  const needle = html ? `name="okf:${key}"` : `${key}:`;
  const limit = html ? lines.length : frontmatterLines;
  for (let i = 0; i < limit; i++) {
    const line = lines[i] ?? "";
    if (html ? line.includes(needle) : line.startsWith(needle)) return i + 1;
  }
  return undefined;
}

function hasExtension(name: string): boolean {
  const lastSegment = name.slice(name.lastIndexOf("/") + 1);
  const dot = lastSegment.lastIndexOf(".");
  return dot > 0 && dot < lastSegment.length - 1;
}

function probes(base: string, name: string): string[] {
  return hasExtension(name)
    ? [join(base, name)]
    : [join(base, `${name}.html`), join(base, `${name}.md`)];
}

async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Resolve a target the way §6 does for a link in `path`; catalog first, then disk. */
async function resolveTarget(
  raw: string,
  path: string,
  root: string | undefined,
  docRoots: readonly string[],
  catalogPaths: ReadonlySet<string>,
): Promise<{ path: string; state: TargetState }> {
  const decoded = raw.split("#")[0]!.trim();
  if (!decoded) return { path: raw, state: "missing" };
  const bundleRelative = decoded.startsWith("/");
  const bases = bundleRelative
    ? [...new Set([root, ...docRoots].filter((b): b is string => !!b))]
    : [dirname(path)];
  const name = bundleRelative ? decoded.slice(1) : decoded;
  const candidates = bases.flatMap((base) => probes(base, name));
  const known = candidates.find((candidate) => catalogPaths.has(candidate));
  if (known) return { path: known, state: "resolved" };
  for (const candidate of candidates) {
    if (await exists(candidate)) return { path: candidate, state: "non-concept" };
  }
  return { path: candidates[0] ?? decoded, state: "missing" };
}

function docRootFor(path: string, docRoots: readonly string[]): string | undefined {
  let best: string | undefined;
  for (const root of docRoots) {
    if (path.startsWith(root.endsWith("/") ? root : `${root}/`)) {
      if (!best || root.length > best.length) best = root;
    }
  }
  return best;
}

function looksPathValued(value: unknown): boolean {
  const items = Array.isArray(value) ? value : [value];
  return items.some(
    (item) =>
      typeof item === "string" &&
      (/^\s*(\/|\.\/|\.\.\/)/.test(item) || /\.(md|html)\s*$/i.test(item)),
  );
}

function displayPath(path: string): string {
  const rel = relative(process.cwd(), path);
  return rel.length > 0 && !rel.startsWith("..") ? rel : path;
}
