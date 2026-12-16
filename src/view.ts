/**
 * View helpers for the okf tools: read summaries, outlines, cut reports and
 * the call-shape hints. Pure formatting and lookup over the reader's indexes,
 * kept out of the extension entry so `index.ts` only wires state and tools.
 */
import { basename, relative, sep } from "node:path";
import type { ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { RESERVED_FILENAMES, type CatalogEntry, type CatalogKind } from "./catalog.ts";
import { capped, sectionLine, sectionSize } from "./map.ts";
import { isCurrent, replacementFor } from "./policy.ts";
import { cutLines, type EntryIndex, type ReadView } from "./reader.ts";
import { OKF_SEARCH_CALL } from "./resolve.ts";
import { bestSectionFor } from "./search.ts";
import { skeletonLines, type Section, type SectionLookup } from "./sections.ts";
import { stalenessState } from "./trust.ts";
import { estimateTokens, type UsageEvent, type UsageSource } from "./usage.ts";

export const COMMAND_TEXT_CAP = 1200;
export const OUTLINE_CAP = 100;

// --- module-level helpers ---------------------------------------------------

export function readPathFrom(input: Record<string, unknown>): string | undefined {
  for (const key of ["path", "file_path", "absolute_path", "file"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

/** The text blocks of a tool result, joined: what the model saw. */
export function toolResultText(event: ToolResultEvent): string {
  const content = (event.content ?? []) as Array<{ type?: string; text?: string }>;
  return content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n");
}

/** Up to three ATX headings of a result's text, as the one-line adoption note names them. */
export function outlineHeadings(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const match = /^#{2,3} (.+)$/.exec(line);
    if (match) out.push(match[1]!.trim());
    if (out.length === 3) break;
  }
  return out;
}

/** The path as shown to the user: relative to the working directory while that stays inside it, else absolute. */
export function displayPath(file: string, cwd: string): string {
  const rel = relative(cwd, file);
  return rel.length > 0 && !rel.startsWith("..") ? rel : file;
}

/**
 * Whether the write-time check applies to an absolute `file`: a cataloged
 * doc, or a `.md` file under a documentation root that is not a reserved
 * name. Skill and agent files are never checked: they carry no `type`, so the
 * check would report an error on every edit.
 */
export function isCheckedWrite(
  file: string,
  entries: readonly CatalogEntry[],
  docRoots: readonly string[],
): boolean {
  if (entries.some((entry) => entry.kind === "doc" && entry.path === file)) return true;
  const name = basename(file);
  return (
    name.toLowerCase().endsWith(".md") &&
    !RESERVED_FILENAMES.has(name) &&
    docRoots.some((root) => file.startsWith(root.endsWith(sep) ? root : `${root}${sep}`))
  );
}

/** `describeFindings`' text without its `info` lines; the header still counts them. */
export function withoutInfoLines(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.startsWith("- [info] "))
    .join("\n");
}

export function usageSourceForKind(kind: CatalogKind): UsageSource {
  return kind === "skill" ? "skill_read" : kind === "agent" ? "agent_read" : "doc_read";
}

/**
 * A native or bash read of a cataloged file stands in for the whole file: its
 * two numbers are both the length the scan recorded. Bash-derived matches are
 * read-access heuristics regardless of kind; native reads map source per kind.
 */
export function wholeFileRead(entry: CatalogEntry, source: UsageSource): UsageEvent {
  const event: UsageEvent = {
    kind: entry.kind,
    name: entry.name,
    path: entry.path,
    source,
    ts: Date.now(),
  };
  if (entry.rawChars !== undefined) {
    const tokens = estimateTokens(entry.rawChars);
    event.tokensReturned = tokens;
    event.counterfactual = tokens;
  }
  return event;
}

export function countSources(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (typeof value === "object" && value !== null) return 1;
  return 0;
}

// --- the lookup tools: one handler per operation, two call forms -------------

/** A lookup's result: one or more text blocks and the `details` the host reads. */
export interface TextResult {
  content: { type: "text"; text: string }[];
  details: unknown;
}

/** What a search reads of its parameters; a direct call is unvalidated, so `scope` is read as a string. */
export interface SearchParams {
  query: string;
  kind?: CatalogKind;
  current?: boolean;
  scope?: string;
}

/** What a read reads of its parameters; a direct call is unvalidated, so `view` is read as a string. */
export interface ReadParams {
  path?: string;
  name?: string;
  maxChars?: number;
  maxTokens?: number;
  links?: boolean;
  view?: string;
  section?: string;
  /** Chooses the section that answers it, when no `section` is given. */
  query?: string;
}

/** What `okf { operation: "find" }` reads: a question, a kind filter and the budget. */
export interface FindParams {
  query?: string;
  kind?: CatalogKind;
  current?: boolean;
  maxChars?: number;
  maxTokens?: number;
}

/** `find`'s limit: the few sections worth showing for one question. */
export const FIND_LIMIT = 3;

/** A non-empty query string. */
export function isQuery(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** The section of `sections` that best matches `query`, as a found lookup. */
export function bestSectionOf(sections: readonly Section[], query: string): SectionLookup {
  const best = bestSectionFor(sections, query);
  return best === undefined ? { status: "unknown" } : { status: "found", section: best };
}

export interface ListParams {
  kind?: CatalogKind;
}

/**
 * How a lookup's hints name the calls to make next. Every hint is built in
 * the form of the tool that prints it — the hidden tools name themselves,
 * `okf` names its operations — so no finished result is ever rewritten: a
 * document that quotes `okf_read { section: … }` comes back as it is.
 */
export interface LookupHints {
  /** The read call, as the unknown-view error and the `… failed:` prefix name it. */
  readonly read: string;
  /** The search call, as the resolver's errors, the unknown-scope error and its `… failed:` prefix name it. */
  readonly search: string;
  /** The list call, as its `… failed:` prefix names it. */
  readonly list: string;
  /** The call that answers a question with one section, as `find`'s errors name it. */
  readonly find: string;
  /** The call that reads one section, in a report's first line. */
  sectionRead(label: string): string;
  /** The call that reads the whole document, in a report's closing line. */
  wholeRead(): string;
}

/** The hidden tools' hints: each names the tool that prints it, as it always did. */
export const HIDDEN_HINTS: LookupHints = {
  read: "okf_read",
  search: "okf_search",
  list: "okf_list",
  find: "okf_search",
  sectionRead: (label) => `okf_read { section: "${label}" }`,
  wholeRead: () => `okf_read with view: "full"`,
};

/** `okf`'s hints: one call shape, `okf { operation: "…", … }`. */
export const OKF_HINTS: LookupHints = {
  read: 'okf { operation: "read" }',
  search: OKF_SEARCH_CALL,
  list: 'okf { operation: "list" }',
  find: 'okf { operation: "find" }',
  sectionRead: (label) => `okf { operation: "read", section: "${label}" }`,
  wholeRead: () => 'okf { operation: "read", view: "full" }',
};

export const READ_VIEWS: readonly string[] = ["auto", "full", "outline", "skeleton", "section"];

/** The effective okf_read view: `view`, else `section` when one is given, else `auto`; any other view string is invalid. */
export function viewOf(
  view: string | undefined,
  section: string | undefined,
): ReadView | "invalid" {
  if (view === undefined) return section === undefined ? "auto" : "section";
  return READ_VIEWS.includes(view) ? (view as ReadView) : "invalid";
}

export type SearchScope = "frontmatter" | "body";

/** The effective okf_search scope: `frontmatter` when unset; any other scope string is invalid. */
export function scopeOf(scope: string | undefined): SearchScope | "invalid" {
  if (scope === undefined) return "frontmatter";
  return scope === "frontmatter" || scope === "body" ? scope : "invalid";
}

/**
 * The usage event of an okf_read view. Booked against the whole file when
 * `rawChars` is known: `tokensReturned` estimates the text the view returns,
 * `counterfactual` the file it stands in for.
 */
export function readUsage(entry: CatalogEntry, text: string, rawChars?: number): UsageEvent {
  const event: UsageEvent = {
    kind: entry.kind,
    name: entry.name,
    path: entry.path,
    source: "okf_read",
    ts: Date.now(),
  };
  if (rawChars !== undefined) {
    event.tokensReturned = estimateTokens(text.length);
    event.counterfactual = estimateTokens(rawChars);
  }
  return event;
}

export function readDetails(entry: CatalogEntry, truncated: boolean): Record<string, unknown> {
  return { kind: entry.kind, name: entry.name, path: entry.path, truncated };
}

/** The header lines okf_read prints for an entry, from the frontmatter `data` its text yields. */
export function readSummary(
  entry: CatalogEntry,
  data: Record<string, unknown>,
  entries: CatalogEntry[],
): string[] {
  const status = `${entry.status ?? "stable"}${isCurrent(entry) ? "" : " (not current)"}`;
  const summary: string[] = [
    `# ${entry.name} (${entry.kind})`,
    `type: ${entry.okfType ?? "unknown"} · status: ${status} · trust: ${entry.trustTier ?? "unverified"}`,
  ];
  if (entry.resource) summary.push(`resource: ${entry.resource}`);
  if (entry.generatedAt) summary.push(`generated: ${entry.generatedAt}`);
  // OKF v0.3 §5.4: name the replacement of a retired concept when one is declared.
  const replacement = replacementFor(entry, entries);
  if (replacement) {
    summary.push(
      replacement.entry
        ? `Replaced by: ${replacement.entry.kind}/${replacement.entry.name}`
        : `Replaced by: ${replacement.declared} (not found in the catalog)`,
    );
  }
  summary.push(stalenessLine(entry.staleAfter));
  // Sources are not kept in the catalog, so their count is summarized here (§5.1).
  summary.push(`sources: ${countSources(data["sources"])}`);
  return summary;
}

/** The outline's lines in document order, capped at OUTLINE_CAP plus a last line naming how many were dropped. */
export function outlineLines(sections: Section[]): { lines: string[]; dropped: number } {
  return capped(sections.map(sectionLine), OUTLINE_CAP);
}

/**
 * The report of a view that left lines out: its first line, then the sections
 * left out — one line each, no lead, since the label is the exact `section`
 * value to ask for; at most OUTLINE_CAP of them, then `… and N more sections` —
 * then the closing line, which is always present. A section whose range
 * contains `shownTo` (the cut's last kept line) says where its text stopped.
 * The two calls it names are the calling tool's (`hints`).
 */
export function leftOutReport(
  first: string,
  sections: Section[],
  hints: LookupHints,
  shownTo?: number,
): string[] {
  return [
    `[... ${first} ask for it with ${hints.sectionRead("<label>")}:]`,
    ...capped(
      sections.map((section) =>
        shownTo !== undefined && section.firstLine <= shownTo && shownTo < section.lastLine
          ? `${sectionSize(section)} · shown to L${shownTo}`
          : sectionSize(section),
      ),
      OUTLINE_CAP,
    ).lines,
    `For the whole document, call ${hints.wholeRead()}.`,
  ];
}

/** The report of a document without a heading whose body was cut: no section to ask for, so the budget or the full view. */
export function shortReport(leftChars: number, lastKept: number): string {
  return `[... ${leftChars} characters left out after L${lastKept}. Call again with a larger maxTokens or maxChars, or with view: "full".]`;
}

/** The innermost section containing each of `lines`, distinct and in document order. */
export function innermostSections(sections: Section[], lines: number[]): Section[] {
  const chosen = new Set<Section>();
  for (const line of lines) {
    const inner = sections
      .filter((section) => section.firstLine <= line && line <= section.lastLine)
      .reduce<Section | undefined>(
        (deepest, section) =>
          !deepest || section.firstLine > deepest.firstLine ? section : deepest,
        undefined,
      );
    if (inner) chosen.add(inner);
  }
  return sections.filter((section) => chosen.has(section));
}

/** What a view includes of a body, and what it leaves out after its last kept line. */
export interface IncludedText {
  /** The kept lines joined with newlines; empty when none is kept. */
  text: string;
  /** The last kept line, or the line before the kept range when none is kept. */
  lastKept: number;
  /** The sections ending after `lastKept`: those left out (none for a document without a heading). */
  leftOut: Section[];
  /** The length of the body's lines from the first non-blank one after `lastKept` to the end; 0 when none follows. */
  leftChars: number;
}

/**
 * The `outline`, `skeleton` and `auto` views after the header: the parts the
 * result is made of, and whether anything was left out. Each view's own lines
 * are cut by `cap` (whole lines), the header and the report sit outside it,
 * and a cut ends the result with the report of what was dropped and the
 * calls that get it, in the calling tool's form (`hints`).
 */
export function lineView(
  view: "outline" | "skeleton" | "auto",
  index: EntryIndex,
  html: boolean,
  cap: number,
  hints: LookupHints,
): { parts: string[]; truncated: boolean } {
  const outline = outlineLines(index.sections);
  if (view === "outline") {
    const kept = cutLines(outline.lines, cap);
    const dropped = outline.lines.slice(kept.length);
    return {
      parts: [
        ...(kept.length > 0 ? [kept.join("\n")] : []),
        ...(dropped.length > 0
          ? [
              leftOutReport(
                `${dropped.length} lines of the outline left out (${dropped.join("\n").length} characters). Each line below is a section whose lines were left out;`,
                index.sections.slice(kept.length),
                hints,
              ).join("\n"),
            ]
          : []),
      ],
      truncated: dropped.length > 0 || outline.dropped > 0,
    };
  }
  if (view === "skeleton") {
    const lines = skeletonLines(index, { html });
    const kept = cutLines(
      lines.map((line) => line.text),
      cap,
    );
    const dropped = lines.slice(kept.length);
    return {
      parts: [
        ...(kept.length > 0 ? [kept.join("\n")] : []),
        ...(dropped.length > 0
          ? [
              leftOutReport(
                `${dropped.length} lines of the skeleton left out (${dropped.map((line) => line.text).join("\n").length} characters). Each line below is a section whose lines were left out;`,
                innermostSections(
                  index.sections,
                  dropped.map((line) => line.line),
                ),
                hints,
              ).join("\n"),
            ]
          : []),
      ],
      truncated: dropped.length > 0,
    };
  }
  // auto: with a heading, the outline, then the opening text (the preamble and the first
  // heading section) within the cap; without one, the body as the full view sends it, and no outline.
  const heading = index.sections.some((section) => section.level >= 1);
  const included = heading ? autoText(index, cap) : headingLessText(index, cap);
  const report =
    included.leftChars === 0
      ? []
      : [
          included.leftOut.length > 0
            ? leftOutReport(
                `${included.leftChars} characters left out after L${included.lastKept}. Each line below is a section left out;`,
                included.leftOut,
                hints,
                included.lastKept,
              ).join("\n")
            : shortReport(included.leftChars, included.lastKept),
        ];
  return {
    parts: [
      ...(heading ? [outline.lines.join("\n")] : []),
      ...(included.text ? [included.text] : []),
      ...report,
    ],
    truncated: included.leftChars > 0 || outline.dropped > 0,
  };
}

/** The length of `lines` from the first non-blank one at or after `from` to the end, joined with newlines; 0 when none is. */
export function leftOutChars(lines: string[], from: number): number {
  const rest = lines.slice(from);
  const first = rest.findIndex((line) => line.trim().length > 0);
  return first === -1 ? 0 : rest.slice(first).join("\n").length;
}

/**
 * The `auto` view's text in a document with a heading: the body's lines from
 * the preamble's first line (else the first heading section's) to the first
 * heading section's last line, nested lines included, kept whole and in order
 * while they fit `cap`. The sections ending after the last kept line are left
 * out; nothing left out means nothing follows it.
 */
export function autoText(index: EntryIndex, cap: number): IncludedText {
  const offset = index.firstLine - 1;
  const lines = index.text.split("\n");
  const heading = index.sections.find((section) => section.level >= 1)!;
  const preamble = index.sections.find((section) => section.level === 0);
  const from = (preamble ?? heading).firstLine - 1 - offset;
  const kept = cutLines(lines.slice(from, heading.lastLine - offset), cap);
  const lastKept = offset + from + kept.length; // file lines: the line before the range when nothing is kept
  return {
    text: kept.join("\n"),
    lastKept,
    leftOut: index.sections.filter((section) => section.lastLine > lastKept),
    leftChars: leftOutChars(lines, from + kept.length),
  };
}

/**
 * The `auto` view's text in a document without a heading: the body as the full
 * view sends it, whole when it fits `cap`, else kept line by line. A cut leaves
 * out the rest of the body and no section.
 */
export function headingLessText(index: EntryIndex, cap: number): IncludedText {
  const lines = index.text.split("\n");
  const kept = cutLines(lines, cap);
  return {
    text: kept.length === lines.length ? index.text : kept.join("\n"),
    lastKept: index.firstLine + kept.length - 1,
    leftOut: [],
    leftChars: leftOutChars(lines, kept.length),
  };
}

/** The one-line error of a section view that resolved to no single section. */
export function sectionMiss(
  entry: CatalogEntry,
  query: string | undefined,
  found: Exclude<SectionLookup, { status: "found" }>,
): string {
  const resource = `${entry.kind}/${entry.name}`;
  const wanted = query?.trim();
  if (!wanted) {
    return `No section given for ${resource}: pass a heading path such as "Usage > Options", or a heading text unique in the document.`;
  }
  if (found.status === "ambiguous") {
    return `Section "${wanted}" is ambiguous in ${resource}: ${found.candidates
      .map((section) => section.label)
      .join(", ")}.`;
  }
  return `Section "${wanted}" not found in ${resource}.`;
}

/** The staleness line of an okf_read summary (OKF v0.3 §5.5). */
export function stalenessLine(staleAfter: string | undefined, now: Date = new Date()): string {
  switch (stalenessState(staleAfter, now)) {
    case "none":
      return "stale: no";
    case "fresh":
      return `stale: no (stale_after ${staleAfter})`;
    case "stale":
      return `STALE: content is past its stale_after (${staleAfter}); verify before relying on it`;
    default:
      return `STALE: stale_after is malformed ("${staleAfter}"); treated as not fresh (OKF v0.3 §5.5)`;
  }
}

export function countByKind(entries: CatalogEntry[]): Record<CatalogKind, number> {
  const counts: Record<CatalogKind, number> = { skill: 0, doc: 0, agent: 0 };
  for (const entry of entries) counts[entry.kind] += 1;
  return counts;
}

export function boundText(text: string): string {
  if (text.length <= COMMAND_TEXT_CAP) return text;
  return `${text.slice(0, COMMAND_TEXT_CAP)}\n… (truncated; full data available via the okf_* tools)`;
}
