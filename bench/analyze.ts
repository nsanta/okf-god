/**
 * Paired analysis of a benchmark output directory.
 *
 * `summary.md` aggregates per (arm × suite), which hides the only comparison
 * that matters: the same task under both arms, with the same gold. This reads
 * `raw.jsonl`, pairs the two arms task by task (medians over reps), and reports
 * the paired delta plus a sign test, so a reader can see whether a difference
 * survives the per-task spread — which on the realistic fixture is large (the
 * same task costs 8k or 40k tokens depending on the route the model takes).
 *
 * Usage:
 *   npx tsx bench/analyze.ts <out-dir>            # default: the newest bench/results/*
 *   npx tsx bench/analyze.ts <out-dir> --json     # the same numbers, machine-readable
 *
 * Zero dependencies; the same `--experimental-strip-types` constraints as
 * bench/run.ts (no enums, no parameter properties, `import type`).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Arm, RunRecord } from "./run.ts";

const benchDir = fileURLToPath(new URL(".", import.meta.url));

export interface PairedRow {
  taskId: string;
  suite: string;
  /** Medians over the reps each arm ran. */
  okfTokens: number;
  stdTokens: number;
  okfBilled: number;
  stdBilled: number;
  okfWallMs: number;
  stdWallMs: number;
  /** Percent deltas (okf − std) / std; `null` when the standard value is 0. */
  tokensDeltaPct: number | null;
  billedDeltaPct: number | null;
  wallDeltaPct: number | null;
  okfCorrect: number;
  stdCorrect: number;
  reps: number;
  /** Calls to `okf` in the okf-god arm: 0 means the task measured the declarations only. */
  okfCalls: number;
}

export interface PairedReport {
  tasks: PairedRow[];
  /** Median of the per-task percent deltas: the headline, robust to one runaway task. */
  medianTokensDeltaPct: number | null;
  medianBilledDeltaPct: number | null;
  medianWallDeltaPct: number | null;
  /** Tasks where okf-god spent fewer tokens, of the tasks where both arms ran. */
  tokensWins: number;
  billedWins: number;
  wallWins: number;
  pairs: number;
  /** Tasks where the okf-god arm called its own tool at least once. */
  adopted: number;
  okfCorrectTotal: number;
  stdCorrectTotal: number;
  runsTotal: number;
}

/** The median of a non-empty list; the mean of the two middle values for an even count. */
export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error("median of no values");
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Two-sided sign-test p-value: P(|B − n/2| ≥ |k − n/2|) under Binomial(n, 1/2). */
export function signTestP(wins: number, n: number): number | null {
  if (n === 0) return null;
  const tail = (k: number): number => {
    let sum = 0;
    for (let i = 0; i <= k; i++) sum += binomial(n, i);
    return sum / 2 ** n;
  };
  const low = Math.min(wins, n - wins);
  return Math.min(1, 2 * tail(low));
}

function binomial(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let result = 1;
  for (let i = 1; i <= k; i++) result = (result * (n - k + i)) / i;
  return result;
}

const pct = (okf: number, std: number): number | null =>
  std === 0 ? null : ((okf - std) / std) * 100;

/** Pair the arms task by task over the records of one run directory. */
export function analyze(records: readonly RunRecord[]): PairedReport {
  const byTask = new Map<string, Partial<Record<Arm, RunRecord[]>>>();
  for (const record of records) {
    const entry = byTask.get(record.taskId) ?? {};
    const list = entry[record.arm] ?? [];
    list.push(record);
    entry[record.arm] = list;
    byTask.set(record.taskId, entry);
  }

  const tasks: PairedRow[] = [];
  for (const [taskId, entry] of byTask) {
    const okf = entry["okf-god"];
    const std = entry["standard"];
    if (okf === undefined || std === undefined) continue;
    const row: PairedRow = {
      taskId,
      suite: okf[0]!.suite,
      okfTokens: median(okf.map((r) => r.totalTokens)),
      stdTokens: median(std.map((r) => r.totalTokens)),
      okfBilled: median(okf.map((r) => r.billedTokens ?? r.totalTokens)),
      stdBilled: median(std.map((r) => r.billedTokens ?? r.totalTokens)),
      okfWallMs: median(okf.map((r) => r.wallMs)),
      stdWallMs: median(std.map((r) => r.wallMs)),
      tokensDeltaPct: pct(
        median(okf.map((r) => r.totalTokens)),
        median(std.map((r) => r.totalTokens)),
      ),
      billedDeltaPct: pct(
        median(okf.map((r) => r.billedTokens ?? r.totalTokens)),
        median(std.map((r) => r.billedTokens ?? r.totalTokens)),
      ),
      wallDeltaPct: pct(median(okf.map((r) => r.wallMs)), median(std.map((r) => r.wallMs))),
      okfCorrect: okf.filter((r) => r.correct).length,
      stdCorrect: std.filter((r) => r.correct).length,
      reps: Math.min(okf.length, std.length),
      okfCalls: median(okf.map((r) => r.ownToolCalls ?? 0)),
    };
    tasks.push(row);
  }
  tasks.sort((a, b) =>
    a.suite === b.suite ? a.taskId.localeCompare(b.taskId) : a.suite.localeCompare(b.suite),
  );

  const tokens = tasks.map((t) => t.tokensDeltaPct).filter((v): v is number => v !== null);
  const billed = tasks.map((t) => t.billedDeltaPct).filter((v): v is number => v !== null);
  const wall = tasks.map((t) => t.wallDeltaPct).filter((v): v is number => v !== null);
  return {
    tasks,
    medianTokensDeltaPct: tokens.length === 0 ? null : median(tokens),
    medianBilledDeltaPct: billed.length === 0 ? null : median(billed),
    medianWallDeltaPct: wall.length === 0 ? null : median(wall),
    tokensWins: tokens.filter((v) => v < 0).length,
    billedWins: billed.filter((v) => v < 0).length,
    wallWins: wall.filter((v) => v < 0).length,
    pairs: tasks.length,
    adopted: tasks.filter((t) => t.okfCalls > 0).length,
    okfCorrectTotal: records.filter((r) => r.arm === "okf-god" && r.correct).length,
    stdCorrectTotal: records.filter((r) => r.arm === "standard" && r.correct).length,
    runsTotal: records.length,
  };
}

