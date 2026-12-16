/**
 * The budgeted bundle map of `okf_map`: every concept on one line, ranked by
 * what the session used, then by link degree and trust; then, with what remains
 * of one budget, the heading outline of the top entries, whole blocks only; and
 * a last line naming whatever the budget left out. Pure: the entries, the
 * events, the degrees and a sections lookup come in, the text and four counts
 * go out, and the only way it reaches a file is the lookup it is given.
 *
 * The module also owns the line formatters the tools share — the concept line
 * (`describeEntry`), the section line (`sectionLine`, with its address and
 * size) and the cap line (`capped`) — so there is one spelling of each.
 */
import type { CatalogEntry, TrustTier } from "./catalog.ts";
import { cutLines, isBound } from "./reader.ts";
import type { Section } from "./sections.ts";
import type { UsageEvent } from "./usage.ts";

/** The default budget of a map, in tokens: 6,000 characters at 4 per token. */
export const DEFAULT_MAP_MAX_TOKENS = 1500;

/** Section lines per outline block; what an entry has beyond them is one `… and N more sections` line. */
export const MAP_OUTLINE_CAP = 5;

/**
 * The shortest section line the format can produce beyond its label — a
 * one-character label, `L1-1`, `1 chars`, indented. The walk asks for an
 * entry's index only when the remainder holds its heading line, a newline and
 * this much: no read where not even one section line would print.
 */
const SHORTEST_SECTION_LINE = 22;

const EMPTY_CATALOG_TEXT = "The OKF catalog is empty.";
const MORE = "Call okf_map with a larger maxTokens for more.";

// --- the shared line formatters -------------------------------------------

/** `kind/name · status · trust`: the concept line of okf_search and of the map. An absent status is `stable`, an absent tier `unverified`; the status as written. */
export function describeEntry(entry: CatalogEntry): string {
  const signals: string[] = [entry.status ?? "stable"];
  signals.push(entry.trustTier ?? "unverified");
  return `${entry.kind}/${entry.name} · ${signals.join(" · ")}`;
}

/** `<label> · L<first>-<last>`: the line a section view opens with. */
export function sectionRange(section: Section): string {
  return `${section.label} · L${section.firstLine}-${section.lastLine}`;
}

/** `<label> · L<first>-<last> · <chars> chars`: a section's address and size, as a report lists it. */
export function sectionSize(section: Section): string {
  return `${sectionRange(section)} · ${section.chars} chars`;
}

/** One outline line per section: range, characters, then the lead unless it is empty. */
export function sectionLine(section: Section): string {
  return section.lead ? `${sectionSize(section)} · ${section.lead}` : sectionSize(section);
}

/** At most `cap` lines, then a last line naming how many were dropped. */
export function capped(
  lines: readonly string[],
  cap: number,
): { lines: string[]; dropped: number } {
  const shown = lines.slice(0, cap);
  const dropped = lines.length - shown.length;
  const unit = dropped === 1 ? "section" : "sections";
  return { lines: dropped > 0 ? [...shown, `… and ${dropped} more ${unit}`] : shown, dropped };
}

// --- ranking ---------------------------------------------------------------

/** Trust tiers, lowest first: the third key of the rank. */
const TRUST_RANK: Readonly<Record<TrustTier, number>> = {
  unverified: 0,
  "machine-confirmed": 1,
  "human-reviewed": 2,
};

/** A tier's rank; one outside the vocabulary ranks as `unverified`. */
function tierRank(tier: string | undefined): number {
  return TRUST_RANK[tier as TrustTier] ?? 0;
}

/** `<` on two strings as a comparator: code-unit order, no locale, so two calls print the same map. */
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The session's events per path, every source counted. */
function usesByPath(events: readonly UsageEvent[]): Map<string, number> {
  const uses = new Map<string, number>();
  for (const event of events) uses.set(event.path, (uses.get(event.path) ?? 0) + 1);
  return uses;
}

