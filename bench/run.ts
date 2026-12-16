/**
 * okf-god benchmark runner (wave B): drives `pi` headlessly over a synthetic
 * OKF fixture and compares the `standard` arm (default pi tools) against the
 * `okf-god` arm (extension loaded) using byte-identical prompts.
 *
 * Usage:
 *   node --experimental-strip-types bench/run.ts                 # print the plan, exit 0
 *   node --experimental-strip-types bench/run.ts --dry-run \
 *        --out /tmp/okf-bench-dry                                # + fixture/tasks into --out
 *   node --experimental-strip-types bench/run.ts --yes           # live run (real API tokens)
 *   node --experimental-strip-types bench/run.ts --yes --warm    # live run, cache-warm regime
 *
 * Verified pi contract (pi 1.2.0; see bench/README.md):
 * - Base flags BOTH arms: -ne -ns -nc --no-session --offline --mode json
 *   --model <id> --thinking <lvl> -p <prompt>; the okf-god arm adds
 *   -e <repoRoot>/src/index.ts.
 * - Spawn cwd is the fixture workspace; stdin is ignored (a held-open stdin
 *   blocks pi). pi has no timeout flag, so the harness SIGTERMs after
 *   --timeout-ms (SIGKILL escalation) and records the run as timedOut.
 * - Exit 0 = success; 1 = error/aborted/length, where stdout may still carry
 *   partial events. Every run is parsed (parseEventStream) and scored
 *   (scoreRun) from whatever stdout was produced; exitCode and stopReason are
 *   recorded either way.
 * - --warm adds a fixed warm-up prompt (WARM_UP_PROMPT) before the measured
 *   prompt, as a second `-p` pair: print mode runs every supplied message as
 *   a prompt of one session. The stats are those of the last segment with
 *   records (split at `agent_settled`) and wallMs runs from that first
 *   `agent_settled` to process close, so both cover the measured prompt alone;
 *   the kill timeout still covers the whole process.
 *
 * Outputs under --out: raw.jsonl (one record per run, flushed per run so
 * partial results survive a crash), raw.csv (same data, quoted), summary.md
 * (per arm x suite stats, two-arm delta table, honesty notes), plan.json
 * (resolved matrix), tasks.json (prompts + golds), manifest.json (the gold
 * section per task), workspace/ (fixture kept for inspection).
 *
 * Zero new dependencies: node:child_process, node:fs, node:fs/promises,
 * node:path, node:url, and hand-parsed process.argv. Must stay
 * `--experimental-strip-types` safe: no enums, no parameter properties,
 * `import type` for type-only imports.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { accessSync, constants as fsConstants, existsSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  chainCountFor,
  generateFixture,
  negativeControlCountFor,
  SIZE_CONCEPTS,
  supersededPairCountFor,
  typedChainCountFor,
} from "./lib/fixtures.ts";
import { buildManifest } from "./lib/manifest.ts";
import { buildTasks } from "./lib/tasks.ts";
import { scoreRun } from "./lib/score.ts";
import { parseEventStream } from "./lib/usage.ts";
import {
  REALISTIC_FILES,
  REALISTIC_SUITES,
  buildRealisticManifest,
  buildRealisticTasks,
  copyRealisticFixture,
  countRealisticConcepts,
  realisticCounts,
} from "./lib/realistic.ts";
import type { DocsFlavour, FixtureSize, FixtureSpec } from "./lib/fixtures.ts";
import type { Manifest } from "./lib/manifest.ts";
import { ALL_SUITES, DEFAULT_SUITES, type Suite, type TaskSpec } from "./lib/tasks.ts";
import type { ToolStat } from "./lib/usage.ts";

/** Repo root: parent of bench/ (this file lives at <repo>/bench/run.ts). */
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/**
 * `--guided`: the sentence appended to every measured prompt of the arm that has
 * the tool. It separates capability ("can the tool answer?") from adoption ("does
 * the model reach for it?"), which is the difference the 0-of-51 runs exposed.
 */
export const GUIDED_INSTRUCTION =
  'Use the okf tool: okf { operation: "find", query: "<the question>" } returns the section that answers it.';

/** How the plan, plan.json and summary.md name the realistic fixture. */
const REALISTIC_LABEL = "realistic — Northwind Payments (bench/fixtures/realistic)";

/** Installed pi cli.js used when `pi` is not on PATH (invoked via node). */
export const FALLBACK_PI_CLI =
  "/home/nicolas/.local/share/mise/installs/node/22.23.2/lib/node_modules/@earendil-works/pi-coding-agent/dist/cli.js";

export type Arm = "standard" | "okf-god";
export type ArmsMode = "both" | "standard" | "okf-god";

/** `synthetic`: the generated fixture (lib/fixtures.ts). `realistic`: the checked-in Northwind Payments bundle (lib/realistic.ts). */
export type FixtureKind = "synthetic" | "realistic";

export const DEFAULTS = {
  size: "S" as FixtureSize,
  docs: "S" as DocsFlavour,
  fixture: "synthetic" as FixtureKind,
  reps: 3,
  model: "nan/glm5.3-flash",
  thinking: "off",
  k: 8,
  armsMode: "both" as ArmsMode,
  seed: 42,
  timeoutMs: 180_000,
  piFlag: "pi",
};

// ---------------------------------------------------------------------------
// Pure helpers (exported for bench/test/run.unit.test.ts; no pi spawns here).
// ---------------------------------------------------------------------------

export interface PiCommand {
  /** Executable to spawn (absolute path, or a bare name left to PATH). */
  file: string;
  /** Arguments inserted before pi's own argv (cli.js path when run via node). */
  prefixArgs: string[];
  /** True when this is the hardcoded installed-cli.js fallback. */
  isFallback: boolean;
}

/**
 * Resolve how to invoke pi.
 * - Explicit path containing "/": used directly, or via node when it ends in .js.
 * - Bare name (default "pi"): searched on `pathEnv`; if not found, the
 *   hardcoded installed cli.js is used via node.
 * `fileExists` is injected for testability; `nodeBinary` defaults to process.execPath.
 */
export function resolvePiBinary(opts: {
  piFlag: string;
  pathEnv: string | undefined;
  fileExists: (path: string) => boolean;
  nodeBinary?: string;
}): PiCommand {
  const node = opts.nodeBinary ?? process.execPath;
  if (opts.piFlag.includes("/")) {
    if (opts.piFlag.endsWith(".js")) {
      return { file: node, prefixArgs: [opts.piFlag], isFallback: false };
    }
    return { file: opts.piFlag, prefixArgs: [], isFallback: false };
  }
  const dirs = (opts.pathEnv ?? "").split(":").filter((dir) => dir.length > 0);
  for (const dir of dirs) {
    const candidate = join(dir, opts.piFlag);
    if (opts.fileExists(candidate)) {
      return { file: candidate, prefixArgs: [], isFallback: false };
    }
  }
  return { file: node, prefixArgs: [FALLBACK_PI_CLI], isFallback: true };
}

export interface PiArgOptions {
  model: string;
  thinking: string;
  extensionPath: string;
}

/**
 * Warm-up prompt of the `--warm` regime: the same bytes for both arms and
 * for every invocation of a comparison. It asks for a one-word reply and no
 * tool use, so at most the fixed prefix (system prompt and tool declarations)
 * can be served from the provider's prompt cache on the measured prompt. It
 * starts with neither `-` nor `@`, which pi would not take as a message.
 */
