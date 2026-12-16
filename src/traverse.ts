/**
 * Graph traversal over a built `LinkGraph`, in memory.
 *
 * - `neighborhood`: what is reachable from a concept within a hop budget,
 *   optionally only through one predicate, in one direction, only current
 *   concepts, only some OKF types.
 * - `shortestPaths`: the minimal chains between two concepts.
 * - `impact`: what points at a concept, transitively: the reverse closure
 *   over links and predicates, the "who breaks if this changes" view.
 * - `treeAround`: the directory hierarchy around a concept, which is the
 *   only parent/child structure OKF defines (§2): siblings in the same
 *   section, the parent section, the subsections below.
 *
 * Predicate matching follows the vocabulary's direction rules: a predicate
 * is followed in its canonical direction, and an edge carrying a predicate
 * declared as its inverse (A `supersedes` B is B `superseded_by` A) is the
 * same fact seen from the other end, so it is traversed in the opposite
 * direction. A non-current concept (deprecated, or an unknown status) is
 * still traversed *through*; it only drops out of the results unless
 * `current` is false. Nothing here throws.
 */
import type { CatalogEntry } from "./catalog.ts";
import type { LinkEdge, LinkGraph } from "./graph.ts";
import { isCurrent } from "./trust.ts";
import {
  defaultVocabulary,
  inversePredicates,
  normalizePredicate,
  type Vocabulary,
} from "./vocabulary.ts";

export type Direction = "out" | "in" | "both";

/** Upper hop budget: three hops keeps every answer bounded and reviewable. */
export const MAX_DEPTH = 3;
export const DEFAULT_MAX_RESULTS = 20;

/** `via: "link"` selects plain, untyped links. */
export const UNTYPED_LINKS = "link";

export interface TraverseOptions {
  /** Predicate name; `"link"` for untyped links only; undefined for every edge. */
  via?: string | undefined;
  /** Which edges to follow (default both). */
  direction?: Direction | undefined;
  /** Hops, 1–3 (default 1). */
  depth?: number | undefined;
  /** Keep only current concepts in the results (default true). */
  current?: boolean | undefined;
  /** Keep only concepts whose OKF `type` is listed. */
  types?: string[] | undefined;
  /** Maximum results (default 20). */
  max?: number | undefined;
  vocabulary?: Vocabulary | undefined;
}

/** A concept reached by traversal, with the hop count and the edge that reached it. */
export interface Reach {
  entry: CatalogEntry;
  depth: number;
  edge: LinkEdge;
}

interface Step {
  entry: CatalogEntry;
  edge: LinkEdge;
}

function clampDepth(value: number | undefined): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MAX_DEPTH, Math.max(1, Math.floor(value!)));
}

/** Does an edge of predicate `kind` on the given side of a concept satisfy the filter? */
function matches(kind: string | undefined, side: "out" | "in", opts: TraverseOptions): boolean {
  const via = opts.via?.trim();
  const direction = opts.direction ?? "both";
  const wantOut = direction !== "in";
  const wantIn = direction !== "out";
  if (side === "out" ? !wantOut : !wantIn) return false;
  if (!via) return true;
  if (via === UNTYPED_LINKS) return kind === undefined;

  const predicate = normalizePredicate(via);
  if (kind === predicate) return side === "out" ? wantOut : wantIn;
  const vocabulary = opts.vocabulary ?? defaultVocabulary();
  if (kind && inversePredicates(vocabulary, predicate).includes(kind)) {
    // The same fact from the other end: the direction is reversed.
    return side === "out" ? wantIn : wantOut;
  }
  return false;
}

/** Concepts one hop away from `path` through edges that satisfy the filter. */
function steps(graph: LinkGraph, path: string, opts: TraverseOptions): Step[] {
  const result: Step[] = [];
  for (const edge of graph.outgoing(path)) {
    if (edge.entry && matches(edge.kind, "out", opts)) result.push({ entry: edge.entry, edge });
  }
  for (const edge of graph.backlinks(path)) {
    const source = graph.entryAt(edge.sourcePath);
    if (source && matches(edge.kind, "in", opts)) result.push({ entry: source, edge });
  }
  return result;
}

function passes(entry: CatalogEntry, opts: TraverseOptions): boolean {
  if ((opts.current ?? true) && !isCurrent(entry)) return false;
  if (opts.types && opts.types.length > 0) {
    const type = entry.okfType?.trim() || "(unknown)";
    if (!opts.types.includes(type)) return false;
  }
  return true;
}

