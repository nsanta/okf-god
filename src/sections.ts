import { maskCode } from "./graph.ts";

/**
 * Section index: the heading-delimited regions of one document.
 *
 * Pure and never throwing, like the other parsers: a non-string input yields
 * no sections. Markdown sections come from ATX headings only, detected on the
 * `maskCode` text so a `#` line inside a code fence is prose, and a stack walk
 * gives every heading the lines down to the next heading of equal or shallower
 * level: an H3 belongs to its H2 and the H2's range covers it. Lines are
 * 1-based lines of the text passed in; a caller that strips a frontmatter
 * block passes the line the body starts at, so the ranges are file lines.
 * OKF-HTML has no markdown to parse: `htmlSections` slices the text the reader
 * extracts at the heading texts the catalog's extractor lists.
 *
 * Sections are not concepts: they never enter the catalog, the link graph or
 * the vocabulary, and nothing here reads a file.
 */

export interface Section {
  /** Heading texts from the document's top level down to this section; empty for the preamble. */
  labelPath: string[];
  /** `(preamble)`, else the label path joined with " > ". */
  label: string;
  /** Heading level 1–6; 0 for the preamble; 1 for every HTML section. */
  level: number;
  /** 1-based first line: the heading line, for a heading section. */
  firstLine: number;
  /** 1-based last line: trailing blank lines belong to no section. */
  lastLine: number;
  /** Length of the section's lines joined with newlines. */
  chars: number;
  /** First sentence of the section's own text, inline markdown stripped; empty when it has none. */
  lead: string;
}

/** The sections of one text, the text itself and the 1-based file line it starts at, so a caller cuts a slice without reading again. */
export interface SectionIndex {
  text: string;
  firstLine: number;
  sections: Section[];
}

export type SectionLookup =
  | { status: "found"; section: Section }
  | { status: "ambiguous"; candidates: Section[] }
  | { status: "unknown" };

export const PREAMBLE_LABEL = "(preamble)";

/** Cap on a lead: `width - 1` characters, then an ellipsis. */
const LEAD_WIDTH = 120;

/** Up to three leading spaces, one to six `#`, then a space or tab or the end of the line. */
const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;

/** The first sentence-ending punctuation followed by a space or the end. */
const SENTENCE_END = /^.*?[.!?](?=\s|$)/;

/** A section's label: `(preamble)` for the preamble, else its label path joined with " > ". */
export function sectionLabel(labelPath: string[]): string {
  return labelPath.length === 0 ? PREAMBLE_LABEL : labelPath.join(" > ");
}

/**
 * Split markdown text into heading-delimited sections, in document order.
 * `firstLine` is the 1-based number of the text's first line in its file.
 */
export function parseSections(text: unknown, firstLine = 1): Section[] {
  if (typeof text !== "string") return [];
  const rawLines = text.split("\n");
  const lines = rawLines.map((line) => line.replace(/\r$/, ""));
  const masked = maskCode(text).split("\n").map((line) => line.replace(/\r$/, ""));

  // Detected on the mask (a fenced `#` line is blank there) and confirmed on
  // the original line (code blanked to spaces cannot open a heading); the
  // heading's text is read from the original line.
  const headings: Array<{ index: number; level: number; text: string }> = [];
  for (let i = 0; i < masked.length; i++) {
    const onMask = ATX_HEADING.exec(masked[i]!);
    const onLine = ATX_HEADING.exec(lines[i]!);
    if (!onMask || !onLine) continue;
    headings.push({ index: i, level: onLine[1]!.length, text: cleanHeading(onLine[2] ?? "") });
  }

  const sections: Section[] = [];
  const firstHeading = headings.length > 0 ? headings[0]!.index : lines.length;
  const preambleStart = firstNonBlank(lines, 0, firstHeading);
  if (preambleStart !== -1) {
    const end = lastNonBlank(lines, preambleStart, firstHeading);
    sections.push(sectionOf(rawLines, lines, masked, [], 0, preambleStart, end, preambleStart, end + 1, base(firstLine)));
  }

  // Stack walk: a heading of level L closes every open section of level ≥ L.
  // Same-text headings under one parent get #2, #3… appended to their text.
  const ends: number[] = new Array(headings.length).fill(-1);
  const labelPaths: string[][] = new Array(headings.length).fill([]);
  const ordinals = new Map<string, number>();
  const open: number[] = []; // indices into `headings`
  for (let k = 0; k < headings.length; k++) {
    const heading = headings[k]!;
    while (open.length > 0 && headings[open[open.length - 1]!]!.level >= heading.level) {
      ends[open.pop()!] = heading.index;
    }
    const parent = open.length > 0 ? open[open.length - 1]! : -1;
    const count = (ordinals.get(`${parent}|${heading.text}`) ?? 0) + 1;
    ordinals.set(`${parent}|${heading.text}`, count);
    labelPaths[k] = [
      ...(parent === -1 ? [] : labelPaths[parent]!),
      count === 1 ? heading.text : `${heading.text}#${count}`,
    ];
    open.push(k);
  }
  for (const k of open) ends[k] = lines.length;

  headings.forEach((heading, k) => {
    // The lead comes from the section's own text: the lines after its heading,
    // before the next heading of any level.
    const ownEnd = k + 1 < headings.length ? headings[k + 1]!.index : lines.length;
    const end = lastNonBlank(lines, heading.index, ends[k]!);
    sections.push(
      sectionOf(
        rawLines,
        lines,
        masked,
        labelPaths[k]!,
        heading.level,
        heading.index,
        end,
        heading.index + 1,
        ownEnd,
        base(firstLine),
      ),
    );
  });
  return sections;
}