export const WARM_UP_PROMPT = "Reply with exactly the one word OK. Do not call any tool.";

/**
 * Exact pi argv for one arm. Base hygiene flags are shared by BOTH arms; the
 * okf-god arm inserts the extension pair (`-e <path>`). The prompt is passed
 * through unchanged, so callers guarantee byte-identical prompts across arms.
 * With `warm`, the pair `-p WARM_UP_PROMPT` is inserted immediately before the
 * final `-p <prompt>` pair: print mode runs every supplied message as a prompt
 * of one session, so the warm-up precedes the measured prompt and the cold
 * and warm argv differ by exactly that pair.
 */
export function buildPiArgs(
  arm: Arm,
  prompt: string,
  opts: PiArgOptions,
  warm: boolean = false,
): string[] {
  const args: string[] = ["-ne", "-ns", "-nc", "--no-session", "--offline"];
  if (arm === "okf-god") {
    args.push("-e", opts.extensionPath);
  }
  args.push("--mode", "json", "--model", opts.model, "--thinking", opts.thinking);
  if (warm) args.push("-p", WARM_UP_PROMPT);
  args.push("-p", prompt);
  return args;
}

/**
 * Arm execution order for one rep: even reps run standard first, odd reps run
 * okf-god first, cancelling order effects. Single-arm modes keep their order.
 */
export function armOrderForRep(rep: number, arms: readonly Arm[]): Arm[] {
  if (arms.length <= 1) return [...arms];
  const first = arms[0]!;
  const second = arms[1]!;
  return rep % 2 === 0 ? [first, second] : [second, first];
}

/** Directory-name-safe timestamp: colons and dots become dashes. */
export function mungeTimestamp(iso: string): string {
  return iso.replace(/[:.]/g, "-");
}

/** Plan counts computable without generating the fixture (fact-qa is an upper bound). */
export interface PlanCounts {
  concepts: number;
  chains: number;
  factQaUpTo: number;
  multiHop: number;
  typedMultihop: number;
  inForce: number;
  negativeControl: number;
}

export function planCounts(size: FixtureSize, k: number): PlanCounts {
  const concepts = SIZE_CONCEPTS[size];
  const chains = chainCountFor(concepts);
  return {
    concepts,
    chains,
    factQaUpTo: Math.min(k, concepts * 2),
    multiHop: Math.min(k, chains),
    typedMultihop: Math.min(k, typedChainCountFor(concepts)),
    inForce: Math.min(k, supersededPairCountFor(concepts)),
    negativeControl: Math.min(k, negativeControlCountFor(concepts)),
  };
}

export function csvEscape(value: string | number | boolean | null): string {
  if (value === null) return "";
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvRow(fields: readonly (string | number | boolean | null)[]): string {
  return fields.map(csvEscape).join(",");
}

export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

/** Sample standard deviation (n-1 denominator); 0 when fewer than 2 values. */
export function stddev(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  let acc = 0;
  for (const v of values) acc += (v - m) ** 2;
  return Math.sqrt(acc / (values.length - 1));
}

/** One benchmark invocation, as persisted to raw.jsonl / raw.csv. */
export interface RunRecord {
  runId: string;
  ts: string;
  arm: Arm;
  suite: Suite;
  taskId: string;
  rep: number;
  /** Position within the back-to-back pair (0 = spawned first). */
  order: number;
  model: string;
  thinking: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  stopReason: string | null;
  correct: boolean;
  extracted: string | null;
  usedFallback: boolean;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  modelCalls: number;
  rounds: number;
  wallMs: number;
  finalTextChars: number;
  /** Prompt as sent; byte-identical across arms by construction, kept for audit. */
  prompt: string;
  /** Full spawn argv (including the node prefix when the cli.js fallback is used). */
  argv: string[];
  /** chars/4 of the text of every document read the model received: a `read` result, or an `okf` result whose call had `operation: "read"`. */
  contentTokens: number;
  /** chars/4 of the task's gold section (manifest.json); null when unavailable. */
  neededTokens: number | null;
  /** neededTokens / contentTokens; null when either is unknown. */
  readingEfficiency: number | null;
  /** Every tool result, all tools. */
  toolCalls: number;
  /** Document reads: `read` results and `okf` results whose call had `operation: "read"`. */
  readCalls: number;
  /** Per tool name: `calls`, `chars` and chars/4 `tokens` of its results. */
  tools: Record<string, ToolStat>;
  /** True under `--warm` (a warm-up prompt preceded the measured prompt). */
  warm: boolean;
  /** Calls to the arm's own retrieval tool (`okf`); 0 for the standard arm. */
  ownToolCalls: number;
  /**
   * Billed-equivalent tokens: `input + output + cacheRead / 10`. Raw `totalTokens`
   * charges a cached re-read like a fresh one, which flatters the arm that makes
   * fewer, longer turns; the divisor is the providers' usual order of magnitude
   * for a cache read and is the only assumption in this figure.
   */
  billedTokens: number;
}

export const CSV_FIELDS = [
  "runId",
  "ts",
  "arm",
  "suite",
  "taskId",
  "rep",
  "order",
  "exitCode",
  "signal",
  "timedOut",
  "stopReason",
  "correct",
  "extracted",
  "usedFallback",
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "totalTokens",
  "modelCalls",
  "rounds",
  "wallMs",
  "finalTextChars",
  "model",
  "contentTokens",
  "neededTokens",
  "readingEfficiency",
  "toolCalls",
  "readCalls",
  "tools",
  "warm",
  "ownToolCalls",
  "billedTokens",
] as const;

export function runRecordToCsvRow(rec: RunRecord): string {
  return csvRow([
    rec.runId,
    rec.ts,
    rec.arm,
    rec.suite,
    rec.taskId,
    rec.rep,
    rec.order,
    rec.exitCode,
    rec.signal,
    rec.timedOut,
    rec.stopReason,
    rec.correct,
    rec.extracted,
    rec.usedFallback,
    rec.inputTokens,
    rec.outputTokens,
    rec.cacheReadTokens,
    rec.cacheWriteTokens,
    rec.totalTokens,
    rec.modelCalls,
    rec.rounds,
    rec.wallMs,
    rec.finalTextChars,
    rec.model,
    rec.contentTokens,
    rec.neededTokens,
    rec.readingEfficiency,
    rec.toolCalls,
    rec.readCalls,
    JSON.stringify(rec.tools),
    rec.warm,
    rec.ownToolCalls,
    rec.billedTokens,
  ]);
}

/**
 * Time of the first complete `agent_settled` record on a child's stdout, the
 * end of the warm-up prompt under `--warm`. stdout is a byte stream, so a
 * record whose bytes arrive in more than one chunk is still detected: an
 * unterminated tail is carried to the next chunk, and a record counts only
 * once its LF has arrived. `now` is injected for testability.
 */
export function createSettledWatcher(now: () => number = () => Date.now()): {
  push(chunk: string): void;
  readonly firstSettledAt: number | null;
} {
  let pending = "";
  let firstSettledAt: number | null = null;
  return {
    push(chunk: string): void {
      if (firstSettledAt !== null) return;
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (isAgentSettledRecord(line)) {
          firstSettledAt = now();
          return;
        }
      }
    },
    get firstSettledAt(): number | null {
      return firstSettledAt;
    },
  };
}

