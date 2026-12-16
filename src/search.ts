import type { CatalogEntry, CatalogKind } from "./catalog.ts";
import type { Section } from "./sections.ts";

/** A scored search hit. */
export interface SearchMatch {
  entry: CatalogEntry;
  score: number;
  /** The entry's best section, present only when it scored: the first in document order among the highest. */
  section?: Section;
}

/** The sections of each entry of a pool, keyed by the entry (the data of the body scope). */
export type SectionMap = ReadonlyMap<CatalogEntry, readonly Section[]>;

export interface SearchOptions {
  /** Restrict results to one catalog kind. */
  kind?: CatalogKind | undefined;
  /** Maximum number of matches returned. */
  limit?: number | undefined;
  /** An entry's sections, for `scope: "body"`; an entry with none, or absent, scores on its metadata alone. */
  sections?: SectionMap | undefined;
}

export const DEFAULT_SEARCH_LIMIT = 8;

// Field weights per the delegation brief; the last two weigh a section of the body scope.
const WEIGHTS = {
  tags: 3,
  name: 2.5,
  title: 2,
  description: 1,
  section: 1,
  sectionHeading: 2,
  sectionLead: 1,
} as const;

/**
 * Rank catalog entries against a query.
 *
 * Query and fields are tokenized (lowercase, split on non-alphanumerics).
 * Per query token:
 * - tags: exact token match, ×3
 * - name: exact token match, ×2.5
 * - title / description / section / headings: token prefix match, ×2 / ×1 / ×1 / ×1
 * A token matching several fields sums.
 *
 * `headings` (OKF-HTML v0.1) carries h1–h6 text for `.html` entries; markdown
 * entries have none and score identically to before.
 *
 * Exact-word hits in prose fields are credited only when no identity field
 * (tags/name) already claimed that token for the entry — identity fields own
 * exact words, prose fields contribute partial-word (inflection) hits or
 * stand-alone prose hits. This is the predicate set the search contract
 * tests pin down.
 *
 * With `sections`, an entry's score is its metadata score plus the highest
 * score among its sections (the maximum, not a sum): per query token a section
 * scores ×2 when the token prefix-matches a token of its heading path and ×1
 * when it prefix-matches a token of its lead, both counting for one token. The
 * best section, the first in document order among those holding that score,
 * rides along on the match only when it scored. The sections are data: the
 * caller reads them (okf_search's body scope, through the section index memo);
 * nothing here does I/O.
 *
 * Zero-token queries return nothing. Results are sorted by score desc and
 * capped (8 by default).
 */
export function searchEntries(
  entries: CatalogEntry[],
  query: string,
  opts: SearchOptions = {},
): SearchMatch[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return [];

  const limit = opts.limit ?? DEFAULT_SEARCH_LIMIT;
  const matches: SearchMatch[] = [];

  for (const entry of entries) {
    if (opts.kind && entry.kind !== opts.kind) continue;
    const metadata = scoreEntry(entry, tokens);
    const best = bestSection(opts.sections?.get(entry), tokens);
    const score = metadata + best.score;
    if (score > 0)
      matches.push(best.section ? { entry, score, section: best.section } : { entry, score });
  }

  matches.sort((a, b) => b.score - a.score);
  return matches.length > limit ? matches.slice(0, limit) : matches;
}

/** The highest section score of `sections` and the section holding it (the first in document order); 0 with no sections. */
function bestSection(
  sections: readonly Section[] | undefined,
  tokens: string[],
): { score: number; section?: Section } {
  let score = 0;
  let section: Section | undefined;
  for (const candidate of sections ?? []) {
    const candidateScore = scoreSection(candidate, tokens);
    if (candidateScore > score) {
      score = candidateScore;
      section = candidate;
    }
  }
  return section ? { score, section } : { score };
}

