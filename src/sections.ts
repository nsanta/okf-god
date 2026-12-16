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
 * `skeletonLines` renders a document's skeleton from its index (headings,
 * first sentences, list heads, `lang: first line` per fence, table header rows),
 * the low-fidelity copy between an outline and a whole section.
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

/** A list or blockquote marker at the start of a line: `>`, `-`, `+`, `*` or a number with `.` or `)`, then whitespace. */
const LIST_MARKER = /^\s*(?:>|[-+*]|\d{1,9}[.)])\s+/;

/**
 * Split markdown text into heading-delimited sections, in document order.
 * `firstLine` is the 1-based number of the text's first line in its file.
 */
export function parseSections(text: unknown, firstLine = 1): Section[] {
  if (typeof text !== "string") return [];
  const rawLines = text.split("\n");
  const lines = rawLines.map((line) => line.replace(/\r$/, ""));
  const masked = maskCode(text)
    .split("\n")
    .map((line) => line.replace(/\r$/, ""));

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
    sections.push(
      sectionOf(
        rawLines,
        lines,
        masked,
        [],
        0,
        preambleStart,
        end,
        preambleStart,
        end + 1,
        base(firstLine),
      ),
    );
  }

  // Stack walk: a heading of level L closes every open section of level ≥ L.
  // Same-text headings under one parent get #2, #3… appended to their text.
  const ends: number[] = Array.from({ length: headings.length }, () => -1);
  const labelPaths: string[][] = Array.from({ length: headings.length }, () => []);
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
    sections.push(
      sectionOf(rawLines, lines, lines, [], 0, preambleStart, end, preambleStart, end + 1, 1),
    );
  }
  const ordinals = new Map<string, number>();
  marks.forEach((mark, k) => {
    const next = k + 1 < marks.length ? marks[k + 1]!.index : lines.length;
    const count = (ordinals.get(mark.text) ?? 0) + 1;
    ordinals.set(mark.text, count);
    const labelPath = [count === 1 ? mark.text : `${mark.text}#${count}`];
    const end = lastNonBlank(lines, mark.index, next);
    sections.push(
      sectionOf(rawLines, lines, lines, labelPath, 1, mark.index, end, mark.index + 1, next, 1),
    );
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
  return index.text
    .split("\n")
    .slice(section.firstLine - 1 - offset, section.lastLine - offset)
    .join("\n");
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

// --- skeleton ---------------------------------------------------------------

/** One line of a skeleton: its text, and the 1-based file line its element starts at. */
export interface SkeletonLine {
  text: string;
  line: number;
}

export interface SkeletonOptions {
  /** The text is the readable text of an OKF-HTML entry: only the heading and paragraph rules apply. */
  html?: boolean;
}

/** A fence line, as `maskCode` reads it: up to three spaces, three or more backticks or tildes, then its info text. */
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
/** A list item: its indentation, a `-`, `+`, `*` or numbered marker, whitespace, then its text. */
const LIST_ITEM = /^(\s*)(?:[-+*]|\d{1,9}[.)])(\s+)(.*)$/;
/** Three or more of one `-`, `*` or `_`, spaces allowed between. */
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
/** A table separator row: dashes, colons, pipes and spaces, with at least one dash. */
const SEPARATOR_ROW = /^[\s|:-]+$/;
/** A link reference definition on its own line. */
const REFERENCE_DEFINITION = /^ {0,3}\[[^\]]+\]:[ \t]*\S/;

/** How a line of a markdown text sorts in the skeleton walk. */
type LineKind = "blank" | "item" | "continuation" | "other";

/**
 * The skeleton of a document, from its section index: one line per kept
 * element, in document order, trimmed, no blank lines. Empty or non-text
 * input yields nothing; nothing here reads a file.
 *
 * Markdown: a heading is a line the index lists as a section's first line and
 * is kept as written, so the skeleton's headings are exactly the index's. A
 * fenced block is one line, `<lang>: <first body line>` (`code` when the fence
 * names no language, nothing after the colon for an empty block); its fences
 * are read exactly as `maskCode` reads them, so a `#` inside one is code, and
 * the block runs to its closing fence or the end. A table keeps its header row
 * (the next line a separator row) as written and its other rows are dropped. A
 * list keeps the text after the marker of each list's head only — the nearest
 * line above it that is neither blank nor a continuation is not an item, or is
 * one indented less — so a nested list opens and a loose list stays one list. A
 * run of paragraph lines is one line: joined with single spaces, cut after its
 * first sentence, inline markdown kept. Blockquotes, thematic breaks, link
 * reference definitions, HTML comments and continuation lines (the wrapped text
 * of an item or a lazy quote line, until a blank line or a line that starts
 * another block) yield nothing.
 *
 * OKF-HTML readable text carries no markdown: the heading lines of the index as
 * written, and one sentence per run of other non-blank lines; no line is read
 * as a fence, comment, table, quote, break, definition or item.
 */