/** True when one JSONL record is a well-formed `agent_settled` event. */
function isAgentSettledRecord(rawLine: string): boolean {
  const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
  try {
    const event: unknown = JSON.parse(line);
    return (
      typeof event === "object" &&
      event !== null &&
      (event as Record<string, unknown>)["type"] === "agent_settled"
    );
  } catch {
    return false;
  }
}

/**
 * wallMs of one invocation: close minus spawn, except under `--warm` where it
 * runs from the first `agent_settled` (the end of the warm-up prompt) to
 * close, so that it covers the measured prompt alone. A cold capture ends
 * with `agent_settled` too, but without `--warm` wallMs stays spawn-to-close.
 */
export function wallMsOf(opts: {
  startedAt: number;
  endedAt: number;
  firstSettledAt: number | null;
  warm: boolean;
}): number {
  const from = opts.warm && opts.firstSettledAt !== null ? opts.firstSettledAt : opts.startedAt;
  return opts.endedAt - from;
}

/**
 * Per-task needed tokens from a parsed `manifest.json` (the fixture manifest
 * of issue #3 writes it beside tasks.json): `id → Math.floor(gold.chars / 4)`.
 * An entry yields nothing when it has no string `id`, when its `gold` is null
 * (negative-control) or not an object, or when `gold.chars` is not a positive
 * finite number; a value of any other shape yields an empty lookup.
 */
export function neededTokensByTask(manifest: unknown): Map<string, number> {
  const lookup = new Map<string, number>();
  if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) {
    return lookup;
  }
  const tasks = (manifest as Record<string, unknown>)["tasks"];
  if (!Array.isArray(tasks)) return lookup;
  for (const entry of tasks) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const { id, gold } = entry as Record<string, unknown>;
    const chars =
      typeof gold === "object" && gold !== null && !Array.isArray(gold)
        ? (gold as Record<string, unknown>)["chars"]
        : undefined;
    if (
      typeof id === "string" &&
      typeof chars === "number" &&
      Number.isFinite(chars) &&
      chars > 0
    ) {
      lookup.set(id, Math.floor(chars / 4));
    }
  }
  return lookup;
}

/** readingEfficiency = neededTokens / contentTokens; null when either is unknown. */
export function readingEfficiency(
  neededTokens: number | null,
  contentTokens: number,
): number | null {
  if (neededTokens === null || contentTokens === 0) return null;
  return neededTokens / contentTokens;
}

/** Aggregated stats for one (arm x suite) cell. */
export interface CellSummary {
  arm: Arm;
  suite: Suite;
  runs: number;
  completed: number;
  timedOut: number;
  accuracyMean: number;
  accuracyStddev: number;
  inputTokensMean: number;
  inputTokensStddev: number;
  outputTokensMean: number;
  outputTokensStddev: number;
  cacheReadTokensMean: number;
  cacheReadTokensStddev: number;
  totalTokensMean: number;
  totalTokensStddev: number;
  wallMsMean: number;
  contentTokensMean: number;
  contentTokensStddev: number;
  /** Over the cell's invocations that have a value; null when none does. */
  neededTokensMean: number | null;
  neededTokensStddev: number | null;
  readingEfficiencyMean: number | null;
  readingEfficiencyStddev: number | null;
  toolCallsMean: number;
  toolCallsStddev: number;
  /** Mean calls to the arm's own retrieval tool (`okf`): the adoption figure. */
  ownToolCallsMean: number;
  /** Mean billed-equivalent tokens (`input + output + cacheRead / 10`). */
  billedTokensMean: number;
  billedTokensStddev: number;
}

/** mean ± sample stddev over the values that are not null; null when there are none. */
function nullableStats(
  values: readonly (number | null)[],
): { mean: number; stddev: number } | null {
  const present = values.filter((v): v is number => v !== null);
  return present.length === 0 ? null : { mean: mean(present), stddev: stddev(present) };
}

/** Group run records by (arm, suite) and aggregate means/stddevs. */
export function summarize(records: readonly RunRecord[]): CellSummary[] {
  const groups = new Map<string, RunRecord[]>();
  for (const rec of records) {
    const key = `${rec.arm}|${rec.suite}`;
    const list = groups.get(key) ?? [];
    list.push(rec);
    groups.set(key, list);
  }
  const rows: CellSummary[] = [];
  for (const [key, list] of groups) {
    const [arm, suite] = key.split("|") as [Arm, Suite];
    const completed = list.filter((r) => !r.timedOut && r.exitCode === 0).length;
    const timedOut = list.filter((r) => r.timedOut).length;
    const correctness = list.map((r) => (r.correct ? 1 : 0));
    const needed = nullableStats(list.map((r) => r.neededTokens));
    const efficiency = nullableStats(list.map((r) => r.readingEfficiency));
    rows.push({
      arm,
      suite,
      runs: list.length,
      completed,
      timedOut,
      accuracyMean: mean(correctness),
      accuracyStddev: stddev(correctness),
      inputTokensMean: mean(list.map((r) => r.inputTokens)),
      inputTokensStddev: stddev(list.map((r) => r.inputTokens)),
      outputTokensMean: mean(list.map((r) => r.outputTokens)),
      outputTokensStddev: stddev(list.map((r) => r.outputTokens)),
      cacheReadTokensMean: mean(list.map((r) => r.cacheReadTokens)),
      cacheReadTokensStddev: stddev(list.map((r) => r.cacheReadTokens)),
      totalTokensMean: mean(list.map((r) => r.totalTokens)),
      totalTokensStddev: stddev(list.map((r) => r.totalTokens)),
      wallMsMean: mean(list.map((r) => r.wallMs)),
      contentTokensMean: mean(list.map((r) => r.contentTokens)),
      contentTokensStddev: stddev(list.map((r) => r.contentTokens)),
      neededTokensMean: needed?.mean ?? null,
      neededTokensStddev: needed?.stddev ?? null,
      readingEfficiencyMean: efficiency?.mean ?? null,
      readingEfficiencyStddev: efficiency?.stddev ?? null,
      toolCallsMean: mean(list.map((r) => r.toolCalls)),
      toolCallsStddev: stddev(list.map((r) => r.toolCalls)),
      ownToolCallsMean: mean(list.map((r) => r.ownToolCalls)),
      billedTokensMean: mean(list.map((r) => r.billedTokens)),
      billedTokensStddev: stddev(list.map((r) => r.billedTokens)),
    });
  }
  rows.sort((a, b) => a.arm.localeCompare(b.arm) || a.suite.localeCompare(b.suite));
  return rows;
}

export interface SummaryInfo {
  generatedAt: string;
  model: string;
  thinking: string;
  size: FixtureSize;
  seed: number;
  reps: number;
  arms: Arm[];
  suites: Suite[];
  totalRuns: number;
  outDir: string;
  /** True when every invocation ran under `--warm` (cache-warm regime). */
  warm: boolean;
  /** True under `--guided`: the okf-god arm's prompt asked for the tool by name. */
  guided?: boolean | undefined;
  /** Label of the realistic fixture; unset for the synthetic one (size and seed are printed instead). */
  fixture?: string | undefined;
}

