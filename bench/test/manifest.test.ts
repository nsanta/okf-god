/**
 * bench/lib/manifest.ts: the gold section per task, read back from the
 * generated files, on both document flavours. The expected values are
 * recomputed here from the files with a scan of our own.
 */
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { generateFixture, type DocsFlavour, type FixtureSpec } from "../lib/fixtures.ts";
import { buildManifest, type ManifestEntry } from "../lib/manifest.ts";
import { ALL_SUITES, buildTasks, type Suite, type TaskSpec } from "../lib/tasks.ts";

const ROOT = mkdtempSync(join(tmpdir(), "okf-bench-manifest-"));
const FLAVOURS: readonly DocsFlavour[] = ["S", "L"];

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

/** A size-M fixture with every task selected, in the runner's fixed suite order. */
function flavour(docs: DocsFlavour): { spec: FixtureSpec; tasks: TaskSpec[] } {
  const spec = generateFixture({ size: "M", seed: 7, dir: join(ROOT, docs), docs });
  const set = buildTasks(spec, { kPerSuite: 100 });
  const bySuite: Record<Suite, TaskSpec[]> = {
    "fact-qa": set.factQa,
    "multi-hop": set.multiHop,
    "typed-multihop": set.typedMultihop,
    "in-force": set.inForce,
    "negative-control": set.negativeControl,
    procedural: set.procedural,
    hostile: set.hostile,
  };
  return { spec, tasks: ALL_SUITES.flatMap((suite) => bySuite[suite]) };
}

const built = Object.fromEntries(FLAVOURS.map((docs) => [docs, flavour(docs)])) as Record<
  DocsFlavour,
  ReturnType<typeof flavour>
>;
const entriesOf = Object.fromEntries(
  FLAVOURS.map((docs) => {
    const { spec, tasks } = built[docs];
    return [docs, buildManifest(spec, tasks).tasks];
  }),
) as Record<DocsFlavour, ManifestEntry[]>;

// --- oracle -------------------------------------------------------------------

interface Heading {
  /** 0-based line over the whole file. */
  line: number;
  level: number;
  text: string;
}

