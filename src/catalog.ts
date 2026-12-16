import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { parseFrontmatter } from "./frontmatter.ts";
import { extractHtmlHeadings, isHtmlPath, parseHtmlMeta } from "./htmlmeta.ts";
import { MAX_DOC_BYTES } from "./limits.ts";
import { deriveTrustTier, isStale, normalizeStatus } from "./trust.ts";

/** Catalog resource kinds. */
export type CatalogKind = "skill" | "doc" | "agent";

export const CATALOG_KINDS: readonly CatalogKind[] = ["skill", "doc", "agent"];

/**
 * One indexed resource. Only frontmatter is retained at scan time (never
 * bodies), beside the file's character length and, for OKF-HTML, its
 * headings. `status`/`trustTier` are populated by `scanCatalog` but typed
 * optional so hand-built entries (tests, tooling) stay valid.
 */
export interface CatalogEntry {
  kind: CatalogKind;
  name: string;
  title?: string | undefined;
  description: string;
  tags: string[];
  status?: string | undefined;
  path: string;
  /** Directory path (POSIX-separated) relative to the scan root; undefined at the root. */
  section?: string | undefined;
  /** OKF §4.1 consumer-defined concept type (`type`). */
  okfType?: string | undefined;
  /** OKF §4.1 canonical URI of the underlying asset (`resource`). */
  resource?: string | undefined;
  /** OKF §5.5 absolute staleness instant (`stale_after`, ISO 8601 string). */
  staleAfter?: string | undefined;
  /** OKF §5.2 content generation instant (`generated.at`). */
  generatedAt?: string | undefined;
  /** OKF §5.3 trust tier derived from `verified` (current events only, v0.3). */
  trustTier?: TrustTier | undefined;
  /** OKF v0.3 §5.4 path to the concept that replaces this one (meaningful with `status: deprecated`). */
  supersededBy?: string | undefined;
  /** OKF-HTML only: h1–h6 text in document order (duplicates kept); markdown entries are undefined. */
  headings?: string[] | undefined;
  /**
   * Character length of the whole file as the scan read it (the usage ledger's
   * counterfactual for a native or bash read). Set by `scanCatalog` only: a
   * hand-built entry has none, and a read of it books nothing.
   */
  rawChars?: number | undefined;
  /** Root the entry was scanned from (used for bundle-relative link resolution). */
  root?: string | undefined;
}

export type TrustTier = "unverified" | "machine-confirmed" | "human-reviewed";

/** Path segments never scanned, plus OKF §3.1 / OKF-HTML rule 5 reserved filenames. */
export const EXCLUDED_SEGMENTS = new Set(["node_modules", "99-archive"]);
export const RESERVED_FILENAMES = new Set(["index.md", "log.md", "index.html", "log.html"]);

export interface CatalogCacheStat {
  mtimeMs: number;
  size: number;
}

/**
 * Scan cache keyed by absolute file path. An entry is reused only while the
 * file's `{mtimeMs, size}` fingerprint is unchanged.
 */
export class CatalogCache {
  private readonly entries = new Map<string, { stat: CatalogCacheStat; entry: CatalogEntry }>();

  peek(path: string): CatalogCacheStat | undefined {
    return this.entries.get(path)?.stat;
  }

  get(path: string, current: CatalogCacheStat): CatalogEntry | undefined {
    const hit = this.entries.get(path);
    if (!hit) return undefined;
    if (hit.stat.mtimeMs !== current.mtimeMs || hit.stat.size !== current.size) return undefined;
    return hit.entry;
  }

  set(path: string, current: CatalogCacheStat, entry: CatalogEntry): void {
    this.entries.set(path, { stat: current, entry });
  }
}

export interface ScanOptions {
  /** Reuse parsed frontmatter for files whose mtime/size are unchanged. */
  cache?: CatalogCache | undefined;
  /** Extra path segments to skip below the roots (from okf.json `exclude`). */
  exclude?: string[] | undefined;
}

export type CatalogRoots = Record<CatalogKind, string[]>;

/**
 * Walk each root recursively and index skills, docs, and agents from
 * frontmatter only. Never throws for individual files: unreadable or
 * frontmatter-less files yield minimal entries or are skipped, per OKF §11.
 */
export async function scanCatalog(
  roots: CatalogRoots,
  opts: ScanOptions = {},
): Promise<CatalogEntry[]> {
  const entries: CatalogEntry[] = [];
  // `${kind}:${name}:${format}` — same-name duplicates across roots dedupe per
  // format, while a slug collision across extensions (pi.md + pi.html) keeps
  // both entries (OKF-HTML rule 9).
  const seen = new Set<string>();

  for (const kind of CATALOG_KINDS) {
    for (const root of roots[kind] ?? []) {
      const files = await walkRoot(root, kind, opts.exclude);
      for (const file of files) {
        const entry = await indexFile(kind, root, file, opts.cache);
        if (!entry) continue;
        const key = `${entry.kind}:${entry.name}:${isHtmlPath(entry.path) ? "html" : "md"}`;
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push(entry);
      }
    }
  }

  return entries;
}

/** Skill roots use the OpenCode convention: a skill is a `<dir>/SKILL.md` file. */
const SKILL_FILE = "SKILL.md";

async function walkRoot(root: string, kind: CatalogKind, exclude?: string[]): Promise<string[]> {
  const files: string[] = [];
  const excludeSet = new Set(exclude ?? []);
  await walk(root, kind, files, excludeSet);
  return files;
}