function fmtPair(m: number | null, sd: number | null, digits: number): string {
  return m === null || sd === null ? "—" : `${m.toFixed(digits)} ± ${sd.toFixed(digits)}`;
}

function fmtTokens(m: number | null, sd: number | null): string {
  return m === null || sd === null ? "—" : `${Math.round(m)} ± ${Math.round(sd)}`;
}

function fmtDelta(v: number, digits: number): string {
  return `${v >= 0 ? "+" : ""}${v.toFixed(digits)}`;
}

/** okf-god − standard for a nullable pair, `—` when either cell shows `—`. */
function fmtDeltaOrDash(okf: number | null, std: number | null, digits: number): string {
  return okf === null || std === null ? "—" : fmtDelta(okf - std, digits);
}

/** Render summary.md: per arm x suite table, two-arm deltas, honesty notes. */
export function renderSummary(info: SummaryInfo, rows: readonly CellSummary[]): string {
  const lines: string[] = [];
  lines.push("# okf-god benchmark summary", "");
  lines.push(`- Generated: ${info.generatedAt}`);
  lines.push(`- Model: \`${info.model}\` (thinking: ${info.thinking})`);
  lines.push(
    `- Fixture: ${info.fixture ?? `${info.size}, seed ${info.seed}`} (kept under \`workspace/\`)`,
  );
  lines.push(`- Reps per (arm, task): ${info.reps}; arm order alternates per rep`);
  lines.push(`- Runs recorded: ${info.totalRuns} (raw data: \`raw.jsonl\` / \`raw.csv\` here)`);
  lines.push(`- Regime: ${info.warm ? "cache-warm" : "cache-cold"}`);
  lines.push(
    `- Prompt: ${info.guided ? "guided — the okf-god arm's prompt names the okf call, so this run measures capability, not adoption" : "plain — both arms get the same prompt scaffolding, so the okf-god arm must decide to use the tool"}`,
  );
  lines.push("");
  lines.push("## Per arm × suite", "");
  lines.push(
    "| Arm | Suite | Runs | Completed | Timed out | Accuracy | Input tok | Output tok | CacheRead tok | Billed tok | Total tok | Wall ms (mean) | Content tok | Needed tok | Efficiency | Calls/run | Okf/run |",
  );
  lines.push(
    "| --- | --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const r of rows) {
    lines.push(
      `| ${r.arm} | ${r.suite} | ${r.runs} | ${r.completed} | ${r.timedOut} | ` +
        `${fmtPair(r.accuracyMean, r.accuracyStddev, 3)} | ` +
        `${fmtTokens(r.inputTokensMean, r.inputTokensStddev)} | ` +
        `${fmtTokens(r.outputTokensMean, r.outputTokensStddev)} | ` +
        `${fmtTokens(r.cacheReadTokensMean, r.cacheReadTokensStddev)} | ` +
        `${fmtTokens(r.billedTokensMean, r.billedTokensStddev)} | ` +
        `${fmtTokens(r.totalTokensMean, r.totalTokensStddev)} | ` +
        `${Math.round(r.wallMsMean)} | ` +
        `${fmtTokens(r.contentTokensMean, r.contentTokensStddev)} | ` +
        `${fmtTokens(r.neededTokensMean, r.neededTokensStddev)} | ` +
        `${fmtPair(r.readingEfficiencyMean, r.readingEfficiencyStddev, 3)} | ` +
        `${fmtPair(r.toolCallsMean, r.toolCallsStddev, 2)} | ` +
        `${fmtPair(r.ownToolCallsMean, 0, 2).split(" ± ")[0]} |`,
    );
  }
  lines.push("");

  const byKey = new Map(rows.map((r) => [`${r.arm}|${r.suite}` as const, r]));
  const sharedSuites = info.suites.filter(
    (s) => byKey.has(`standard|${s}`) && byKey.has(`okf-god|${s}`),
  );
  if (sharedSuites.length > 0) {
    lines.push("## Two-arm delta (okf-god − standard, per suite)", "");
    lines.push(
      "| Suite | Accuracy | Input tok | Output tok | CacheRead tok | Billed tok | Total tok | Wall ms | Content tok | Needed tok | Efficiency | Calls/run | Okf/run |",
    );
    lines.push(
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    );
    for (const suite of sharedSuites) {
      const std = byKey.get(`standard|${suite}`)!;
      const okf = byKey.get(`okf-god|${suite}`)!;
      lines.push(
        `| ${suite} | ${fmtDelta(okf.accuracyMean - std.accuracyMean, 3)} | ` +
          `${fmtDelta(okf.inputTokensMean - std.inputTokensMean, 0)} | ` +
          `${fmtDelta(okf.outputTokensMean - std.outputTokensMean, 0)} | ` +
          `${fmtDelta(okf.cacheReadTokensMean - std.cacheReadTokensMean, 0)} | ` +
          `${fmtDelta(okf.billedTokensMean - std.billedTokensMean, 0)} | ` +
          `${fmtDelta(okf.totalTokensMean - std.totalTokensMean, 0)} | ` +
          `${fmtDelta(okf.wallMsMean - std.wallMsMean, 0)} | ` +
          `${fmtDelta(okf.contentTokensMean - std.contentTokensMean, 0)} | ` +
          `${fmtDeltaOrDash(okf.neededTokensMean, std.neededTokensMean, 0)} | ` +
          `${fmtDeltaOrDash(okf.readingEfficiencyMean, std.readingEfficiencyMean, 3)} | ` +
          `${fmtDelta(okf.toolCallsMean - std.toolCallsMean, 2)} | ` +
          `${fmtDelta(okf.ownToolCallsMean - std.ownToolCallsMean, 2)} |`,
      );
    }
    lines.push("");
  }

  lines.push("## Honesty notes", "");
  lines.push(
    "- okf-god's tool declarations are part of the treatment and cost input tokens even when unused.",
  );
  lines.push(
    info.warm
      ? "- Regime cache-warm (`--warm`): a fixed warm-up prompt preceded every measured prompt in the same session. It asks for a one-word reply and no tool use, so at most the fixed prefix (system prompt and tool declarations) is served from the provider's prompt cache; the measured prompt's `cacheRead` tokens are the evidence of what was warm. `--no-session` stays in the argv and only disables persistence."
      : "- `--no-session` keeps both arms cache-cold.",
  );
  lines.push(
    "- `Billed tok` weighs a cache read at a tenth of an input token (`input + output + cacheRead / 10`); raw `Total tok` charges the two arms' cached prefixes differently and flatters the arm with fewer, longer turns. The divisor is an assumption, not a measurement.",
  );
  lines.push(
    "- `Okf/run` is the adoption figure: the mean number of calls to the arm's own retrieval tool. An okf-god arm at 0 pays its declarations and gets none of the behaviour, so read every other delta in that row as noise.",
  );
  lines.push("- Small N — treat numbers as indicative, not statistically conclusive.");
  lines.push(
    "- `Content tok`, `Needed tok` and `Efficiency` are chars/4 estimates, not the provider's tokenizer.",
  );
  lines.push(
    '- `Efficiency` is `—` when an invocation returned no document read (a `read` result, an `okf` result whose call had `operation: "read"`, or `okf_read` as in captures recorded before `okf` replaced it), or when needed tokens are unavailable. Document content fetched through `bash` or another tool is not counted in `Content tok`: it shows only in that tool\'s entry of the raw `tools` breakdown.',
  );
  lines.push(
    "- `Needed tok` come from `manifest.json` (issue #3) and are unavailable (`—`) without it.",
  );
  lines.push(
    "- `Content tok` counts whole tool results: an `okf` read result (`okf_read` in older captures) carries its summary header and links line, a `read` result the file's lines, frontmatter included, and any truncation notice, so an efficiency below 1 does not by itself mean the arm read more than the gold section.",
  );
  lines.push("");
  return lines.join("\n");
}

