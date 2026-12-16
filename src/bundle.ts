/**
 * OKF v0.3 §8.1 bundle metadata: the frontmatter of a bundle-root
 * `index.md` (or, under the OKF-HTML v0.1 profile, the `okf:` metas of a
 * root `index.html`). The reserved file is never a concept (§3.1), so it is
 * skipped by the catalog scan; this reader gives the bundle a voice without
 * indexing it.
 *
 * In okf-god every scan root is a bundle root (`CatalogEntry.root`), so the
 * metadata is read once per root. `okf_version` decides which compatibility
 * fallbacks apply (§12): the v0.2 bundle-root path fallback is allowed for
 * bundles that declare 0.2 or earlier, or no version at all (§6.2, §12.1).
 *
 * Never throws: a missing, unreadable, or frontmatter-less index yields
 * `undefined`.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readString } from "./catalog.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { parseHtmlMeta } from "./htmlmeta.ts";

/** Metadata of one bundle root (OKF v0.3 §8.1). */
export interface BundleMeta {
  /** Bundle root directory (the scan root). */
  root: string;
  /** The reserved file the metadata was read from. */
  path: string;
  /** `okf_version`, as written. */
  okfVersion?: string | undefined;
  /** Display name for the bundle. */
  title?: string | undefined;
  /** One sentence about the bundle's scope, written for routing. */
  description?: string | undefined;
  /** SPDX expression or a path to a license file. */
  license?: string | undefined;
  /** The complete frontmatter mapping, extension keys included (§4.1). */
  data: Record<string, unknown>;
}

export interface BundleMetaOptions {
  /** File reader override (defaults to fs.readFile); useful for tests. */
  read?: ((path: string) => Promise<string>) | undefined;
}

const OKF_META_TAG = /<meta\b[^>]*\bname\s*=\s*(?:"okf:|'okf:|okf:)/i;

/**
 * Read bundle metadata from `<root>/index.md`, else `<root>/index.html`.
 * Returns undefined when neither exists, the file cannot be read, or the
 * index carries no frontmatter (a plain directory listing).
 */
export async function readBundleMeta(
  root: string,
  opts: BundleMetaOptions = {},
): Promise<BundleMeta | undefined> {
  const read = opts.read ?? ((path: string) => readFile(path, "utf8"));

  for (const fileName of ["index.md", "index.html"]) {
    const path = join(root, fileName);
    let raw: string;
    let data: Record<string, unknown>;
    try {
      raw = await read(path);
    } catch {
      continue; // this candidate is missing or unreadable: try the next one
    }

    if (fileName === "index.md") {
      const parsed = parseFrontmatter(raw);
      if (!parsed.ok) return undefined;
      data = parsed.data;
      if (Object.keys(data).length === 0) return undefined; // listing, no frontmatter
    } else {
      // OKF-HTML: only an index that actually carries okf: metas is metadata.
      if (!OKF_META_TAG.test(raw)) return undefined;
      const parsed = parseHtmlMeta(raw);
      data = parsed.ok ? parsed.data : {};
    }

    return {
      root,
      path,
      okfVersion: readVersion(data["okf_version"]),
      title: readString(data["title"]),
      description: readString(data["description"]),
      license: readString(data["license"]),
      data,
    };
  }
  return undefined;
}

/** Bundle metadata for every existing root, in root order, skips roots without an index. */
export async function readBundleMetaAll(
  roots: readonly string[],
  opts: BundleMetaOptions = {},
): Promise<BundleMeta[]> {
  const result: BundleMeta[] = [];
  for (const root of roots) {
    const meta = await readBundleMeta(root, opts);
    if (meta) result.push(meta);
  }
  return result;
}

/**
 * `okf_version` is a quoted string (§8.1); a bare YAML scalar such as `0.3`
 * arrives as a number, so numbers are accepted and stringified. Producers
 * SHOULD quote; consumers must not stumble over the unquoted form.
 */
function readVersion(value: unknown): string | undefined {
  const text = readString(value) ?? (typeof value === "number" ? String(value) : undefined);
  return text;
}

const VERSION_SHAPE = /^(\d+)\.(\d+)$/;

/**
 * True when `version` parses as `<major>.<minor>` and is not lower than
 * `floor`. An absent or unusable version is never "at least" anything, so
 * callers pair this with the fallback rule in `bundleAllowsRootFallback`.
 */
export function versionAtLeast(version: string | undefined, floor: string): boolean {
  const parsed = VERSION_SHAPE.exec((version ?? "").trim());
  const wanted = VERSION_SHAPE.exec(floor);
  if (!parsed || !wanted) return false;
  const major = Number(parsed[1]);
  const minor = Number(parsed[2]);
  const floorMajor = Number(wanted[1]);
  const floorMinor = Number(wanted[2]);
  if (major !== floorMajor) return major > floorMajor;
  return minor >= floorMinor;
}

/**
 * OKF v0.3 §6.2 / §12.1: a path value without a leading `/` that does not
 * resolve from its own file MAY be retried from the bundle root when the
 * bundle declares `okf_version` 0.2 or earlier, or declares no version.
 */
export function bundleAllowsRootFallback(
  meta: Pick<BundleMeta, "okfVersion"> | undefined,
): boolean {
  if (!meta?.okfVersion) return true;
  return !versionAtLeast(meta.okfVersion, "0.3");
}