/**
 * Slice the readable text of an OKF-HTML document at its heading texts. A
 * line is a heading line when, whitespace collapsed, it equals a heading
 * text; headings are matched in order, each at or after the previous one,
 * and a heading that is no line is skipped, never an error. Every heading
 * line opens a flat section (level 1) down to the last non-blank line before
 * the next heading line.
 */
export function htmlSections(text: unknown, headings: readonly string[] = []): Section[] {
  if (typeof text !== "string") return [];
  const rawLines = text.split("\n");
  const lines = rawLines.map((line) => line.replace(/\r$/, ""));

  const marks: Array<{ index: number; text: string }> = [];
  let cursor = 0;
  for (const heading of Array.isArray(headings) ? headings : []) {
    if (typeof heading !== "string") continue;
    const wanted = collapse(heading);
    if (wanted.length === 0) continue;
    for (let i = cursor; i < lines.length; i++) {
      if (collapse(lines[i]!) === wanted) {
        marks.push({ index: i, text: wanted });
        cursor = i + 1;
        break;
      }
    }
  }

  const sections: Section[] = [];
  const firstMark = marks.length > 0 ? marks[0]!.index : lines.length;
  const preambleStart = firstNonBlank(lines, 0, firstMark);
  if (preambleStart !== -1) {
    const end = lastNonBlank(lines, preambleStart, firstMark);
    sections.push(sectionOf(rawLines, lines, lines, [], 0, preambleStart, end, preambleStart, end + 1, 1));
  }
  const ordinals = new Map<string, number>();
  marks.forEach((mark, k) => {
    const next = k + 1 < marks.length ? marks[k + 1]!.index : lines.length;
    const count = (ordinals.get(mark.text) ?? 0) + 1;
    ordinals.set(mark.text, count);
    const labelPath = [count === 1 ? mark.text : `${mark.text}#${count}`];
    const end = lastNonBlank(lines, mark.index, next);
    sections.push(sectionOf(rawLines, lines, lines, labelPath, 1, mark.index, end, mark.index + 1, next, 1));
  });
  return sections;
}

/**
 * Resolve a section query against the sections, after trimming it. A label
 * that equals the query is found first (labels are unique addresses, so the
 * first of two same-text headings stays reachable); otherwise the sections
 * whose last label component equals the query, or equals it once a trailing
 * `#n` is removed — exactly one is found, several are ambiguous, none unknown.
 * Matching is exact and case-sensitive.
 */