export interface PlanInfo {
  size: FixtureSize;
  seed: number;
  k: number;
  reps: number;
  suites: Suite[];
  armsMode: ArmsMode;
  arms: Arm[];
  model: string;
  thinking: string;
  /** True under `--warm`: the cache-warm regime. */
  warm: boolean;
  timeoutMs: number;
  outDir: string;
  pi: PiCommand;
  extensionPath: string;
  concepts: number;
  chains: number;
  factQa: number;
  multiHop: number;
  /** Opt-in typed suites (0 when not selected). */
  typedMultihop: number;
  inForce: number;
  negativeControl: number;
  /** Opt-in procedural suite (realistic fixture); 0 when not selected. */
  procedural?: number | undefined;
  /** Opt-in hostile suite (realistic fixture); 0 when not selected. */
  hostile?: number | undefined;
  /** Label of the realistic fixture; unset for the synthetic one. */
  fixture?: string | undefined;
  /** True after fixture generation (exact task counts); false for pre-run estimates. */
  countsExact: boolean;
}

/** Render the human-readable execution plan (printed on stdout). */
export function renderPlan(info: PlanInfo): string {
  const perSuiteAll: Array<[Suite, number]> = [
    ["fact-qa", info.factQa],
    ["multi-hop", info.multiHop],
    ["typed-multihop", info.typedMultihop],
    ["in-force", info.inForce],
    ["negative-control", info.negativeControl],
    ["procedural", info.procedural ?? 0],
    ["hostile", info.hostile ?? 0],
  ];
  const perSuite = perSuiteAll.filter(([suite]) => info.suites.includes(suite));
  const tasks = perSuite.reduce((total, [, count]) => total + count, 0);
  const cells = tasks * info.reps * info.arms.length;
  const maybe = info.countsExact ? "" : "up to ";
  const piLabel = info.pi.isFallback
    ? `node ${info.pi.prefixArgs.join(" ")} (fallback: "pi" not found on PATH)`
    : info.pi.file;
  const lines = [
    "okf-god benchmark — execution plan",
    info.fixture
      ? `  fixture:   ${info.fixture}`
      : `  fixture:   ${info.size} — ${info.concepts} concepts, ${info.chains} chains (seed ${info.seed})`,
    `  suites:    ${info.suites.join(", ")}`,
    `  tasks:     ${maybe}${perSuite.map(([suite, count]) => `${count} ${suite}`).join(" + ")} = ${maybe}${tasks}${info.fixture ? "" : ` (k=${info.k})`}`,
    `  reps:      ${info.reps} per (arm, task); arm order alternates per rep to cancel order effects`,
    `  cells:     ${maybe}${info.arms.length} arms × ${tasks} tasks × ${info.reps} reps = ${maybe}${cells} pi invocations`,
    `  arms:      ${info.armsMode} (${info.arms.join(", ")})`,
    `  model:     ${info.model} (thinking: ${info.thinking})`,
    info.warm
      ? "  regime:   cache-warm (--warm: a warm-up prompt precedes every measured prompt in the same session)"
      : "  regime:   cache-cold (the measured prompt is the session's first)",
    `  pi:        ${piLabel}`,
    `  out:       ${info.outDir}`,
    `  timeout:   ${info.timeoutMs} ms per invocation`,
    "",
    "WARNING: a live run (--yes) spends real API tokens on every invocation.",
  ];
  if (!info.countsExact) {
    lines.push(
      "Use --dry-run to materialize fixture + tasks for exact counts, or --yes to execute.",
    );
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// CLI parsing
// ---------------------------------------------------------------------------

export class UsageError extends Error {}

const USAGE = `usage: node --experimental-strip-types bench/run.ts [flags]

flags:
  --size S|M|L          fixture size (default S)
  --fixture NAME        synthetic (default: the generated fixture) or realistic (the checked-in
                        Northwind Payments bundle, bench/fixtures/realistic; --size/--docs/--seed unused)
  --docs S|L            fixture document flavour: S small docs, L large docs (default S)
  --reps N              repetitions per (arm, task) (default 3)
  --model provider/id   model for BOTH arms (default nan/glm5.3-flash)
  --thinking level      thinking level for BOTH arms (default off)
  --k N                 tasks per suite (default 8)
  --tasks a,b           suites: fact-qa,multi-hop (default), typed-multihop,in-force,negative-control (opt-in)
  --arms MODE           both|standard|okf-god (default both)
  --seed N              fixture/task seed (default 42)
  --out DIR             output directory (default bench/results/<timestamp>)
  --timeout-ms N        per-invocation kill timeout (default 180000)
  --pi PATH             pi binary or cli.js (default: pi on PATH, else installed cli.js via node)
  --warm                cache-warm regime: a fixed warm-up prompt in the same session before every measured prompt (default off)
  --yes                 execute the plan (spends real API tokens)
  --dry-run             validate + generate fixture/tasks into --out, then exit (never spawns pi)`;

function fail(message: string): never {
  throw new UsageError(`usage error: ${message}\n\n${USAGE}`);
}

const VALUE_FLAGS = new Set([
  "size",
  "docs",
  "fixture",
  "reps",
  "model",
  "thinking",
  "k",
  "tasks",
  "arms",
  "seed",
  "out",
  "timeout-ms",
  "pi",
]);
const BOOLEAN_FLAGS = new Set(["yes", "dry-run", "warm", "guided"]);

export interface Options {
  size: FixtureSize;
  docs: DocsFlavour;
  fixture: FixtureKind;
  reps: number;
  model: string;
  thinking: string;
  k: number;
  suites: Suite[];
  armsMode: ArmsMode;
  arms: Arm[];
  seed: number;
  outDir: string | null;
  timeoutMs: number;
  piFlag: string;
  yes: boolean;
  dryRun: boolean;
  warm: boolean;
  guided: boolean;
}

function parseIntOpt(raw: string, flag: string, min: number): number {
  if (raw.trim().length === 0) fail(`${flag} requires an integer value`);
  const n = Number(raw);
  if (!Number.isInteger(n)) fail(`${flag} requires an integer, got "${raw}"`);
  if (n < min) fail(`${flag} must be >= ${min}, got ${n}`);
  return n;
}

function parseSize(raw: string): FixtureSize {
  const upper = raw.trim().toUpperCase();
  if (upper !== "S" && upper !== "M" && upper !== "L") {
    fail(`--size accepts S, M, or L (got "${raw}")`);
  }
  return upper;
}

function parseDocs(raw: string): DocsFlavour {
  const upper = raw.trim().toUpperCase();
  if (upper !== "S" && upper !== "L") {
    fail(`--docs accepts S, or L (got "${raw}")`);
  }
  return upper;
}

function parseFixture(raw: string): FixtureKind {
  const v = raw.trim().toLowerCase();
  if (v === "synthetic" || v === "realistic") return v;
  return fail(`--fixture accepts synthetic, or realistic (got "${raw}")`);
}

function parseSuites(raw: string | undefined, fixture: FixtureKind = DEFAULTS.fixture): Suite[] {
  if (raw === undefined)
    return fixture === "realistic" ? [...REALISTIC_SUITES] : [...DEFAULT_SUITES];
  const parts = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
  if (parts.length === 0) fail(`--tasks needs at least one suite (${ALL_SUITES.join(", ")})`);
  for (const part of parts) {
    if (!ALL_SUITES.includes(part as Suite)) {
      fail(`--tasks accepts: ${ALL_SUITES.join(", ")} (got "${part}")`);
    }
  }
  // Canonical order regardless of how the user listed them.
  return ALL_SUITES.filter((s) => parts.includes(s));
}

function parseArmsMode(raw: string | undefined): ArmsMode {
  const v = (raw ?? DEFAULTS.armsMode).trim().toLowerCase();
  if (v === "both" || v === "standard" || v === "okf-god") return v;
  return fail(`--arms accepts both, standard, or okf-god (got "${raw}")`);
}

/** Hand-parse argv into Options; supports `--flag value` and `--flag=value`. */
export function parseArgs(argv: readonly string[]): Options {
  const values = new Map<string, string>();
  const booleans = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--") || arg === "--") fail(`unexpected argument "${arg}"`);
    const body = arg.slice(2);
    const eq = body.indexOf("=");
    if (eq >= 0) {
      const name = body.slice(0, eq);
      if (BOOLEAN_FLAGS.has(name)) fail(`--${name} takes no value`);
      if (!VALUE_FLAGS.has(name)) fail(`unknown flag --${name}`);
      values.set(name, body.slice(eq + 1));
      continue;
    }
    if (BOOLEAN_FLAGS.has(body)) {
      booleans.add(body);
      continue;
    }
    if (!VALUE_FLAGS.has(body)) fail(`unknown flag --${body}`);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) fail(`--${body} requires a value`);
    values.set(body, next);
    i += 1;
  }

  const armsMode = parseArmsMode(values.get("arms"));
  const arms: Arm[] = armsMode === "both" ? ["standard", "okf-god"] : [armsMode];
  const fixture = parseFixture(values.get("fixture") ?? DEFAULTS.fixture);

  return {
    size: parseSize(values.get("size") ?? DEFAULTS.size),
    docs: parseDocs(values.get("docs") ?? DEFAULTS.docs),
    fixture,
    reps: parseIntOpt(values.get("reps") ?? String(DEFAULTS.reps), "--reps", 1),
    model: values.get("model") ?? DEFAULTS.model,
    thinking: values.get("thinking") ?? DEFAULTS.thinking,
    k: parseIntOpt(values.get("k") ?? String(DEFAULTS.k), "--k", 1),
    // The realistic fixture has no typed-multihop suite; its default is every suite it has.
    suites: parseSuites(values.get("tasks"), fixture),
    armsMode,
    arms,
    seed: parseIntOpt(values.get("seed") ?? String(DEFAULTS.seed), "--seed", -Infinity),
    outDir: values.get("out") ?? null,
    timeoutMs: parseIntOpt(
      values.get("timeout-ms") ?? String(DEFAULTS.timeoutMs),
      "--timeout-ms",
      1,
    ),
    piFlag: values.get("pi") ?? DEFAULTS.piFlag,
    yes: booleans.has("yes"),
    dryRun: booleans.has("dry-run"),
    warm: booleans.has("warm"),
    guided: booleans.has("guided"),
  };
}