/** The section of `sections` that best matches a query, or undefined when none holds one of its tokens. */
export function bestSectionFor(sections: readonly Section[], query: string): Section | undefined {
  const tokens = tokenize(query);
  if (tokens.length === 0) return undefined;
  return bestSection(sections, tokens).section;
}

/**
 * A section's score: per query token ×2 when the token prefix-matches a token
 * of its heading path and ×1 when it prefix-matches a token of its lead. A
 * heading text is tokenized like the query, its trailing `#n` ordinal left
 * out: an ordinal is an address, not a word. The preamble has no heading path
 * and scores by its lead alone.
 */
function scoreSection(section: Section, tokens: string[]): number {
  const headingTokens = section.labelPath.flatMap((text) => tokenize(text.replace(/#\d+$/, "")));
  const leadTokens = tokenize(section.lead);
  let score = 0;
  for (const token of tokens) {
    if (headingTokens.some((candidate) => candidate.startsWith(token)))
      score += WEIGHTS.sectionHeading;
    if (leadTokens.some((candidate) => candidate.startsWith(token))) score += WEIGHTS.sectionLead;
  }
  return score;
}

function scoreEntry(entry: CatalogEntry, tokens: string[]): number {
  let score = 0;
  for (const token of tokens) {
    const tagHit = matchesTokenList(entry.tags, token);
    const nameHit = matchesTokenText(entry.name, token, "exact");

    // Free-text fields use prefix matching.
    let titleHit = matchesTokenText(entry.title, token, "prefix");
    let descHit = matchesTokenText(entry.description, token, "prefix");
    let sectionHit = matchesTokenText(entry.section, token, "prefix");
    let headingHit = matchesTokenListPrefix(entry.headings, token);

    // Suppress exact-word prose hits when an identity field already claimed
    // the token (see doc comment).
    const identityClaimed = tagHit || nameHit;
    if (identityClaimed) {
      if (titleHit && !hasPartialToken(entry.title, token)) titleHit = false;
      if (descHit && !hasPartialToken(entry.description, token)) descHit = false;
      if (sectionHit && !hasPartialToken(entry.section, token)) sectionHit = false;
      if (headingHit && !listHasPartialToken(entry.headings, token)) headingHit = false;
    }

    if (tagHit) score += WEIGHTS.tags;
    if (nameHit) score += WEIGHTS.name;
    if (titleHit) score += WEIGHTS.title;
    if (descHit) score += WEIGHTS.description;
    if (sectionHit) score += WEIGHTS.section;
    if (headingHit) score += WEIGHTS.section;
  }
  return score;
}

/** Lowercase and split on runs of non-alphanumeric characters. */
export function tokenize(text: string): string[] {
  if (typeof text !== "string") return [];
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

function tokensOf(text: string | undefined): string[] {
  return text ? tokenize(text) : [];
}

function matchesTokenList(values: string[] | undefined, token: string): boolean {
  if (!values) return false;
  return values.some((value) => tokensOf(value).includes(token));
}

/** Prefix variant of `matchesTokenList` for heading terms (OKF-HTML). */
function matchesTokenListPrefix(values: string[] | undefined, token: string): boolean {
  if (!values) return false;
  return values.some((value) => tokensOf(value).some((candidate) => candidate.startsWith(token)));
}

/** `hasPartialToken` across a list of heading texts. */
function listHasPartialToken(values: string[] | undefined, token: string): boolean {
  if (!values) return false;
  return values.some((value) => hasPartialToken(value, token));
}

function matchesTokenText(
  text: string | undefined,
  token: string,
  mode: "exact" | "prefix",
): boolean {
  const tokens = tokensOf(text);
  if (mode === "exact") return tokens.includes(token);
  return tokens.some((candidate) => candidate.startsWith(token));
}

/** True when some token of `text` extends past the query token (e.g. "tests" for "test"). */
function hasPartialToken(text: string | undefined, token: string): boolean {
  return tokensOf(text).some((candidate) => candidate.startsWith(token) && candidate !== token);
}