export function skeletonLines(index: SectionIndex, options: SkeletonOptions = {}): SkeletonLine[] {
  if (typeof index !== "object" || index === null || typeof index.text !== "string") return [];
  const lines = index.text.split("\n").map((line) => line.replace(/\r$/, ""));
  const baseLine = Number.isInteger(index.firstLine) ? index.firstLine : 1;
  const sections = Array.isArray(index.sections) ? index.sections : [];
  const headings = new Set(
    sections.filter((section) => section.level >= 1).map((section) => section.firstLine - baseLine),
  );

  const out: SkeletonLine[] = [];
  let run: number[] = []; // the 0-based lines of the paragraph run being collected
  const flush = (): void => {
    if (run.length === 0) return;
    const plain = run.map((i) => lines[i]!.trim()).join(" ");
    const sentence = SENTENCE_END.exec(plain);
    out.push({ text: sentence ? sentence[0] : plain, line: baseLine + run[0]! });
    run = [];
  };

  if (options.html) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (line.trim().length === 0) {
        flush();
      } else if (headings.has(i)) {
        flush();
        out.push({ text: line.trim(), line: baseLine + i });
      } else {
        run.push(i);
      }
    }
    flush();
    return out;
  }

  const kinds: LineKind[] = [];
  const indents: number[] = [];
  let fence: { char: string; length: number } | undefined;
  let comment = false;
  let continuing = false;
  /** A head of a list: the nearest line above that is neither blank nor a continuation is not an item, or is one indented less. */
  const isHead = (i: number): boolean => {
    let j = i - 1;
    while (j >= 0 && (kinds[j] === "blank" || kinds[j] === "continuation")) j--;
    return j < 0 || kinds[j] !== "item" || indents[j]! < indents[i]!;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const marker = FENCE_LINE.exec(line);
    let kind: LineKind = "other";
    if (fence) {
      // The block's fence lines and body lines yield nothing, to its closing fence.
      if (closesFence(line, fence)) fence = undefined;
    } else if (marker && !(marker[1]![0] === "`" && marker[2]!.includes("`"))) {
      // Opens exactly what `maskCode` blanks: never a backtick fence whose info text has a backtick.
      flush();
      fence = { char: marker[1]![0]!, length: marker[1]!.length };
      const next = lines[i + 1];
      const lang = marker[2]!.trim().split(/\s+/)[0] || "code";
      const first = next === undefined || closesFence(next, fence) ? "" : ` ${next.trim()}`;
      out.push({ text: `${lang}:${first}`, line: baseLine + i });
      continuing = false;
    } else if (headings.has(i)) {
      flush();
      out.push({ text: line.trim(), line: baseLine + i });
      continuing = false;
    } else if (comment) {
      if (line.includes("-->")) comment = false;
    } else if (line.trimStart().startsWith("<!--")) {
      flush();
      comment = !line.includes("-->");
      continuing = false;
    } else if (line.trim().length === 0) {
      kind = "blank";
      flush();
      continuing = false;
    } else if (THEMATIC_BREAK.test(line) || REFERENCE_DEFINITION.test(line)) {
      flush();
      continuing = false;
    } else if (line.trimStart().startsWith(">")) {
      flush();
      continuing = true;
    } else if (LIST_ITEM.test(line)) {
      const item = LIST_ITEM.exec(line)!;
      flush();
      kind = "item";
      indents[i] = item[1]!.length;
      if (isHead(i)) out.push({ text: item[3]!.trim(), line: baseLine + i });
      continuing = true;
    } else if (line.trimStart().startsWith("|")) {
      // A table: only a header row (the next line a separator row) is kept; separator and body rows yield nothing.
      flush();
      if (
        lines[i + 1] !== undefined &&
        SEPARATOR_ROW.test(lines[i + 1]!) &&
        lines[i + 1]!.includes("-")
      ) {
        out.push({ text: line.trim(), line: baseLine + i });
      }
      continuing = false;
    } else if (continuing) {
      kind = "continuation";
    } else {
      run.push(i);
    }
    kinds[i] = kind;
  }
  flush();
  return out;
}

/** Whether `line` closes `fence`, as `maskCode` reads it: the same character, at least as long, no info text. */
function closesFence(line: string, fence: { char: string; length: number }): boolean {
  const marker = FENCE_LINE.exec(line);
  return (
    marker !== null &&
    marker[1]![0] === fence.char &&
    marker[1]!.length >= fence.length &&
    !marker[2]!.trim()
  );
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
    const next = text.replace(LIST_MARKER, "");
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
    .replace(
      /(!?)\[((?:\\.|[^\\[\]])*)\]\([ \t]*(<[^>]*>|(?:\\.|[^\s()\\]|\([^)]*\))*)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*\)/g,
      "$2",
    )
    .replace(/(!?)\[((?:\\.|[^\\[\]])*)\](?:\[[^\]]*\])?/g, "$2")
    .replace(/<[^>]*>/g, "")
    .replace(/\*{1,3}|~~|`/g, "")
    .replace(/(?<![\w\\])_+|_+(?![\w])/g, "");
  return collapse(plain);
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