// ---------------------------------------------------------------------------
// Live execution
// ---------------------------------------------------------------------------

function canExecute(path: string): boolean {
  try {
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read `<out>/manifest.json` and return its needed-tokens lookup. The metrics
 * are optional: an absent or unparseable file is one stderr line, never a
 * fatal error, and every invocation then records `neededTokens: null`.
 */
async function readNeededTokens(path: string): Promise<Map<string, number>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error(
      `needed tokens unavailable: ${path} cannot be read (${detail}); Needed tok and Efficiency will be —`,
    );
    return new Map();
  }
  try {
    return neededTokensByTask(JSON.parse(text));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error(
      `needed tokens unavailable: ${path} is not valid JSON (${detail}); Needed tok and Efficiency will be —`,
    );
    return new Map();
  }
}

function progressLine(cell: number, total: number, rec: RunRecord): string {
  const status = rec.timedOut ? "TIMEOUT" : rec.exitCode === 0 ? "ok" : `exit=${rec.exitCode}`;
  return (
    `[${cell}/${total}] ${rec.arm} ${rec.suite} rep ${rec.rep} (order ${rec.order}) ` +
    `${rec.taskId} → ${status} correct=${rec.correct} ` +
    `tokens in=${rec.inputTokens} out=${rec.outputTokens} cacheRead=${rec.cacheReadTokens} ` +
    `total=${rec.totalTokens} wall=${rec.wallMs}ms stop=${rec.stopReason ?? "-"}`
  );
}

interface RunOneOptions {
  pi: PiCommand;
  arm: Arm;
  task: TaskSpec;
  rep: number;
  order: number;
  model: string;
  thinking: string;
  extensionPath: string;
  workspaceDir: string;
  timeoutMs: number;
  /** True under `--warm`: a warm-up prompt precedes the measured prompt. */
  warm: boolean;
  /** True under `--guided`: the okf-god arm's prompt names the okf call. */
  guided: boolean;
  /** The task's needed tokens (manifest.json), null when unavailable. */
  neededTokens: number | null;
  setChild: (child: ChildProcess | null) => void;
}

/**
 * Spawn pi once for one (arm, task, rep), parse + score whatever stdout was
 * produced, and return the run record. stdin is ignored; on timeout the child
 * gets SIGTERM (SIGKILL escalation after 5 s) and the partial stdout is still
 * parsed and scored. Under `--warm` the stats are the last segment's (the
 * measured prompt's) and wallMs runs from the first `agent_settled` to close.
 */