async function walk(
  dir: string,
  kind: CatalogKind,
  out: string[],
  exclude: Set<string>,
): Promise<void> {
  let dirents;
  try {
    dirents = await readdir(dir, { withFileTypes: true });
  } catch {
    return; // missing or unreadable root: skipped silently
  }

  for (const dirent of dirents) {
    const full = join(dir, dirent.name);
    if (dirent.isDirectory()) {
      if (
        dirent.name.startsWith(".") ||
        EXCLUDED_SEGMENTS.has(dirent.name) ||
        exclude.has(dirent.name)
      ) {
        continue;
      }
      await walk(full, kind, out, exclude);
      continue;
    }
    if (!dirent.isFile()) continue;
    // OKF-HTML v0.1: .html documents index alongside .md (rules 5, 7, 8).
    if (!dirent.name.toLowerCase().endsWith(".md") && !isHtmlPath(dirent.name)) continue;
    if (RESERVED_FILENAMES.has(dirent.name)) continue; // §3.1 / rule 5 navigational files
    if (kind === "skill" && dirent.name !== SKILL_FILE) continue; // skills stay Markdown (rule 8)
    out.push(full);
  }
}

async function indexFile(
  kind: CatalogKind,
  root: string,
  path: string,
  cache?: CatalogCache,
): Promise<CatalogEntry | undefined> {
  let currentStat: CatalogCacheStat;
  try {
    const info = await stat(path);
    if (info.size > MAX_DOC_BYTES) return undefined; // oversize documents are never indexed or read
    currentStat = { mtimeMs: info.mtimeMs, size: info.size };
  } catch {
    return undefined;
  }

  if (cache) {
    const cached = cache.get(path, currentStat);
    if (cached) return cached;
  }

  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return undefined;
  }

  const parsed = isHtmlPath(path) ? parseHtmlMeta(raw) : parseFrontmatter(raw);
  const data = parsed.ok ? parsed.data : {};
  const relToRoot = relative(root, path);
  const section = parentSection(relToRoot);

  const entry = buildEntry(kind, path, root, section, data);
  entry.rawChars = raw.length;
  if (isHtmlPath(path)) {
    entry.headings = extractHtmlHeadings(parsed.ok ? parsed.body : "");
  }
  cache?.set(path, currentStat, entry);
  return entry;
}

export function buildEntry(
  kind: CatalogKind,
  path: string,
  root: string,
  section: string | undefined,
  data: Record<string, unknown>,
): CatalogEntry {
  const fileName = path.split(sep).pop() ?? path;
  const baseName = fileName.replace(/\.(md|html)$/i, "");

  let name: string;
  if (isHtmlPath(fileName)) {
    // OKF-HTML rule 8: html entries are named by the filename slug unless an
    // explicit okf:name meta exists.
    name = readString(data["name"]) ?? baseName;
  } else if (kind === "skill") {
    // skill: frontmatter `name`, else the directory name (degenerate
    // root-level SKILL.md: the root's basename).
    const fmName = readString(data["name"]);
    const dirName = section
      ? section.split("/").pop()!
      : (root.split(sep).filter(Boolean).pop() ?? baseName);
    name = fmName ?? dirName;
  } else if (kind === "agent") {
    // agent: frontmatter `name`, else the filename
    name = readString(data["name"]) ?? baseName;
  } else {
    // doc: the filename slug
    name = baseName;
  }

  const generated = readMap(data["generated"]);
  // Markdown nests `generated: { at: ... }`; OKF-HTML stores the dotted key
  // as a meta name (`okf:generated.at`, rule 1). Each format reads its own
  // spelling; the other stays untouched.
  const generatedAt = isHtmlPath(fileName)
    ? (readString(data["generated.at"]) ?? readString(generated?.["at"]))
    : readString(generated?.["at"]);
  return {
    kind,
    name,
    title: readString(data["title"]),
    description: readString(data["description"]) ?? "",
    tags: readTags(data["tags"]),
    status: normalizeStatus(data["status"]),
    path,
    section,
    okfType: readString(data["type"]),
    resource: readString(data["resource"]),
    staleAfter: readString(data["stale_after"]),
    generatedAt,
    // v0.3 §5.3: only verifications at or after generated.at count.
    trustTier: deriveTrustTier(data["verified"], generatedAt),
    supersededBy: readString(data["superseded_by"]),
    root,
  };
}

/** Directory portion of a root-relative path in POSIX form, minus the filename. */
function parentSection(relPath: string): string | undefined {
  const posix = relPath.split(sep).join("/");
  const idx = posix.lastIndexOf("/");
  if (idx === -1) return undefined;
  return posix.slice(0, idx);
}

export function readString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function readMap(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/**
 * Read a list-valued frontmatter field. v0.3 §11.2 rule 2: a single item
 * is accepted as a list with one item (a scalar `tags` value is one tag);
 * the scalar is never split at commas.
 */
export function readTags(value: unknown): string[] {
  const items = Array.isArray(value) ? value : [value];
  const tags: string[] = [];
  for (const item of items) {
    if (item === null || item === undefined) continue;
    if (typeof item !== "string" && typeof item !== "number") continue;
    const trimmed = String(item).trim();
    if (trimmed.length > 0) tags.push(trimmed);
  }
  return tags;
}

/** Staleness convenience so consumers share one OKF reading. */
export function entryIsStale(entry: CatalogEntry, now: Date = new Date()): boolean {
  return isStale(entry.staleAfter, now);
}
