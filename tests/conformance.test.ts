import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { maskCode } from "../src/graph.ts";
import { parseSections, type Section } from "../src/sections.ts";

/**
 * OKF v0.3 conformance: the matrix (docs/okf-v0.3-conformance.md) against the
 * vendored spec (tests/fixtures/okf-v0.3-SPEC.md), sentence by sentence.
 *
 * The fixture's digests fix the bytes. The extraction below, built on the
 * repo's own `maskCode` and `parseSections`, turns §3–§12 and Appendix B into
 * the normative sentences; the matrix must hold exactly one row per sentence,
 * in spec order, under the clause the extractor found for it. A row that
 * cites a test must cite one that exists — the file under `tests/`, the `it`
 * name as that file writes it — so the Test column cannot go stale.
 *
 * Nothing here is asserted as a count: the digests and the row↔sentence
 * bijection are the guard, so a changed extractor fails on a named sentence,
 * never on a literal nobody remembers. The counts are printed, for a person.
 */

const TESTS = import.meta.dirname;
const ROOT = join(TESTS, "..");
const FIXTURES = join(TESTS, "fixtures");
const MATRIX = join(ROOT, "docs", "okf-v0.3-conformance.md");

/** open-knowledge-format/open-knowledge-format, the commit the fixture is pinned to. */
const COMMIT = "527e81aff55992be21507e97004286789126f88c";

/** SHA-256 of the two vendored files at `COMMIT`; a mismatch is the wrong file. */
const DIGESTS: Readonly<Record<string, string>> = {
  "okf-v0.3-SPEC.md": "a1fcc51be23fce5c1e4e198f0a71af6046a5286503959caa4009311f74fac3f1",
  "okf-v0.3-SPEC.LICENSE": "8c6db340475136df3c1201d458fa5755698eace76e510471ecc9d857d6083dac",
};

// --- extraction --------------------------------------------------------------

type Keyword = "MUST" | "SHOULD" | "MAY" | "SHALL" | "REQUIRED" | "RECOMMENDED" | "OPTIONAL";

const KEYWORDS: readonly Keyword[] = [
  "MUST",
  "SHOULD",
  "MAY",
  "SHALL",
  "REQUIRED",
  "RECOMMENDED",
  "OPTIONAL",
];

/** A whole uppercase keyword is a use; one inside inline code is a mention, and the mask has blanked it. */
const KEYWORD = /\b(MUST|SHOULD|MAY|SHALL|REQUIRED|RECOMMENDED|OPTIONAL)\b/g;

/** A list marker at the start of a line: `>`, `-`, `+`, `*` or a number with `.` or `)`, then whitespace. */
const LIST_MARKER = /^[ \t]*(?:>|[-+*]|\d{1,9}[.)])[ \t]+/;

/** What may sit between a terminator and the whitespace that ends the sentence. */
const CLOSERS = new Set(["*", "_", ")", "]", '"', "'"]);

/** One normative sentence of the spec. */
interface Sentence {
  /** The clause the extractor found: `§5.5`, `Appendix B`, `B.1`. */
  clause: string;
  /** Verbatim, without its list marker or indentation. */
  text: string;
  /** 1-based line of the fixture. */
  line: number;
  /** The keywords it uses, in order. */
  keywords: Keyword[];
}

/** The clause a heading's own label names, when it has one of the four forms; else undefined. */
function clauseOfHeading(section: Section): string | undefined {
  const label = section.labelPath[section.labelPath.length - 1] ?? "";
  if (/^Appendix [A-Z]: /.test(label)) return label.slice(0, label.indexOf(":"));
  const numbered = /^(\d+\.\d+) /.exec(label) ?? /^(\d+)\. /.exec(label);
  if (numbered) return `§${numbered[1]}`;
  const appendixPart = /^([A-Z]\.\d+) /.exec(label);
  return appendixPart ? appendixPart[1] : undefined;
}

/** The `## ` heading (level 2) that names `clause`, by its 0-based line. */
function topHeadingLine(headings: Section[], clause: string): number {
  const index = headings.findIndex(
    (section) => section.level === 2 && clauseOfHeading(section) === clause,
  );
  expect(index, `the fixture's "## ${clause}" heading`).toBeGreaterThanOrEqual(0);
  return headings[index]!.firstLine - 1;
}