async function runOne(o: RunOneOptions): Promise<RunRecord> {
  // `--guided` states the route the treatment asks for; it is part of the
  // treatment (the arm that has the tool), never of the task.
  const prompt =
    o.guided && o.arm === "okf-god" ? `${o.task.prompt} ${GUIDED_INSTRUCTION}` : o.task.prompt;
  const args = buildPiArgs(
    o.arm,
    prompt,
    {
      model: o.model,
      thinking: o.thinking,
      extensionPath: o.extensionPath,
    },
    o.warm,
  );
  const argv = [...o.pi.prefixArgs, ...args];
  const startedAt = Date.now();
  // Only --warm needs the first agent_settled (the warm-up prompt's end).
  const settled = o.warm ? createSettledWatcher() : null;

  const child = spawn(o.pi.file, argv, {
    cwd: o.workspaceDir,
    stdio: ["ignore", "pipe", "pipe"],
  });
  o.setChild(child);

  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    stdout += text;
    settled?.push(text);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });

  let timedOut = false;
  let killTimer: NodeJS.Timeout | null = null;
  let escalationTimer: NodeJS.Timeout | null = null;
  killTimer = setTimeout(() => {
    timedOut = true;
    console.error(`  timeout after ${o.timeoutMs} ms: sending SIGTERM to pid ${child.pid ?? "?"}`);
    child.kill("SIGTERM");
    escalationTimer = setTimeout(() => child.kill("SIGKILL"), 5000);
  }, o.timeoutMs);

  let exitCode: number | null = null;
  let signal: string | null = null;
  let spawnError: unknown = null;
  try {
    await new Promise<void>((resolvePromise) => {
      child.on("error", (err) => {
        spawnError = err;
      });
      child.on("close", (code, sig) => {
        exitCode = code;
        signal = typeof sig === "string" ? sig : null;
        resolvePromise();
      });
    });
  } finally {
    if (killTimer !== null) clearTimeout(killTimer);
    if (escalationTimer !== null) clearTimeout(escalationTimer);
    o.setChild(null);
  }

  if (spawnError !== null) {
    const detail = spawnError instanceof Error ? spawnError.message : String(spawnError);
    throw new Error(`failed to spawn pi (${o.pi.file} ${argv.join(" ")}): ${detail}`);
  }

  const wallMs = wallMsOf({
    startedAt,
    endedAt: Date.now(),
    firstSettledAt: settled?.firstSettledAt ?? null,
    warm: o.warm,
  });
  const stats = parseEventStream(stdout);
  const score = scoreRun(stats, o.task);
  if (stderr.trim().length > 0 && (exitCode !== 0 || timedOut)) {
    const tail = stderr.trim().split("\n").slice(-3).join(" | ").slice(0, 300);
    console.error(`  stderr (trimmed): ${tail}`);
  }

  return {
    runId: `${o.task.id}#rep${o.rep}#${o.arm}`,
    ts: new Date(startedAt).toISOString(),
    arm: o.arm,
    suite: o.task.suite,
    taskId: o.task.id,
    rep: o.rep,
    order: o.order,
    model: o.model,
    thinking: o.thinking,
    exitCode,
    signal,
    timedOut,
    stopReason: stats.stopReason,
    correct: score.correct,
    extracted: score.extracted,
    usedFallback: score.usedFallback,
    inputTokens: stats.inputTokens,
    outputTokens: stats.outputTokens,
    cacheReadTokens: stats.cacheReadTokens,
    cacheWriteTokens: stats.cacheWriteTokens,
    totalTokens: stats.totalTokens,
    modelCalls: stats.modelCalls,
    rounds: stats.rounds,
    wallMs,
    finalTextChars: stats.finalText.length,
    prompt,
    argv,
    contentTokens: stats.contentTokens,
    neededTokens: o.neededTokens,
    readingEfficiency: readingEfficiency(o.neededTokens, stats.contentTokens),
    toolCalls: stats.toolCalls,
    readCalls: stats.readCalls,
    tools: stats.tools,
    warm: o.warm,
    ownToolCalls: stats.tools["okf"]?.calls ?? 0,
    billedTokens: stats.inputTokens + stats.outputTokens + Math.floor(stats.cacheReadTokens / 10),
  };
}