/**
 * Every entry, ranked: the session's events on its path (highest first), then
 * link degree, then trust tier, then kind, name and path in code-unit order.
 * Status is not a key: a deprecated concept is listed where its other signals
 * put it. Never mutates `entries`.
 */
function byRank(
  entries: readonly CatalogEntry[],
  uses: ReadonlyMap<string, number>,
  degreeOf: (path: string) => number,
): CatalogEntry[] {
  return [...entries].sort((a, b) => {
    const byUsage = (uses.get(b.path) ?? 0) - (uses.get(a.path) ?? 0);
    if (byUsage !== 0) return byUsage;
    const byDegree = degreeOf(b.path) - degreeOf(a.path);
    if (byDegree !== 0) return byDegree;
    const byTrust = tierRank(b.trustTier) - tierRank(a.trustTier);
    if (byTrust !== 0) return byTrust;
    return (
      compareStrings(a.kind, b.kind) ||
      compareStrings(a.name, b.name) ||
      compareStrings(a.path, b.path)
    );
  });
}

/** The ranking alone: every entry in the order the map lists them. */
export function rankForMap(
  entries: readonly CatalogEntry[],
  events: readonly UsageEvent[],
  degreeOf: (path: string) => number,
): CatalogEntry[] {
  return byRank(entries, usesByPath(events), degreeOf);
}

// --- the map ---------------------------------------------------------------

export interface MapInput {
  /** Every catalog entry, all kinds and statuses. */
  entries: readonly CatalogEntry[];
  /** The session's usage events, every source; what a resume restored included. */
  events: readonly UsageEvent[];
  /** Link degree by entry path: 0 for a path it does not hold. */
  degreeOf: (path: string) => number;
  /** The budget in tokens, 4 characters each; a value that is not a finite number > 0 gives the default. */
  maxTokens?: unknown;
  /** The sections of one entry. Awaited for the entries the walk reaches, and no others. */
  sectionsOf: (entry: CatalogEntry) => Promise<readonly Section[]>;
}

/** The counts of a map: `details`, four keys and no ledger number. */
export interface MapDetails {
  /** Every catalog entry. */
  concepts: number;
  /** The concept lines printed. */
  shown: number;
  /** `concepts − shown`. */
  omitted: number;
  /** Whether the `truncated` line is present. */
  truncated: boolean;
}

export interface MapResult {
  text: string;
  details: MapDetails;
}

/** The one cap of a map, in characters: a valid `maxTokens` × 4, else the default's. */
export function mapCap(maxTokens: unknown): number {
  return isBound(maxTokens) ? Math.floor(maxTokens * 4) : DEFAULT_MAP_MAX_TOKENS * 4;
}

/**
 * ` · used N time[s] this session`: the concept line's usage tail, for a concept with a
 * usage event this session. At 0 it is `"`, and the line ends at the trust tier.
 */
function usedTail(uses: number): string {
  return uses === 0 ? "" : ` · used ${uses} ${uses === 1 ? "time" : "times"} this session`;
}

/** `OKF map — <total> concepts, <shown> shown (budget <tokens> tokens):` */
function headerLine(total: number, shown: number, tokens: number): string {
  return `OKF map — ${total} concept${total === 1 ? "" : "s"}, ${shown} shown (budget ${tokens} tokens):`;
}

/**
 * The map of a bundle under one budget, `maxTokens × 4` characters (6,000 by
 * default), whole lines only. (1) The header, then the longest prefix of the
 * ranked concept lines that fits after it, with no report: a map in which
 * everything fits is never cut to make room for one. (2) When every concept
 * line fit, the outline blocks, whole, in rank order, each index requested only
 * when the remainder could hold the block. (3) When anything was left out, a
 * blank line and the `truncated` line follow the kept text, and lines go from
 * the end until the whole fits: a printed block whole, before any concept line;
 * a concept line only when no block is left. With neither, the header and the
 * report are the floor, returned as they are even when the cap is below their
 * length. Coverage first: nothing is outlined while a concept is unnamed.
 */