/**
 * The sentences of one block: the masked text beside the same character range
 * of the original line, trimmed. On the mask, `.`, `!` or `?` ends a sentence
 * when, past any run of closers, whitespace or the end follows; a `.` between
 * digits ends nothing; whatever follows the last terminator is a sentence too.
 */
function splitSentences(masked: string, line: string, from: number): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let start = from;
  for (let i = from; i < masked.length; i++) {
    const char = masked[i]!;
    if (char !== "." && char !== "!" && char !== "?") continue;
    if (char === "." && isDigit(masked[i - 1]) && isDigit(masked[i + 1])) continue;
    let end = i + 1;
    while (end < masked.length && CLOSERS.has(masked[end]!)) end += 1;
    if (end < masked.length && !/\s/.test(masked[end]!)) continue;
    out.push([masked.slice(start, end), line.slice(start, end).trim()]);
    start = end;
  }
  out.push([masked.slice(start), line.slice(start).trim()]);
  return out.filter(([, text]) => text.length > 0);
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= "0" && char <= "9";
}

/**
 * Every normative sentence of §3–§12 and Appendix B, in document order: one
 * non-blank line of the mask that is not a heading, from the `## 3.` heading
 * up to (not including) `## 13.`, and from `## Appendix B` to the end.
 */
function extractSentences(spec: string): Sentence[] {
  const lines = spec.split("\n");
  const mask = maskCode(spec).split("\n");
  const headings = parseSections(spec).filter((section) => section.level >= 1);
  const headingLines = new Set(headings.map((section) => section.firstLine - 1));

  // The clause in effect at each 0-based line. A heading names its clause when
  // its label has one of the four forms; a heading of any other form leaves it.
  const clauseAt: Array<string | undefined> = Array.from({ length: lines.length }, () => undefined);
  let clause: string | undefined;
  headings.forEach((section, k) => {
    const named = clauseOfHeading(section);
    if (named !== undefined) clause = named;
    const from = section.firstLine - 1;
    const to = k + 1 < headings.length ? headings[k + 1]!.firstLine - 1 : lines.length;
    for (let i = from; i < to; i++) clauseAt[i] = clause;
  });

  const start = topHeadingLine(headings, "§3");
  const stop = topHeadingLine(headings, "§13");
  const appendix = topHeadingLine(headings, "Appendix B");

  const sentences: Sentence[] = [];
  for (let i = 0; i < lines.length; i++) {
    const inSections = start <= i && i < stop;
    if (headingLines.has(i) || (!inSections && i < appendix)) continue;
    const block = mask[i]!;
    if (block.trim().length === 0) continue;
    // The marker and indentation are measured on the original line: it may open
    // with an inline code span, which the mask blanks.
    const from = LIST_MARKER.exec(lines[i]!)?.[0].length ?? 0;
    for (const [masked, text] of splitSentences(block, lines[i]!, from)) {
      const keywords = [...masked.matchAll(KEYWORD)].map((match) => match[1] as Keyword);
      if (keywords.length > 0) {
        sentences.push({ clause: clauseAt[i] ?? "", text, line: i + 1, keywords });
      }
    }
  }
  return sentences;
}

// --- the matrix --------------------------------------------------------------

const STATUSES: readonly string[] = [
  "implemented",
  "partial",
  "not implemented",
  "deferred by §12.2",
  "not applicable",
];

const HEADER = ["Clause", "Sentence", "Rule", "Status", "Where / why", "Test"];

/** A citation: `tests/<file>.test.ts` in backticks, a space, then the `it` name as the file writes it. */
const CITATION = /^`(tests\/[^`]+\.test\.ts)` (.+)$/s;
const FOLLOW_UP = /follow-up: (read|gate)\b/;
const SOURCE_PATH = /src\/[A-Za-z0-9_./-]+\.ts/g;

/** One row of a matrix table: its 1-based line and its six cells. */
interface Row {
  line: number;
  cells: string[];
}

/** A `## ` section of the matrix and the rows of its one table. */
interface MatrixSection {
  title: string;
  rows: Row[];
}

/** The top-level section a clause belongs to: `§5.1` → `§5`, `B.1` → `Appendix B`. */
function topOf(clause: string): string {
  const numbered = /^(§\d+)\.\d+$/.exec(clause);
  if (numbered) return numbered[1]!;
  return /^[A-Z]\.\d+$/.test(clause) ? "Appendix B" : clause;
}