/** Concepts reachable from `from` by breadth-first search under the filter. */
export function neighborhood(
  graph: LinkGraph,
  from: CatalogEntry,
  opts: TraverseOptions = {},
): Reach[] {
  const depth = clampDepth(opts.depth);
  const max = Math.max(0, Math.floor(opts.max ?? DEFAULT_MAX_RESULTS));
  const result: Reach[] = [];
  const seen = new Set<string>([from.path]);
  let frontier: CatalogEntry[] = [from];

  for (let hop = 1; hop <= depth && result.length < max; hop++) {
    const next: CatalogEntry[] = [];
    for (const node of frontier) {
      for (const step of steps(graph, node.path, opts)) {
        if (seen.has(step.entry.path)) continue;
        seen.add(step.entry.path);
        next.push(step.entry);
        if (passes(step.entry, opts))
          result.push({ entry: step.entry, depth: hop, edge: step.edge });
      }
    }
    frontier = next;
  }
  return result.slice(0, max);
}

export interface PathResult {
  /** The chain, `from` first and `to` last. */
  nodes: CatalogEntry[];
  /** `nodes.length - 1` edges in chain order. */
  edges: LinkEdge[];
}

/**
 * Every minimal chain between two concepts (up to `max`), walking edges in
 * either direction under the filter. Empty when they are disconnected.
 */
export function shortestPaths(
  graph: LinkGraph,
  from: CatalogEntry,
  to: CatalogEntry,
  opts: TraverseOptions & { max?: number | undefined } = {},
): PathResult[] {
  if (from.path === to.path) return [{ nodes: [from], edges: [] }];
  const max = Math.max(1, Math.floor(opts.max ?? 3));
  const distance = new Map<string, number>([[from.path, 0]]);
  const predecessors = new Map<string, Array<{ entry: CatalogEntry; edge: LinkEdge }>>();
  let frontier: CatalogEntry[] = [from];
  let found: number | undefined;

  for (let hop = 1; hop <= MAX_DEPTH && frontier.length > 0; hop++) {
    const next: CatalogEntry[] = [];
    for (const node of frontier) {
      for (const step of steps(graph, node.path, opts)) {
        const known = distance.get(step.entry.path);
        if (known !== undefined && known < hop) continue; // reached earlier: not on a shortest path
        if (known === undefined) {
          distance.set(step.entry.path, hop);
          next.push(step.entry);
        }
        const list = predecessors.get(step.entry.path) ?? [];
        if (!list.some((item) => item.entry.path === node.path && item.edge === step.edge)) {
          list.push({ entry: node, edge: step.edge });
        }
        predecessors.set(step.entry.path, list);
        if (step.entry.path === to.path && found === undefined) found = hop;
      }
    }
    if (found !== undefined) break;
    frontier = next;
  }
  if (found === undefined) return [];

  const paths: PathResult[] = [];
  const walk = (node: CatalogEntry, tail: PathResult): void => {
    if (paths.length >= max) return;
    if (node.path === from.path) {
      paths.push({ nodes: [from, ...tail.nodes], edges: tail.edges });
      return;
    }
    for (const predecessor of predecessors.get(node.path) ?? []) {
      if (distance.get(predecessor.entry.path) !== (distance.get(node.path) ?? 0) - 1) continue;
      walk(predecessor.entry, {
        nodes: [node, ...tail.nodes],
        edges: [predecessor.edge, ...tail.edges],
      });
    }
  };
  walk(to, { nodes: [], edges: [] });
  return paths;
}

/**
 * What points at `from`, transitively: the reverse closure over incoming
 * links (and predicates, unless `via` narrows it), nearest first. This is
 * the blast radius of a change to `from`.
 */
export function impact(
  graph: LinkGraph,
  from: CatalogEntry,
  opts: Omit<TraverseOptions, "direction" | "depth"> & { depth?: number | undefined } = {},
): Reach[] {
  return neighborhood(graph, from, { ...opts, direction: "in", depth: opts.depth ?? MAX_DEPTH });
}

export interface TreeInfo {
  /** Root-relative directory of the concept; "" at the bundle root. */
  section: string;
  /** Directory above, when the concept sits in a subdirectory. */
  parentSection?: string | undefined;
  /** Concepts in the same section. */
  siblings: CatalogEntry[];
  /** Immediate subdirectories of the concept's section that hold concepts. */
  subsections: string[];
}

/** The directory hierarchy around a concept (OKF §2: only the tree is hierarchy). */
export function treeAround(graph: LinkGraph, entry: CatalogEntry): TreeInfo {
  const section = entry.section ?? "";
  const root = entry.root;
  const siblings: CatalogEntry[] = [];
  const subsections = new Set<string>();
  const prefix = section === "" ? "" : `${section}/`;

  for (const node of graph.nodes()) {
    if (node.path === entry.path || node.root !== root) continue;
    const other = node.section ?? "";
    if (other === section) {
      siblings.push(node);
      continue;
    }
    if (other.startsWith(prefix)) {
      const rest = other.slice(prefix.length);
      if (rest.length > 0)
        subsections.add(rest.includes("/") ? rest.slice(0, rest.indexOf("/")) : rest);
    }
  }
  const slash = section.lastIndexOf("/");
  return {
    section,
    parentSection: section === "" ? undefined : section.slice(0, slash > 0 ? slash : 0) || "",
    siblings,
    subsections: [...subsections].sort(),
  };
}