export async function mapBundle(input: MapInput): Promise<MapResult> {
  const total = input.entries.length;
  if (total === 0) {
    return {
      text: EMPTY_CATALOG_TEXT,
      details: { concepts: 0, shown: 0, omitted: 0, truncated: false },
    };
  }

  const cap = mapCap(input.maxTokens);
  const tokens = Math.floor(cap / 4);
  const uses = usesByPath(input.events);
  const ranked = byRank(input.entries, uses, input.degreeOf);
  const conceptLines = ranked.map(
    (entry) => `${describeEntry(entry)}${usedTail(uses.get(entry.path) ?? 0)}`,
  );

  // (1) The header is longest with every concept shown, so this is the fewest lines a shorter header would keep.
  const kept = cutLines(conceptLines, cap - headerLine(total, total, tokens).length - 1);

  // (2) The walk down the shown entries. `refusedAt` is the entry it stopped at, `total` while it did not.
  const blocks: Array<{ index: number; lines: string[] }> = [];
  let refusedAt = total;
  if (kept.length === total) {
    let length = [headerLine(total, total, tokens), ...conceptLines].join("\n").length;
    for (const [index, entry] of ranked.entries()) {
      // What a block adds before itself: the blank line of the layout, or the newline after the previous block.
      const before = blocks.length === 0 ? 2 : 1;
      const remaining = cap - length - before;
      const heading = `  ${entry.kind}/${entry.name}:`;
      // No read where not even the heading and one shortest section line would fit.
      if (remaining < heading.length + 1 + SHORTEST_SECTION_LINE) {
        refusedAt = index;
        break;
      }
      const sections = await input.sectionsOf(entry);
      // An entry without sections prints no block, does not stop the walk and is not counted as omitted.
      if (sections.length === 0) continue;
      const lines = [
        heading,
        ...capped(sections.map(sectionLine), MAP_OUTLINE_CAP).lines.map((line) => `    ${line}`),
      ];
      const blockLength = lines.join("\n").length;
      // The one read a call can make for a block it does not print: the walk stops here.
      if (blockLength > remaining) {
        refusedAt = index;
        break;
      }
      blocks.push({ index, lines });
      length += before + blockLength;
    }
  }

  /** The page with `shown` concept lines, the first `printed` blocks and, when something was left out, the report. */
  const assemble = (shown: number, printed: number, report?: string): string => {
    const lines = [headerLine(total, shown, tokens), ...conceptLines.slice(0, shown)];
    if (printed > 0) lines.push("", ...blocks.slice(0, printed).flatMap((block) => block.lines));
    if (report !== undefined) lines.push("", report);
    return lines.join("\n");
  };

  if (kept.length === total && refusedAt === total) {
    return {
      text: assemble(total, blocks.length),
      details: { concepts: total, shown: total, omitted: 0, truncated: false },
    };
  }

  // (3) Make room for the report from the end.
  let shown = kept.length;
  let printed = blocks.length;
  for (;;) {
    // The first entry without its outline: the one the walk refused, or the first printed block dropped here.
    const firstWithout = printed < blocks.length ? blocks[printed]!.index : refusedAt;
    const left = total - firstWithout;
    const report =
      shown < total
        ? `truncated: ${total - shown} of ${total} concept${total === 1 ? "" : "s"} omitted. ${MORE}`
        : `truncated: all ${total} concept${total === 1 ? "" : "s"} shown; outlines omitted for the last ${left} ${left === 1 ? "entry" : "entries"}. ${MORE}`;
    const text = assemble(shown, printed, report);
    if (text.length <= cap || (printed === 0 && shown === 0)) {
      return { text, details: { concepts: total, shown, omitted: total - shown, truncated: true } };
    }
    if (printed > 0) printed -= 1;
    else shown -= 1;
  }
}
