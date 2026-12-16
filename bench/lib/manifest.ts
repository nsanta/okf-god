/**
 * Per-task manifest of the gold section: the file, heading path, 1-based line
 * range and chars of the section a correct answer must read. Its `chars` is
 * the "needed tokens" denominator of the reading-efficiency metric (issue #4).
 *
 * One entry per task, in the order the tasks are given. Each task is resolved
 * against the ground truth by suite and id, built the way tasks.ts builds ids;
 * the gold sentence is then located in its file as written on disk, never from
 * generator bookkeeping. A task that resolves to no record or to more than one,
 * or whose gold sentence is not found exactly once in its file, is a hard
 * error; only a negative-control task has `gold: null`.
 *
 * Deterministic (no clock, RNG or directory order). At runtime the module needs
 * nothing beyond `node:` builtins (the imports below are types only), so the
 * runner can build the manifest from a fresh checkout without node_modules.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FixtureSpec } from "./fixtures.ts";
import type { Suite, TaskSpec } from "./tasks.ts";

export interface GoldSection {
  /** Fixture-relative file, e.g. "docs/x.md"; resolves under plan.json's fixture.dir. */
  file: string;
  /** Heading texts from the file's first heading down to the gold heading. */
  headingPath: string[];
  /** 1-based line of the gold heading over the whole file, frontmatter included. */
  startLine: number;
  /** The line before the next heading of level <= the gold heading's, or lines.length at EOF. */
  endLine: number;
  /** Length of the section text, `lines.slice(startLine - 1, endLine).join("\n")`. */
  chars: number;
}

export interface ManifestEntry {
  id: string;
  suite: Suite;
  /** Null only for a negative-control task, which has no gold sentence. */
  gold: GoldSection | null;
}

export interface Manifest {
  tasks: ManifestEntry[];
}

/** A heading line: outside a fenced code block, column 0, one to six `#`, a space and a title. */
interface Heading {
  /** 0-based line index. */
  line: number;
  level: number;
  text: string;
}