function headingsOf(lines: readonly string[]): Heading[] {
  const headings: Heading[] = [];
  let inCode = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^(`{3,}|~{3,})/.test(line)) inCode = !inCode;
    else if (!inCode) {
      const match = /^(#{1,6}) (.+)$/.exec(line);
      if (match) headings.push({ line: i, level: match[1]!.length, text: match[2]!.trim() });
    }
  }
  return headings;
}

/**
 * The path requirement 6 defines: nearest-above headings of strictly lower
 * level, from the file's first heading down.
 */
function expectedPath(headings: readonly Heading[], goldLine: number): string[] {
  const index = headings.findIndex((h) => h.line === goldLine);
  expect(index, `line ${goldLine + 1} is a heading`).toBeGreaterThanOrEqual(0);
  const path: string[] = [];
  let current = headings[index]!;
  for (let h = index - 1; h >= 0; h--) {
    if (headings[h]!.level < current.level) {
      path.unshift(headings[h]!.text);
      current = headings[h]!;
    }
  }
  path.push(headings[index]!.text);
  if (index > 0 && path[0] !== headings[0]!.text) path.unshift(headings[0]!.text);
  return path;
}

describe("buildManifest", () => {
  it("writes one entry per task in task order, with gold null exactly for negative controls", () => {
    for (const docs of FLAVOURS) {
      const { tasks } = built[docs];
      const entries = entriesOf[docs];
      expect(entries.map((entry) => [entry.id, entry.suite])).toEqual(
        tasks.map((task) => [task.id, task.suite]),
      );
      expect(
        entries.every((entry) => (entry.gold === null) === (entry.suite === "negative-control")),
      ).toBe(true);
      expect(entries.filter((entry) => entry.gold === null).length).toBeGreaterThan(0);
      expect(Object.keys(entries[0]!).sort()).toEqual(["gold", "id", "suite"]);
    }
  });

  for (const docs of FLAVOURS) {
    it(`--docs ${docs}: every gold section matches the file on disk`, () => {
      const { spec, tasks } = built[docs];
      for (const entry of entriesOf[docs]) {
        if (entry.gold === null) continue;
        const gold = entry.gold;
        const task = tasks.find((t) => t.id === entry.id)!;
        const file = join(spec.dir, gold.file);
        expect(existsSync(file), `${entry.id}: ${gold.file}`).toBe(true);
        const lines = readFileSync(file, "utf8").split("\n");
        const headings = headingsOf(lines);

        // startLine is a heading whose text closes headingPath, at the level the flavour implies.
        const goldHeading = headings.find((h) => h.line === gold.startLine - 1);
        expect(goldHeading, `${entry.id}: startLine is a heading`).toBeDefined();
        expect(goldHeading!.text).toBe(gold.headingPath.at(-1));
        expect(gold.headingPath).toEqual(expectedPath(headings, gold.startLine - 1));
        const onLargeDocs = docs === "L" && gold.file.startsWith("docs/");
        expect(goldHeading!.level, `${entry.id}: level`).toBe(onLargeDocs ? 3 : 1);

        // The lines startLine-endLine hold the gold sentence; chars is their joined length.
        const section = lines.slice(gold.startLine - 1, gold.endLine);
        expect(section.join("\n").length, `${entry.id}: chars`).toBe(gold.chars);
        expect(
          section.some((line) => line.includes(` is ${task.gold}.`)),
          `${entry.id}: gold`,
        ).toBe(true);
        expect(gold.chars).toBeGreaterThan(0);
        if (onLargeDocs) expect(gold.chars).toBeGreaterThanOrEqual(500);

        // The line after endLine, when there is one, is a heading of level <= the gold heading's.
        if (gold.endLine < lines.length) {
          const next = headings.find((h) => h.line === gold.endLine);
          expect(next, `${entry.id}: line ${gold.endLine + 1} is a heading`).toBeDefined();
          expect(next!.level).toBeLessThanOrEqual(goldHeading!.level);
        }
      }
    });
  }

  it("points every suite at its gold file: the base fact's, C's, the typed C's or the current file's", () => {
    for (const docs of FLAVOURS) {
      const { spec } = built[docs];
      for (const entry of entriesOf[docs]) {
        if (entry.gold === null) continue;
        const file = entry.gold.file;
        if (entry.suite === "fact-qa") {
          const fact = spec.facts.find((f) => `fact-qa-${f.conceptSlug}-${f.metric}` === entry.id)!;
          expect(file).toBe(`docs/${fact.conceptSlug}.md`);
          expect(readFileSync(join(spec.dir, file), "utf8")).toContain(fact.sentence);
        } else if (entry.suite === "multi-hop") {
          const chain = spec.chains.find((c) => `multi-hop-${c.id}` === entry.id)!;
          expect(file).toBe(`docs/${chain.cSlug}.md`);
        } else if (entry.suite === "typed-multihop") {
          const chain = spec.typed.chains.find((c) => `typed-multihop-${c.id}` === entry.id)!;
          expect(file).toBe(`typed/${chain.cSlug}.md`);
        } else {
          const pair = spec.typed.superseded.find((p) => `in-force-${p.id}` === entry.id)!;
          expect(file).toBe(`typed/${pair.newSlug}.md`);
        }
      }
    }
  });

  it('on --docs S the gold is the # Facts section, [title, "Facts"]; typed entries are the same on both flavours', () => {
    for (const entry of entriesOf.S) {
      if (entry.gold === null) continue;
      expect(entry.gold.headingPath).toHaveLength(2);
      expect(entry.gold.headingPath[1]).toBe("Facts");
    }
    const typed = (entries: ManifestEntry[]) =>
      entries.filter((entry) => entry.gold?.file.startsWith("typed/"));
    expect(typed(entriesOf.L)).toEqual(typed(entriesOf.S));
    expect(typed(entriesOf.L).length).toBeGreaterThan(0);
    // Every suite the synthetic fixture builds is present, so the checks above covered each case.
    // (`procedural` belongs to the realistic fixture, lib/realistic.ts.)
    expect(new Set(entriesOf.L.map((entry) => entry.suite))).toEqual(
      new Set(ALL_SUITES.filter((suite) => suite !== "procedural" && suite !== "hostile")),
    );
  });

  it("fails loudly for a task that resolves to no record or to more than one", () => {
    const { spec, tasks } = built.L;
    const fact = tasks.find((task) => task.suite === "fact-qa")!;
    expect(() => buildManifest(spec, [{ ...fact, id: "fact-qa-nosuch-slug-quota" }])).toThrow(
      /buildManifest: task fact-qa-nosuch-slug-quota resolves to no base fact/,
    );
    const control = tasks.find((task) => task.suite === "negative-control")!;
    expect(() =>
      buildManifest(spec, [{ ...control, id: "negative-control-typed-nosuch-neg" }]),
    ).toThrow(/resolves to no negative control/);
    const hop = tasks.find((task) => task.suite === "multi-hop")!;
    const its = spec.chains.find((chain) => `multi-hop-${chain.id}` === hop.id)!;
    const duplicated = { ...spec, chains: [...spec.chains, its] };
    expect(() => buildManifest(duplicated, [hop])).toThrow(
      new RegExp(`task ${hop.id} resolves to 2 chains`),
    );
  });

  it("fails naming the task and the file when the gold sentence is not found exactly once", () => {
    // Not on disk: the record points at a sentence the file does not hold.
    const { spec } = built.L;
    const first = spec.facts[0]!;
    const task: TaskSpec = {
      id: `fact-qa-${first.conceptSlug}-${first.metric}`,
      suite: "fact-qa",
      prompt: "p",
      gold: first.value,
    };
    const altered = {
      ...spec,
      facts: spec.facts.map((f, i) =>
        i === 0 ? { ...f, sentence: "The quota of nowhere is none." } : f,
      ),
    };
    expect(() => buildManifest(altered, [task])).toThrow(
      new RegExp(`task ${task.id}: gold sentence found 0 times in docs/${first.conceptSlug}\\.md`),
    );
    // Twice on disk: a second copy of the sentence in the expected file.
    const dir = join(ROOT, "twice");
    const copy = generateFixture({ size: "S", seed: 7, dir, docs: "L" });
    const copyFact = copy.facts[0]!;
    const copyTask: TaskSpec = {
      id: `fact-qa-${copyFact.conceptSlug}-${copyFact.metric}`,
      suite: "fact-qa",
      prompt: "p",
      gold: copyFact.value,
    };
    const file = join(dir, "docs", `${copyFact.conceptSlug}.md`);
    appendFileSync(file, `\n${copyFact.sentence}\n`, "utf8");
    expect(() => buildManifest(copy, [copyTask])).toThrow(
      new RegExp(
        `task ${copyTask.id}: gold sentence found 2 times in docs/${copyFact.conceptSlug}\\.md`,
      ),
    );
  });
});