const fixed = (value: number | null, digits = 0): string =>
  value === null ? "—" : `${value >= 0 ? "+" : ""}${value.toFixed(digits)}`;

/** Render the paired report as markdown. */
export function renderPaired(report: PairedReport): string {
  const lines: string[] = [];
  const pTok = signTestP(report.tokensWins, report.pairs);
  const pWall = signTestP(report.wallWins, report.pairs);
  lines.push("## Paired comparison (same task, both arms)", "");
  lines.push(
    `- Pairs: ${report.pairs} tasks; okf-god called its own tool in ${report.adopted} of them.`,
  );
  lines.push(
    `- Median Δ total tokens: ${fixed(report.medianTokensDeltaPct, 1)}% (okf-god − standard); okf-god lower on ${report.tokensWins}/${report.pairs} tasks, sign test p = ${pTok === null ? "—" : pTok.toFixed(3)}.`,
  );
  lines.push(
    `- Median Δ billed tokens: ${fixed(report.medianBilledDeltaPct, 1)}%; lower on ${report.billedWins}/${report.pairs}.`,
  );
  lines.push(
    `- Median Δ wall clock: ${fixed(report.medianWallDeltaPct, 1)}%; faster on ${report.wallWins}/${report.pairs}, sign test p = ${pWall === null ? "—" : pWall.toFixed(3)}.`,
  );
  lines.push(
    `- Correct: okf-god ${report.okfCorrectTotal}/${report.runsTotal / 2} runs, standard ${report.stdCorrectTotal}/${report.runsTotal / 2} runs.`,
  );
  lines.push("");
  lines.push(
    "| Task | Suite | Total tok (Δ%) | Billed tok (Δ%) | Wall (Δ%) | Correct | okf calls |",
  );
  lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: |");
  for (const t of report.tasks) {
    lines.push(
      `| ${t.taskId} | ${t.suite} | ${Math.round(t.okfTokens)} vs ${Math.round(t.stdTokens)} (${fixed(t.tokensDeltaPct)}) | ` +
        `${Math.round(t.okfBilled)} vs ${Math.round(t.stdBilled)} (${fixed(t.billedDeltaPct)}) | ` +
        `${Math.round(t.okfWallMs / 100) / 10}s vs ${Math.round(t.stdWallMs / 100) / 10}s (${fixed(t.wallDeltaPct)}) | ` +
        `${t.okfCorrect}/${t.reps} vs ${t.stdCorrect}/${t.reps} | ${t.okfCalls} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

/** Newest directory under bench/results/ that holds a raw.jsonl. */
function newestResultsDir(): string | undefined {
  const root = join(benchDir, "results");
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return undefined;
  }
  const dirs = entries
    .map((name) => join(root, name))
    .filter((path) => {
      try {
        return statSync(join(path, "raw.jsonl")).isFile();
      } catch {
        return false;
      }
    })
    .sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
  return dirs.at(-1);
}

function readRecords(dir: string): RunRecord[] {
  return readFileSync(join(dir, "raw.jsonl"), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as RunRecord);
}

const isMain =
  process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].replace(/^.*\//, ""));
if (isMain) {
  const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
  const json = process.argv.includes("--json");
  const dir = args[0] ?? newestResultsDir();
  if (dir === undefined) {
    console.error("usage: npx tsx bench/analyze.ts <out-dir> [--json]");
    process.exitCode = 2;
  } else {
    const report = analyze(readRecords(dir));
    console.log(json ? JSON.stringify(report, null, 2) : renderPaired(report));
  }
}