/** A fence line (column 0, three or more backticks or tildes) toggles "inside code". */
const FENCE = /^(`{3,}|~{3,})/;
const ATX_HEADING = /^(#{1,6}) (.+)$/;

/** The heading lines of a file, in order; lines inside a fenced code block are skipped. */
function scanHeadings(lines: readonly string[]): Heading[] {
  const headings: Heading[] = [];
  let inCode = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (FENCE.test(line)) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const match = ATX_HEADING.exec(line);
    if (match) headings.push({ line: i, level: match[1]!.length, text: match[2]!.trim() });
  }
  return headings;
}

/** The gold sentence and the file it is expected in, once per task. */
interface GoldRecord {
  sentence: string;
  file: string;
}

function exactlyOne<T>(records: readonly T[], task: TaskSpec, what: string): T {
  if (records.length === 0) {
    throw new Error(`buildManifest: task ${task.id} resolves to no ${what}`);
  }
  if (records.length > 1) {
    throw new Error(`buildManifest: task ${task.id} resolves to ${records.length} ${what}s`);
  }
  return records[0]!;
}

/** Resolve a task against the ground truth by suite and id; null for a negative control. */
function resolveRecord(spec: FixtureSpec, task: TaskSpec): GoldRecord | null {
  switch (task.suite) {
    case "fact-qa": {
      const fact = exactlyOne(
        spec.facts.filter(
          (f) => f.kind === "base" && `fact-qa-${f.conceptSlug}-${f.metric}` === task.id,
        ),
        task,
        "base fact",
      );
      return { sentence: fact.sentence, file: `docs/${fact.conceptSlug}.md` };
    }
    case "multi-hop": {
      const chain = exactlyOne(
        spec.chains.filter((c) => `multi-hop-${c.id}` === task.id),
        task,
        "chain",
      );
      return { sentence: chain.goldFact, file: `docs/${chain.cSlug}.md` };
    }
    case "typed-multihop": {
      const chain = exactlyOne(
        spec.typed.chains.filter((c) => `typed-multihop-${c.id}` === task.id),
        task,
        "typed chain",
      );
      return { sentence: chain.goldFact, file: `typed/${chain.cSlug}.md` };
    }
    case "in-force": {
      const pair = exactlyOne(
        spec.typed.superseded.filter((p) => `in-force-${p.id}` === task.id),
        task,
        "typed pair",
      );
      return { sentence: pair.newFact, file: `typed/${pair.newSlug}.md` };
    }
    case "negative-control": {
      exactlyOne(
        spec.typed.negativeControls.filter((c) => `negative-control-${c.slug}` === task.id),
        task,
        "negative control",
      );
      return null;
    }
    case "procedural":
    case "hostile": {
      // The synthetic fixture has no procedural tasks (lib/realistic.ts owns the suite).
      throw new Error(
        `buildManifest: task ${task.id} is a ${task.suite} task, which the synthetic fixture never builds`,
      );
    }
  }
}

/** Locate the gold sentence in its file as written on disk and measure its section. */
function locateGold(taskId: string, dir: string, record: GoldRecord): GoldSection {
  const lines = readFileSync(join(dir, record.file), "utf8").split("\n");

  let goldLine = -1;
  let occurrences = 0;
  for (let i = 0; i < lines.length; i++) {
    const found = lines[i]!.split(record.sentence).length - 1;
    occurrences += found;
    if (found > 0) goldLine = i;
  }
  if (occurrences !== 1) {
    throw new Error(
      `buildManifest: task ${taskId}: gold sentence found ${occurrences} times in ${record.file}`,
    );
  }

  const headings = scanHeadings(lines);
  let goldIndex = -1;
  for (let h = headings.length - 1; h >= 0; h--) {
    if (headings[h]!.line < goldLine) {
      goldIndex = h;
      break;
    }
  }
  if (goldIndex < 0) {
    throw new Error(
      `buildManifest: task ${taskId}: no heading above the gold sentence in ${record.file}`,
    );
  }
  const gold = headings[goldIndex]!;

  // The chain of nearest-above headings of strictly lower level, down to the
  // gold heading; it opens with the file's first heading even when the gold
  // heading does not sit below a lower level (the `# Facts` case).
  const headingPath: string[] = [];
  let current = gold;
  let fromFirst = goldIndex === 0;
  for (let h = goldIndex - 1; h >= 0; h--) {
    const heading = headings[h]!;
    if (heading.level < current.level) {
      headingPath.unshift(heading.text);
      current = heading;
      if (h === 0) fromFirst = true;
    }
  }
  headingPath.push(gold.text);
  if (!fromFirst) headingPath.unshift(headings[0]!.text);

  let endLine = lines.length;
  for (let h = goldIndex + 1; h < headings.length; h++) {
    if (headings[h]!.level <= gold.level) {
      endLine = headings[h]!.line;
      break;
    }
  }
  const startLine = gold.line + 1;
  return {
    file: record.file,
    headingPath,
    startLine,
    endLine,
    chars: lines.slice(startLine - 1, endLine).join("\n").length,
  };
}

/** Build the manifest of `tasks` (the ordered selection tasks.json is written from). */
export function buildManifest(spec: FixtureSpec, tasks: readonly TaskSpec[]): Manifest {
  return {
    tasks: tasks.map((task) => {
      const record = resolveRecord(spec, task);
      return {
        id: task.id,
        suite: task.suite,
        gold: record === null ? null : locateGold(task.id, spec.dir, record),
      };
    }),
  };
}

/**
 * Locate one gold sentence in `file` under `dir` and measure its section — the
 * same locator the synthetic manifest uses, exported for the realistic fixture
 * (lib/realistic.ts), whose gold records are a checked-in table.
 */
export function locateGoldSection(
  taskId: string,
  dir: string,
  file: string,
  sentence: string,
): GoldSection {
  return locateGold(taskId, dir, { sentence, file });
}