/** The clause a matrix section title names: `§5 — Provenance, trust, and lifecycle` → `§5`. */
function clauseOfTitle(title: string): string {
  return title.split(" — ")[0] ?? title;
}

function cellsOf(line: string): string[] {
  const cells = line.split("|").map((cell) => cell.trim());
  if (cells[0] === "") cells.shift();
  if (cells[cells.length - 1] === "") cells.pop();
  return cells;
}

function isSeparator(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell));
}

/**
 * The matrix's `## ` sections and, for each, the rows of the table whose
 * header row is `HEADER`; every other table is left alone.
 */
function readMatrix(text: string): MatrixSection[] {
  const sections: MatrixSection[] = [];
  let title = "";
  let open: Row[] | undefined; // the rows of the matrix table being read
  text.split("\n").forEach((line, index) => {
    if (line.startsWith("## ")) title = line.slice(3).trim();
    if (!line.startsWith("|")) {
      open = undefined;
      return;
    }
    const cells = cellsOf(line);
    if (cells.join("|") === HEADER.join("|")) {
      open = [];
      sections.push({ title, rows: open });
    } else if (open && !isSeparator(cells)) {
      open.push({ line: index + 1, cells });
    }
  });
  return sections;
}

/** The `it(` names of every test file: `tests/<file>.test.ts` → the names as its source writes them. */
function readTestNames(): Map<string, Set<string>> {
  const names = new Map<string, Set<string>>();
  for (const file of readdirSync(TESTS)
    .filter((name) => name.endsWith(".test.ts"))
    .sort()) {
    const found = new Set<string>();
    for (const match of readFileSync(join(TESTS, file), "utf8").matchAll(
      /^\s*it\(\s*(["'])(.*?)\1/gm,
    )) {
      found.add(match[2]!);
    }
    names.set(`tests/${file}`, found);
  }
  return names;
}

/** `## §3 — Bundle structure` … `## Appendix B — Changes from v0.1 to v0.2`: the audited top-level headings, titled. */
function sectionTitles(spec: string): string[] {
  const titled: string[] = [];
  for (const section of parseSections(spec)) {
    if (section.level !== 2) continue;
    const clause = clauseOfHeading(section);
    const number = /^§(\d+)$/.exec(clause ?? "");
    if (!(clause === "Appendix B" || (number && Number(number[1]) >= 3 && Number(number[1]) <= 12)))
      continue;
    const label = section.labelPath[section.labelPath.length - 1] ?? "";
    titled.push(`${clause} — ${label.replace(/^(?:\d+\.|Appendix [A-Z]:) /, "")}`);
  }
  return titled;
}

/**
 * Every way the matrix falls short of the spec's sentences, each named by
 * its line, its clause or its sentence. An empty list is a whole matrix.
 */
function audit(
  sentences: Sentence[],
  sections: MatrixSection[],
  tests: Map<string, Set<string>>,
): string[] {
  const problems: string[] = [];
  const byKey = new Map(
    sentences.map((sentence) => [`${sentence.clause}\u0000${sentence.text}`, sentence]),
  );
  const seen = new Set<string>();
  const ordered: Sentence[] = [];

  for (const section of sections) {
    for (const row of section.rows) {
      const at = `line ${row.line}`;
      const [clause = "", sentence = "", , status = "", where = "", test = ""] = row.cells;
      if (row.cells.length !== HEADER.length) {
        problems.push(`${at}: ${row.cells.length} cells, not ${HEADER.length}`);
        continue;
      }
      if (topOf(clause) !== clauseOfTitle(section.title)) {
        problems.push(`${at}: clause ${clause} sits under "## ${section.title}"`);
      }
      const extracted = byKey.get(`${clause}\u0000${sentence}`);
      if (!extracted) {
        const elsewhere = sentences.find((candidate) => candidate.text === sentence);
        problems.push(
          elsewhere
            ? `${at}: clause ${clause}, but the extractor found ${elsewhere.clause} for "${sentence}"`
            : `${at}: not an extracted sentence: "${sentence}"`,
        );
      } else if (seen.has(`${clause}\u0000${sentence}`)) {
        problems.push(`${at}: a second row for "${sentence}"`);
      } else {
        seen.add(`${clause}\u0000${sentence}`);
        ordered.push(extracted);
      }

      if (!STATUSES.includes(status)) {
        problems.push(`${at}: unknown status "${status}"`);
      }
      for (const path of where.match(SOURCE_PATH) ?? []) {
        if (!existsSync(join(ROOT, path))) problems.push(`${at}: ${path} does not exist`);
      }
      if (status === "partial" || status === "not implemented") {
        if (!FOLLOW_UP.test(where))
          problems.push(`${at}: ${status} row names no follow-up: read or follow-up: gate`);
      }

      const citations = test
        .split("<br>")
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      if (citations.length === 0) problems.push(`${at}: the Test cell is empty`);
      let cites = 0;
      for (const citation of citations) {
        if (citation === "no test") continue;
        const match = CITATION.exec(citation);
        const names = match ? tests.get(match[1]!) : undefined;
        if (!match || !names) {
          problems.push(`${at}: not a citation under tests/: "${citation}"`);
          continue;
        }
        if (!names.has(match[2]!)) problems.push(`${at}: ${match[1]} has no it("${match[2]}")`);
        cites += 1;
      }
      if (status === "implemented" && cites === 0) {
        problems.push(`${at}: implemented row "${sentence}" cites no test`);
      }
      if (clause === "§11.2" && extracted?.keywords.includes("MUST") && cites === 0) {
        problems.push(`${at}: a §11.2 MUST row cites no test: "${sentence}"`);
      }
    }
  }

  for (const sentence of sentences) {
    if (!seen.has(`${sentence.clause}\u0000${sentence.text}`)) {
      problems.push(
        `no row for ${sentence.clause} (fixture line ${sentence.line}): "${sentence.text}"`,
      );
    }
  }
  // With a whole bijection, the rows are in the spec's order or they are not.
  if (problems.length === 0) {
    ordered.forEach((sentence, index) => {
      if (sentences[index] !== sentence) {
        problems.push(`"${sentence.text}" is out of spec order (fixture line ${sentence.line})`);
      }
    });
  }
  return problems;
}

// --- the tests ---------------------------------------------------------------

describe("OKF v0.3 conformance (docs/okf-v0.3-conformance.md)", () => {
  const spec = readFileSync(join(FIXTURES, "okf-v0.3-SPEC.md"), "utf8");

  it("pins SPEC.md and its license byte for byte at the vendored commit", () => {
    for (const [name, digest] of Object.entries(DIGESTS)) {
      const hash = createHash("sha256")
        .update(readFileSync(join(FIXTURES, name)))
        .digest("hex");
      expect(hash, `${name} at ${COMMIT}`).toBe(digest);
    }
  });

  it("holds one row per normative sentence of §3–§12 and Appendix B, in spec order, citing tests that exist", () => {
    const sentences = extractSentences(spec);
    const sections = readMatrix(readFileSync(MATRIX, "utf8"));
    const rows = sections.flatMap((section) => section.rows);

    // Printed, never asserted: the digests and the bijection are the guard.
    const keywords: Record<string, number> = {};
    const clauses: Record<string, number> = {};
    let uses = 0;
    for (const sentence of sentences) {
      clauses[sentence.clause] = (clauses[sentence.clause] ?? 0) + 1;
      for (const keyword of sentence.keywords) {
        keywords[keyword] = (keywords[keyword] ?? 0) + 1;
        uses += 1;
      }
    }
    const tally: Record<string, number> = {};
    for (const row of rows) tally[row.cells[3] ?? ""] = (tally[row.cells[3] ?? ""] ?? 0) + 1;
    console.log(
      `Conformance: ${sentences.length} normative sentences, ${uses} keywords (${KEYWORDS.map(
        (keyword) => `${keyword} ${keywords[keyword] ?? 0}`,
      ).join(", ")})`,
    );
    console.log(
      `Clauses: ${Object.entries(clauses)
        .map(([clause, count]) => `${clause} ${count}`)
        .join(" · ")}`,
    );
    console.log(
      `Matrix: ${rows.length} rows — ${STATUSES.map((status) => `${status} ${tally[status] ?? 0}`).join(" · ")}`,
    );

    expect(
      sections.map((section) => section.title),
      "the matrix's audited sections",
    ).toEqual(sectionTitles(spec));
    expect(audit(sentences, sections, readTestNames())).toEqual([]);
  });
});
