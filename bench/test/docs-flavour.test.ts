/**
 * The `--docs` fixture flavours: the flag, the large-document generator and the
 * invariants that must survive inside the larger body. The default flavour's
 * own tests live in fixtures.test.ts; this file covers what `--docs L` adds.
 * The document oracle below is written independently of the generator and of
 * bench/lib/manifest.ts on purpose.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseFrontmatter } from "../../src/frontmatter.ts";
import {
  generateFixture,
  type DocsFlavour,
  type FixtureSize,
  type FixtureSpec,
} from "../lib/fixtures.ts";
import { buildTasks } from "../lib/tasks.ts";
import { parseArgs, UsageError } from "../run.ts";

const ROOT = mkdtempSync(join(tmpdir(), "okf-bench-docs-"));
const SIZES: readonly FixtureSize[] = ["S", "M", "L"];
const SEED = 7;
const byKey = new Map<string, FixtureSpec>();

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

/** Generate a fixture under a fresh directory; repeated calls reuse the tree. */
function generate(size: FixtureSize, seed: number, docs?: DocsFlavour): FixtureSpec {
  const key = `${size}|${seed}|${docs ?? "-"}`;
  const existing = byKey.get(key);
  if (existing) return existing;
  const spec = generateFixture({
    size,
    seed,
    dir: join(ROOT, `gen-${byKey.size}`),
    ...(docs === undefined ? {} : { docs }),
  });
  byKey.set(key, spec);
  return spec;
}

/** Every file under a fixture directory, keyed by its path relative to the directory. */
function tree(dir: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (current: string): void => {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.set(relative(dir, path), readFileSync(path, "utf8"));
    }
  };
  walk(dir);
  return files;
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

/** Inline links of a text, as `./NAME.md`. */
function links(text: string): string[] {
  return [...text.matchAll(/\]\((\.\/[^)]+\.md)\)/g)].map((match) => match[1]!);
}

function wholeWord(haystack: string, word: string): boolean {
  return new RegExp(`\\b${word}\\b`, "i").test(haystack);
}

/** The number of runs of consecutive indices (1 for one contiguous block). */
function runs(indices: readonly number[]): number {
  return indices.filter((value, i) => i === 0 || value !== indices[i - 1]! + 1).length;
}

// --- document oracle ----------------------------------------------------------

