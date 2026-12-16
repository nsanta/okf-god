/**
 * Lifecycle policy read from OKF v0.3 §5.4: which concepts are current,
 * and what replaces a retired one.
 *
 * - `isCurrent`: `stable` and `draft` are current; `deprecated` and any
 *   status outside the vocabulary are kept as written but are not current.
 * - `replacementFor`: follow `superseded_by` (a path field, §6.2) to the
 *   replacing concept. The pointer is meaningful with `status: deprecated`
 *   and is honoured whenever it is declared; "exclusion follows
 *   affirmation", so nothing here removes a concept, it only names its
 *   successor for the caller to decide.
 */
import { dirname, join } from "node:path";
import type { CatalogEntry } from "./catalog.ts";

export { isCurrent, isCurrentStatus } from "./trust.ts";

export interface Replacement {
  /** The declared `superseded_by` value, as written. */
  declared: string;
  /** True when the target is a cataloged concept. */
  resolved: boolean;
  /** The replacing concept, when resolved. */
  entry?: CatalogEntry | undefined;
}

/**
 * Resolve a concept's declared replacement against the catalog, without a
 * graph build: a leading `/` resolves from the concept's bundle root, any
 * other value from the concept's own directory (§6). An extension-less
 * value probes `.html` first, then `.md` (OKF-HTML rule 6). Returns
 * undefined when nothing is declared.
 */
export function replacementFor(
  entry: CatalogEntry,
  entries: readonly CatalogEntry[],
): Replacement | undefined {
  const declared = entry.supersededBy?.trim();
  if (!declared) return undefined;

  const bundleRelative = declared.startsWith("/");
  const base = bundleRelative ? entry.root : dirname(entry.path);
  const relative = bundleRelative ? declared.slice(1) : declared;
  const target = join(base ?? dirname(entry.path), relative);
  const candidates = [target];
  if (!hasExtension(relative)) {
    candidates.unshift(`${target}.html`);
    candidates.push(`${target}.md`);
  }
  const found = candidates
    .map((candidate) => entries.find((candidate2) => candidate2.path === candidate))
    .find((candidate) => candidate !== undefined);
  return { declared, resolved: found !== undefined, entry: found };
}

function hasExtension(relative: string): boolean {
  const lastSegment = relative.slice(relative.lastIndexOf("/") + 1);
  const dot = lastSegment.lastIndexOf(".");
  return dot > 0 && dot < lastSegment.length - 1;
}