export function findSection(sections: Section[], query: unknown): SectionLookup {
  if (typeof query !== "string") return { status: "unknown" };
  const wanted = query.trim();
  const byLabel = sections.find((section) => section.label === wanted);
  if (byLabel) return { status: "found", section: byLabel };
  const matches = sections.filter((section) => {
    const last = section.labelPath[section.labelPath.length - 1];
    return last !== undefined && (last === wanted || last.replace(/#\d+$/, "").trim() === wanted);
  });
  if (matches.length === 1) return { status: "found", section: matches[0]! };
  return matches.length > 1 ? { status: "ambiguous", candidates: matches } : { status: "unknown" };
}

/** A section's own lines of the index text, joined with newlines. */
export function sliceSection(index: SectionIndex, section: Section): string {
  const offset = index.firstLine - 1;
  return index.text.split("\n").slice(section.firstLine - 1 - offset, section.lastLine - offset).join("\n");
}

/**
 * Collapse whitespace and cut to `width` characters, the last being an
 * ellipsis. The one cut-with-ellipsis in the extension: descriptions, list
 * rows and section leads all use it.
 */
export function truncate(text: string, width: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > width ? `${clean.slice(0, width - 1)}…` : clean;
}

// --- internals -------------------------------------------------------------

function base(firstLine: number): number {
  return Number.isInteger(firstLine) ? firstLine : 1;
}

/**
 * One section from its 0-based line range `[first, last]`; the lead is read
 * from the section's own text, the lines in `[leadFrom, leadTo)`.
 */
function sectionOf(
  rawLines: string[],
  lines: string[],
  masked: string[],
  labelPath: string[],
  level: number,
  first: number,
  last: number,
  leadFrom: number,
  leadTo: number,
  baseLine: number,
): Section {
  return {
    labelPath,
    label: sectionLabel(labelPath),
    level,
    firstLine: baseLine + first,
    lastLine: baseLine + last,
    chars: rawLines.slice(first, last + 1).join("\n").length,
    lead: leadOf(lines, masked, leadFrom, leadTo),
  };
}

/** 0-based first line in [from, to) that is not blank, or -1. */
function firstNonBlank(lines: string[], from: number, to: number): number {
  for (let i = from; i < to; i++) {
    if (lines[i]!.trim().length > 0) return i;
  }
  return -1;
}

/** 0-based last line before `to` that is not blank; `from` must not be blank. */
function lastNonBlank(lines: string[], from: number, to: number): number {
  let last = from;
  for (let i = from; i < to; i++) {
    if (lines[i]!.trim().length > 0) last = i;
  }
  return last;
}

/** ATX content with closing `#`s and inline markdown removed; `(untitled)` when empty. */
function cleanHeading(content: string): string {
  const text = stripInline(content.replace(/[ \t]+#+[ \t]*$/, ""));
  return text.length > 0 ? text : "(untitled)";
}

/**
 * The lead of the lines in [from, to): the first that is not blank in the
 * mask (a code-only line is) and not a table row, its markers and inline
 * markdown dropped, cut after its first sentence.
 */
function leadOf(lines: string[], masked: string[], from: number, to: number): string {
  for (let i = from; i < to; i++) {
    const mask = masked[i]!.trim();
    if (mask.length === 0 || mask.startsWith("|")) continue;
    const plain = stripInline(dropMarkers(lines[i]!));
    const sentence = SENTENCE_END.exec(plain);
    return truncate(sentence ? sentence[0] : plain, LEAD_WIDTH);
  }
  return "";
}

/** List and blockquote markers dropped from the start of a line. */
function dropMarkers(line: string): string {
  let text = line;
  for (;;) {
    const next = text.replace(/^\s*(?:>|[-+*]|\d{1,9}[.)])\s+/, "");
    if (next === text) return text;
    text = next;
  }
}

/**
 * Inline markdown to plain text: a link or image keeps its text, emphasis
 * marks, code backticks and HTML tags go, whitespace collapses. Collapsing
 * is part of the contract: a heading's label is an address, so `## Usage `
 * and `## Usage` must be the same text and take the same ordinal.
 */
function stripInline(text: string): string {
  const plain = text
    .replace(/(!?)\[((?:\\.|[^\\\[\]])*)\]\([ \t]*(<[^>]*>|(?:\\.|[^\s()\\]|\([^)]*\))*)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*\)/g, "$2")
    .replace(/(!?)\[((?:\\.|[^\\\[\]])*)\](?:\[[^\]]*\])?/g, "$2")
    .replace(/<[^>]*>/g, "")
    .replace(/\*{1,3}|~~|`/g, "")
    .replace(/(?<![\w\\])_+|_+(?![\w])/g, "");
  return collapse(plain);
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