const FENCE = /^(`{3,}|~{3,})/;
const DELIMITER_ROW = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

interface Heading {
  /** 0-based line over the whole file, frontmatter included. */
  line: number;
  level: number;
  text: string;
}

interface Shape {
  lines: string[];
  /** 0-based index of the first body line (after the frontmatter). */
  bodyStart: number;
  /** Heading lines outside fenced code blocks, in file order. */
  headings: Heading[];
  fenceLines: number[];
  codeLines: number[];
}

function analyze(raw: string): Shape {
  const lines = raw.split("\n");
  let delimiters = 0;
  let bodyStart = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === "---" && ++delimiters === 2) {
      bodyStart = i + 1;
      break;
    }
  }
  expect(bodyStart, "frontmatter closes").toBeGreaterThan(0);
  const headings: Heading[] = [];
  const fenceLines: number[] = [];
  const codeLines: number[] = [];
  let inCode = false;
  for (let i = bodyStart; i < lines.length; i++) {
    const line = lines[i]!;
    if (FENCE.test(line)) {
      fenceLines.push(i);
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      codeLines.push(i);
      continue;
    }
    const match = /^(#{1,6}) (.+)$/.exec(line);
    if (match) headings.push({ line: i, level: match[1]!.length, text: match[2]!.trim() });
  }
  return { lines, bodyStart, headings, fenceLines, codeLines };
}

/**
 * A heading's section: its own line through the line before the next heading of
 * level <= its own (or EOF).
 */
function sectionLines(shape: Shape, headingIndex: number): string[] {
  const heading = shape.headings[headingIndex]!;
  let end = shape.lines.length;
  for (let h = headingIndex + 1; h < shape.headings.length; h++) {
    if (shape.headings[h]!.level <= heading.level) {
      end = shape.headings[h]!.line;
      break;
    }
  }
  return shape.lines.slice(heading.line, end);
}

function nearestHeadingAbove(shape: Shape, line: number): number {
  let found = -1;
  for (let h = 0; h < shape.headings.length; h++) {
    if (shape.headings[h]!.line < line) found = h;
  }
  expect(found, `a heading above line ${line + 1}`).toBeGreaterThanOrEqual(0);
  return found;
}

function body(shape: Shape): string {
  return shape.lines.slice(shape.bodyStart).join("\n");
}

describe("--docs flag (bench/run.ts parseArgs)", () => {
  it("defaults to S and accepts L in both forms, trimmed and upper-cased", () => {
    expect(parseArgs([]).docs).toBe("S");
    expect(parseArgs(["--docs", "S"]).docs).toBe("S");
    expect(parseArgs(["--docs", "L"]).docs).toBe("L");
    expect(parseArgs(["--docs=L"]).docs).toBe("L");
    expect(parseArgs(["--docs", " l "]).docs).toBe("L");
    // --size keeps meaning the concept count.
    const both = parseArgs(["--size", "M", "--docs", "L"]);
    expect(both.size).toBe("M");
    expect(both.docs).toBe("L");
  });

  it("rejects any other value and a missing value as a usage error that lists the flag", () => {
    const rejected = [["--docs", "M"], ["--docs", "XL"], ["--docs="], ["--docs", ""], ["--docs"]];
    for (const argv of rejected) {
      expect(() => parseArgs(argv), argv.join(" ")).toThrow(UsageError);
    }
    expect(() => parseArgs(["--docs", "M"])).toThrow(/usage error: --docs accepts S, or L/);
    expect(() => parseArgs(["--docs"])).toThrow(/--docs S\|L +[^\n]*\(default S\)/);
  });
});

describe("generateFixture with --docs", () => {
  it("is a function of (size, docs, seed): byte-identical trees, and an omitted docs is S", () => {
    for (const docs of ["S", "L"] as const) {
      const a = generateFixture({ size: "M", seed: 42, dir: join(ROOT, `twice-${docs}-a`), docs });
      const b = generateFixture({ size: "M", seed: 42, dir: join(ROOT, `twice-${docs}-b`), docs });
      expect(a.docs).toBe(docs);
      expect(tree(b.dir)).toEqual(tree(a.dir));
    }
    const omitted = generateFixture({ size: "S", seed: 42, dir: join(ROOT, "omitted") });
    expect(omitted.docs).toBe("S");
    expect(tree(omitted.dir)).toEqual(tree(generate("S", 42, "S").dir));
  });

  it("L differs from S in every docs/{slug}.md only; typed/, .pi/okf.json and docs/index.md are identical", () => {
    const small = tree(generate("S", 42, "S").dir);
    const large = tree(generate("S", 42, "L").dir);
    expect([...large.keys()].sort()).toEqual([...small.keys()].sort());
    let conceptFiles = 0;
    for (const [path, content] of small) {
      if (/^docs\/(?!index\.md$).+\.md$/.test(path)) {
        conceptFiles++;
        expect(large.get(path), path).not.toBe(content);
      } else {
        expect(path).toMatch(/^(typed\/|\.pi\/okf\.json$|docs\/index\.md$)/);
        expect(large.get(path), path).toBe(content);
      }
    }
    expect(conceptFiles).toBe(30);
  });

  it("rejects an unknown flavour", () => {
    expect(() =>
      generateFixture({ size: "S", seed: 1, dir: join(ROOT, "bad"), docs: "XL" as DocsFlavour }),
    ).toThrow(/unknown docs flavour/);
  });

  for (const size of SIZES) {
    it(`size ${size}: every --docs L concept file has the promised shape`, () => {
      const spec = generate(size, SEED, "L");
      const small = generate(size, SEED, "S");
      for (const concept of spec.concepts) {
        const label = `${size}/${concept.file}`;
        const raw = readFileSync(join(spec.dir, concept.file), "utf8");
        const smallShape = analyze(readFileSync(join(small.dir, concept.file), "utf8"));

        // chars: the JS string length of the whole file, frontmatter included.
        // oxlint-disable-next-line eslint/no-control-regex -- ASCII check
        expect(raw, `${label}: ASCII`).toMatch(/^[\x00-\x7F]*$/);
        expect(Buffer.byteLength(raw, "utf8"), `${label}: bytes = chars`).toBe(raw.length);
        expect(raw.length, `${label}: chars`).toBeGreaterThanOrEqual(6_000);
        expect(raw.length, `${label}: chars`).toBeLessThanOrEqual(30_000);

        const shape = analyze(raw);
        const h1s = shape.headings.filter((h) => h.level === 1);
        expect(shape.headings.length, `${label}: heading lines`).toBeGreaterThanOrEqual(8);
        expect(shape.headings.length, `${label}: heading lines`).toBeLessThanOrEqual(20);
        expect(h1s, `${label}: one H1`).toHaveLength(1);
        expect(h1s[0]!.line, `${label}: H1 is the first body line`).toBe(shape.bodyStart);
        expect(h1s[0]!.text).toBe(concept.title);
        shape.headings.forEach((heading, h) => {
          if (heading.level !== 1) expect([2, 3], `${label}: level`).toContain(heading.level);
          if (heading.level === 3) {
            expect(shape.headings[h - 1]!.level, `${label}: H3 under an H2`).toBe(2);
          }
        });

        // Exactly one table: one delimiter row outside fences, under a header row at column 0.
        const inCode = new Set([...shape.fenceLines, ...shape.codeLines]);
        const outside = (predicate: (line: string) => boolean): number[] =>
          shape.lines.flatMap((line, i) =>
            i >= shape.bodyStart && !inCode.has(i) && predicate(line) ? [i] : [],
          );
        const delimiterRows = outside((line) => DELIMITER_ROW.test(line));
        expect(delimiterRows, `${label}: one delimiter row`).toHaveLength(1);
        expect(shape.lines[delimiterRows[0]! - 1], `${label}: header row`).toMatch(/^\|/);
        const tableRows = outside((line) => line.startsWith("|"));
        expect(tableRows.length, `${label}: table rows`).toBeGreaterThan(2);
        expect(runs(tableRows), `${label}: one table`).toBe(1);
        // No thematic break or setext underline outside the code block.
        for (const i of outside((line) => line.trim().length > 0 && /^[-=*_\s]+$/.test(line))) {
          expect(DELIMITER_ROW.test(shape.lines[i]!), `${label}: line ${i + 1}`).toBe(true);
        }
        // Exactly one fenced code block, without a column-0 `#` line inside.
        expect(shape.fenceLines, `${label}: one code block`).toHaveLength(2);
        expect(shape.codeLines.length, `${label}: code lines`).toBeGreaterThan(0);
        expect(
          shape.codeLines.some((i) => shape.lines[i]!.startsWith("#")),
          `${label}: # in code`,
        ).toBe(false);

        // Every fact stands alone on one line of its own H3 section of 500-1,500 chars.
        const factHeadings: number[] = [];
        for (const fact of concept.facts) {
          const factLines = shape.lines.flatMap((line, i) => (line === fact.sentence ? [i] : []));
          expect(factLines, `${label}: ${fact.sentence} alone on a line`).toHaveLength(1);
          const headingIndex = nearestHeadingAbove(shape, factLines[0]!);
          const h3 = shape.headings[headingIndex]!;
          expect(h3.level, `${label}: fact under an H3`).toBe(3);
          factHeadings.push(headingIndex);
          const section = sectionLines(shape, headingIndex).join("\n");
          expect(section.length, `${label}: fact section chars`).toBeGreaterThanOrEqual(500);
          expect(section.length, `${label}: fact section chars`).toBeLessThanOrEqual(1_500);
          // Its own H3: the only controlled sentence in the section is the fact.
          const controlled = (text: string) =>
            text.match(/The \S+ of [^\n]+? is \S+(?: \S+)*\./g) ?? [];
          expect(controlled(section), `${label}: one fact per H3`).toEqual([fact.sentence]);
          // Neither the H2 above nor the H3's own title reveals the fact.
          const h2 = shape.headings[headingIndex - 1]!;
          for (const title of [h2.text, h3.text]) {
            expect(wholeWord(title, fact.metric), `${label}: "${title}" names the metric`).toBe(
              false,
            );
            for (const word of fact.entity.split(/\s+/)) {
              expect(wholeWord(title, word), `${label}: "${title}" names "${word}"`).toBe(false);
            }
          }
        }
        expect(new Set(factHeadings).size, `${label}: own H3 per fact`).toBe(factHeadings.length);

        // The two base-fact H3s are siblings under one H2 (the same H2 title above
        // each): same lines but the fact line.
        const baseFacts = concept.facts.filter((fact) => fact.kind === "base");
        const first = baseFacts[0]!;
        const second = baseFacts[1]!;
        const firstLines = sectionLines(shape, factHeadings[0]!);
        const secondLines = sectionLines(shape, factHeadings[1]!);
        const h2Above = (headingIndex: number) => shape.headings[headingIndex - 1]!;
        expect(h2Above(factHeadings[1]!).text, `${label}: sibling H2`).toBe(
          h2Above(factHeadings[0]!).text,
        );
        expect(secondLines, `${label}: sibling line count`).toHaveLength(firstLines.length);
        const differing = firstLines.flatMap((line, k) => (line === secondLines[k] ? [] : [k]));
        expect(differing, `${label}: siblings differ in the fact line only`).toHaveLength(1);
        expect(firstLines[differing[0]!]).toBe(first.sentence);
        expect(secondLines[differing[0]!]).toBe(second.sentence);

        // Links: exactly the --docs S body's links, verbatim, and nothing else to follow.
        const text = body(shape);
        const smallBody = body(smallShape);
        expect(links(text).sort(), `${label}: links`).toEqual(links(smallBody).sort());
        const pointerLines = smallBody
          .split("\n")
          .filter((line) => /\]\(\.\/[^)]+\.md\)\.$/.test(line));
        for (const pointer of pointerLines) {
          expect(text, `${label}: pointer sentence`).toContain(`\n${pointer}\n`);
        }
        expect(occurrences(text, "]("), `${label}: no other link`).toBe(links(text).length);
        expect(text, `${label}: no reference link`).not.toContain("][");
        expect(/^\[[^\]]+\]:\s/m.test(text), `${label}: no link definition`).toBe(false);
        expect(text, `${label}: no URL`).not.toContain("http");
        expect(text, `${label}: no mailto`).not.toContain("<mailto:");
        expect(text, `${label}: no image`).not.toContain("![");
      }
    });

    it(`size ${size}: keeps the --docs S ground truth, frontmatter and tasks`, () => {
      const large = generate(size, SEED, "L");
      const small = generate(size, SEED, "S");
      expect(large.facts).toEqual(small.facts);
      expect(large.chains).toEqual(small.chains);
      expect(large.counts).toEqual(small.counts);
      expect(large.typed.concepts).toBe(small.typed.concepts);
      expect(large.typed.chains).toEqual(small.typed.chains);
      expect(large.typed.superseded).toEqual(small.typed.superseded);
      expect(large.typed.negativeControls).toEqual(small.typed.negativeControls);
      const strip = (spec: FixtureSpec) =>
        spec.concepts.map(({ body: _body, ...concept }) => {
          void _body;
          return concept;
        });
      expect(strip(large)).toEqual(strip(small));
      for (const concept of large.concepts) {
        const parsedLarge = parseFrontmatter(readFileSync(join(large.dir, concept.file), "utf8"));
        const parsedSmall = parseFrontmatter(readFileSync(join(small.dir, concept.file), "utf8"));
        expect(parsedLarge.ok && parsedSmall.ok, concept.file).toBe(true);
        if (!parsedLarge.ok || !parsedSmall.ok) continue;
        expect(parsedLarge.data).toEqual(parsedSmall.data);
        expect(parsedLarge.body, `${concept.file}: body on disk`).toBe(concept.body);
      }

      // Tasks are the questions, not the shape.
      const k = { kPerSuite: 100 };
      const largeTasks = buildTasks(large, k);
      expect(largeTasks).toEqual(buildTasks(small, k));
      const typedIds = [
        ...largeTasks.typedMultihop,
        ...largeTasks.inForce,
        ...largeTasks.negativeControl,
      ].map((task) => task.id);
      expect(new Set(typedIds).size).toBe(typedIds.length);
      expect(typedIds.length).toBeGreaterThan(0);
    });

    it(`size ${size}: golds stay unique across every .md file of the --docs L tree`, () => {
      const spec = generate(size, SEED, "L");
      const markdown = [...tree(spec.dir)].filter(([path]) => path.endsWith("md"));
      expect(markdown.some(([path]) => path === "docs/index.md")).toBe(true);
      const text = markdown.map(([, content]) => content).join("\n");
      // Every controlled sentence in the tree, wherever it occurs.
      const controlled = [...text.matchAll(/The (\S+) of ([^\n]+?) is (\S+(?: \S+)*)\./g)];
      const sentenceCounts = new Map<string, number>();
      const prefixCounts = new Map<string, number>();
      for (const match of controlled) {
        sentenceCounts.set(match[0], (sentenceCounts.get(match[0]) ?? 0) + 1);
        const prefix = `The ${match[1]} of ${match[2]} is `;
        prefixCounts.set(prefix, (prefixCounts.get(prefix) ?? 0) + 1);
      }
      const seen = (sentence: string) => sentenceCounts.get(sentence) ?? 0;
      const prefixes = (prefix: string) => prefixCounts.get(prefix) ?? 0;
      for (const fact of spec.facts) {
        expect(seen(fact.sentence), fact.sentence).toBe(1);
        expect(prefixes(`The ${fact.metric} of ${fact.entity} is `), fact.sentence).toBe(
          fact.kind === "chain" ? 2 : 1,
        );
      }
      expect(new Set(spec.facts.map((fact) => `${fact.metric}|${fact.entity}`)).size).toBe(
        spec.facts.length,
      );
      for (const chain of spec.chains) {
        const a = markdown.find(([path]) => path === `docs/${chain.aSlug}.md`)![1];
        expect(a, `${chain.id}: A names the question`).not.toContain(
          `The ${chain.metric} of ${chain.entity}`,
        );
      }
      for (const chain of spec.typed.chains) {
        expect(seen(chain.goldFact), chain.goldFact).toBe(1);
        expect(seen(chain.decoyFact), chain.decoyFact).toBe(1);
      }
      for (const pair of spec.typed.superseded) {
        expect(seen(pair.newFact), pair.newFact).toBe(1);
        expect(seen(pair.oldFact), pair.oldFact).toBe(1);
      }
    });
  }
});