async function main(argv: readonly string[]): Promise<number> {
  let opts: Options;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 2;
  }

  const piCmd = resolvePiBinary({
    piFlag: opts.piFlag,
    pathEnv: process.env["PATH"],
    fileExists: canExecute,
  });
  const extensionPath = join(repoRoot, "src", "index.ts");
  const outDir = resolve(
    opts.outDir ?? join(repoRoot, "bench", "results", mungeTimestamp(new Date().toISOString())),
  );

  // Plan-only mode: estimates, no filesystem writes, no pi spawn.
  if (!opts.yes && !opts.dryRun) {
    const common = {
      size: opts.size,
      seed: opts.seed,
      k: opts.k,
      reps: opts.reps,
      suites: opts.suites,
      armsMode: opts.armsMode,
      arms: opts.arms,
      model: opts.model,
      thinking: opts.thinking,
      warm: opts.warm,
      timeoutMs: opts.timeoutMs,
      outDir,
      pi: piCmd,
      extensionPath,
    };
    if (opts.fixture === "realistic") {
      const counts = realisticCounts(opts.suites);
      const upTo = (n: number): number => Math.min(opts.k, n);
      console.log(
        renderPlan({
          ...common,
          fixture: REALISTIC_LABEL,
          concepts: REALISTIC_FILES.length,
          chains: 0,
          factQa: upTo(counts["fact-qa"]),
          multiHop: upTo(counts["multi-hop"]),
          typedMultihop: 0,
          inForce: upTo(counts["in-force"]),
          negativeControl: upTo(counts["negative-control"]),
          procedural: upTo(counts.procedural),
          hostile: upTo(counts.hostile),
          countsExact: false,
        }),
      );
      return 0;
    }
    const counts = planCounts(opts.size, opts.k);
    console.log(
      renderPlan({
        ...common,
        concepts: counts.concepts,
        chains: counts.chains,
        factQa: counts.factQaUpTo,
        multiHop: counts.multiHop,
        typedMultihop: counts.typedMultihop,
        inForce: counts.inForce,
        negativeControl: counts.negativeControl,
        countsExact: false,
      }),
    );
    return 0;
  }

  // Dry run / live: materialize fixture + tasks into <out>/workspace.
  const workspaceDir = join(outDir, "workspace");
  await mkdir(outDir, { recursive: true });
  let spec: FixtureSpec | null = null;
  let tasksBySuite: Record<Suite, TaskSpec[]>;
  let tasks: TaskSpec[];
  let concepts = 0;
  let chains = 0;
  if (opts.fixture === "realistic") {
    // The checked-in bundle, copied verbatim with its .pi/okf.json.
    await copyRealisticFixture(workspaceDir);
    tasksBySuite = {
      "fact-qa": [],
      "multi-hop": [],
      "typed-multihop": [],
      "in-force": [],
      "negative-control": [],
      procedural: [],
      hostile: [],
    };
    tasks = buildRealisticTasks(opts.suites, { kPerSuite: opts.k });
    for (const task of tasks) tasksBySuite[task.suite].push(task);
    concepts = await countRealisticConcepts(workspaceDir);
  } else {
    spec = generateFixture({
      size: opts.size,
      seed: opts.seed,
      dir: workspaceDir,
      docs: opts.docs,
    });
    const allTasks = buildTasks(spec, { kPerSuite: opts.k });
    tasksBySuite = {
      "fact-qa": allTasks.factQa,
      "multi-hop": allTasks.multiHop,
      "typed-multihop": allTasks.typedMultihop,
      "in-force": allTasks.inForce,
      "negative-control": allTasks.negativeControl,
      procedural: allTasks.procedural,
      hostile: allTasks.hostile,
    };
    // Selected suites in canonical order, so the plan is stable regardless of flag order.
    tasks = ALL_SUITES.filter((suite) => opts.suites.includes(suite)).flatMap(
      (suite) => tasksBySuite[suite],
    );
    concepts = spec.counts.concepts;
    chains = spec.counts.chains;
  }
  if (tasks.length === 0) {
    console.error("fatal: no tasks selected (check --k and --tasks)");
    return 2;
  }

  // The gold section of every task, read back from the files in the workspace. A
  // task that cannot be resolved fails the run before any plan, task or manifest
  // file is written: a silent miss would be indistinguishable from a negative control.
  let manifest: Manifest;
  try {
    manifest =
      spec === null ? buildRealisticManifest(tasks, workspaceDir) : buildManifest(spec, tasks);
  } catch (err) {
    console.error(`fatal: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  const fixtureCounts = { concepts, chains };

  const totalCells = tasks.length * opts.reps * opts.arms.length;
  const plan = {
    generatedAt: new Date().toISOString(),
    runner: "bench/run.ts",
    size: opts.size,
    docs: opts.docs,
    seed: opts.seed,
    k: opts.k,
    reps: opts.reps,
    armsMode: opts.armsMode,
    arms: opts.arms,
    suites: opts.suites,
    model: opts.model,
    warm: opts.warm,
    thinking: opts.thinking,
    timeoutMs: opts.timeoutMs,
    pi: piCmd,
    repoRoot,
    extensionPath,
    fixture:
      opts.fixture === "realistic"
        ? {
            kind: "realistic" as const,
            label: REALISTIC_LABEL,
            dir: workspaceDir,
            counts: fixtureCounts,
          }
        : { kind: "synthetic" as const, dir: workspaceDir, counts: spec!.counts },
    alternation: "rep % 2 === 0 → standard→okf-god, rep % 2 === 1 → okf-god→standard",
    counts: { tasks: tasks.length, cells: totalCells, piInvocations: totalCells },
    tasks: tasks.map((t) => ({ id: t.id, suite: t.suite, gold: t.gold, prompt: t.prompt })),
  };
  await writeFile(join(outDir, "plan.json"), JSON.stringify(plan, null, 2) + "\n", "utf8");
  await writeFile(
    join(outDir, "tasks.json"),
    JSON.stringify({ tasks: plan.tasks }, null, 2) + "\n",
    "utf8",
  );
  await writeFile(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");

  // Needed tokens come from manifest.json, written beside tasks.json by the
  // fixture manifest of issue #3. Read once on every dry and live invocation,
  // so that a dry run shows whether the figures will be available.
  const neededTokens = await readNeededTokens(join(outDir, "manifest.json"));

  const planInfo: PlanInfo = {
    size: opts.size,
    seed: opts.seed,
    k: opts.k,
    reps: opts.reps,
    suites: opts.suites,
    armsMode: opts.armsMode,
    arms: opts.arms,
    model: opts.model,
    thinking: opts.thinking,
    warm: opts.warm,
    timeoutMs: opts.timeoutMs,
    outDir,
    pi: piCmd,
    extensionPath,
    concepts,
    chains,
    factQa: tasksBySuite["fact-qa"].length,
    multiHop: tasksBySuite["multi-hop"].length,
    typedMultihop: tasksBySuite["typed-multihop"].length,
    inForce: tasksBySuite["in-force"].length,
    negativeControl: tasksBySuite["negative-control"].length,
    procedural: tasksBySuite.procedural.length,
    hostile: tasksBySuite.hostile.length,
    fixture: opts.fixture === "realistic" ? REALISTIC_LABEL : undefined,
    countsExact: true,
  };

  // Dry run never spawns pi (--dry-run wins even if --yes was also passed).
  if (opts.dryRun) {
    console.log(renderPlan(planInfo));
    console.error(
      `dry run complete: fixture (${concepts} concepts, ` +
        `${chains} chains) + ${tasks.length} tasks written under ${outDir}; no pi invocation`,
    );
    return 0;
  }

  // Live preflight checks before spending any tokens.
  if (piCmd.isFallback && !existsSync(FALLBACK_PI_CLI)) {
    console.error(
      `fatal: pi not found on PATH and fallback cli missing: ${FALLBACK_PI_CLI} (pass --pi <binary|cli.js>)`,
    );
    return 2;
  }
  if (opts.arms.includes("okf-god") && !existsSync(extensionPath)) {
    console.error(
      `fatal: the okf-god arm needs the extension entry file, not found: ${extensionPath}`,
    );
    return 2;
  }

  const csvPath = join(outDir, "raw.csv");
  if (!existsSync(csvPath)) {
    await writeFile(csvPath, csvRow(CSV_FIELDS) + "\n", "utf8");
  }
  const jsonlPath = join(outDir, "raw.jsonl");

  console.error(
    `executing: ${tasks.length} tasks × ${opts.reps} reps × ${opts.arms.length} arm(s) = ` +
      `${totalCells} pi invocations (model ${opts.model}, thinking ${opts.thinking})`,
  );
  console.error("WARNING: this spends real API tokens (--yes was given).");

  const records: RunRecord[] = [];
  let interrupted = false;
  let currentChild: ChildProcess | null = null;
  let fatal: unknown = null;
  const onSigint = (): void => {
    interrupted = true;
    console.error("SIGINT received: aborting after the in-flight run…");
    currentChild?.kill("SIGTERM");
  };
  process.on("SIGINT", onSigint);

  try {
    let cell = 0;
    outer: for (const task of tasks) {
      for (let rep = 0; rep < opts.reps; rep++) {
        const order = armOrderForRep(rep, opts.arms);
        for (let pos = 0; pos < order.length; pos++) {
          cell += 1;
          const arm = order[pos]!;
          const rec = await runOne({
            pi: piCmd,
            arm,
            task,
            rep,
            order: pos,
            model: opts.model,
            thinking: opts.thinking,
            extensionPath,
            workspaceDir,
            timeoutMs: opts.timeoutMs,
            warm: opts.warm,
            guided: opts.guided,
            neededTokens: neededTokens.get(task.id) ?? null,
            setChild: (child) => {
              currentChild = child;
            },
          });
          records.push(rec);
          // Flush per run so partial results survive a crash.
          await appendFile(jsonlPath, JSON.stringify(rec) + "\n", "utf8");
          await appendFile(csvPath, runRecordToCsvRow(rec) + "\n", "utf8");
          console.error(progressLine(cell, totalCells, rec));
          if (interrupted) break outer;
        }
      }
    }
  } catch (err) {
    fatal = err;
  } finally {
    process.off("SIGINT", onSigint);
  }

  const summaryPath = join(outDir, "summary.md");
  await writeFile(
    summaryPath,
    renderSummary(
      {
        generatedAt: new Date().toISOString(),
        model: opts.model,
        thinking: opts.thinking,
        size: opts.size,
        seed: opts.seed,
        reps: opts.reps,
        arms: opts.arms,
        suites: opts.suites,
        totalRuns: records.length,
        outDir,
        warm: opts.warm,
        guided: opts.guided,
        fixture: opts.fixture === "realistic" ? REALISTIC_LABEL : undefined,
      },
      summarize(records),
    ),
    "utf8",
  );
  console.error(
    `wrote ${summaryPath} (${records.length} run record${records.length === 1 ? "" : "s"})`,
  );

  if (fatal !== null) {
    console.error(`fatal: ${fatal instanceof Error ? fatal.message : String(fatal)}`);
    return 1;
  }
  if (interrupted) {
    console.error("interrupted: summary reflects partial data; exiting non-zero");
    return 130;
  }
  return 0;
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
