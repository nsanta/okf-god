/**
 * Unit tests for the pure helpers extracted from bench/run.ts.
 * No pi spawns, no fixture generation, no filesystem access.
 */
import { describe, expect, it } from "vitest";

import {
  armOrderForRep,
  buildPiArgs,
  CSV_FIELDS,
  createSettledWatcher,
  csvEscape,
  csvRow,
  FALLBACK_PI_CLI,
  mean,
  mungeTimestamp,
  neededTokensByTask,
  parseArgs,
  planCounts,
  readingEfficiency,
  renderPlan,
  renderSummary,
  resolvePiBinary,
  runRecordToCsvRow,
  stddev,
  summarize,
  UsageError,
  WARM_UP_PROMPT,
  wallMsOf,
} from "../run.ts";
import type { PlanInfo, RunRecord, SummaryInfo } from "../run.ts";

/** Build a fully-populated RunRecord with benign defaults + overrides. */
function rec(overrides: Partial<RunRecord> & Pick<RunRecord, "arm" | "suite">): RunRecord {
  return {
    runId: "r1",
    ts: "2026-10-13T00:00:00.000Z",
    taskId: "fact-qa-x",
    rep: 0,
    order: 0,
    model: "m",
    thinking: "off",
    exitCode: 0,
    signal: null,
    timedOut: false,
    stopReason: "stop",
    correct: true,
    extracted: "42 ms",
    usedFallback: false,
    inputTokens: 100,
    outputTokens: 10,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 110,
    modelCalls: 1,
    rounds: 1,
    wallMs: 1000,
    finalTextChars: 50,
    prompt: "p",
    argv: ["-p", "p"],
    contentTokens: 0,
    neededTokens: null,
    readingEfficiency: null,
    toolCalls: 0,
    readCalls: 0,
    tools: {},
    warm: false,
    ownToolCalls: 0,
    billedTokens: 0,
    ...overrides,
  };
}

describe("parseArgs", () => {
  it("applies defaults to an empty argv", () => {
    const o = parseArgs([]);
    expect(o.size).toBe("S");
    expect(o.reps).toBe(3);
    expect(o.model).toBe("nan/glm5.3-flash");
    expect(o.thinking).toBe("off");
    expect(o.k).toBe(8);
    expect(o.suites).toEqual(["fact-qa", "multi-hop"]);
    expect(o.armsMode).toBe("both");
    expect(o.arms).toEqual(["standard", "okf-god"]);
    expect(o.seed).toBe(42);
    expect(o.outDir).toBeNull();
    expect(o.timeoutMs).toBe(180_000);
    expect(o.piFlag).toBe("pi");
    expect(o.yes).toBe(false);
    expect(o.dryRun).toBe(false);
    expect(o.warm).toBe(false);
  });

  it("--warm is a boolean flag: set when given, takes no value", () => {
    const o = parseArgs(["--dry-run", "--warm", "--out", "/tmp/x"]);
    expect(o.warm).toBe(true);
    expect(o.dryRun).toBe(true);
    expect(o.outDir).toBe("/tmp/x");
    expect(parseArgs(["--warm", "--yes"]).warm).toBe(true);
    expect(() => parseArgs(["--warm=1"])).toThrow(/--warm takes no value/);
  });

  it("parses --flag value and --flag=value, canonicalizes suites, resolves arms", () => {
    const o = parseArgs([
      "--size",
      "m",
      "--reps=2",
      "--tasks",
      "multi-hop, fact-qa",
      "--arms",
      "standard",
      "--out",
      "/tmp/x",
      "--timeout-ms",
      "5000",
      "--pi",
      "/usr/local/bin/pi",
      "--model",
      "openai/gpt-5",
      "--thinking",
      "minimal",
      "--k",
      "3",
      "--seed",
      "7",
      "--yes",
    ]);
    expect(o.size).toBe("M");
    expect(o.reps).toBe(2);
    expect(o.suites).toEqual(["fact-qa", "multi-hop"]);
    expect(o.armsMode).toBe("standard");
    expect(o.arms).toEqual(["standard"]);
    expect(o.outDir).toBe("/tmp/x");
    expect(o.timeoutMs).toBe(5000);
    expect(o.piFlag).toBe("/usr/local/bin/pi");
    expect(o.model).toBe("openai/gpt-5");
    expect(o.thinking).toBe("minimal");
    expect(o.k).toBe(3);
    expect(o.seed).toBe(7);
    expect(o.yes).toBe(true);
    expect(o.dryRun).toBe(false);
  });

  it("rejects unknown flags, missing values, and invalid enum values", () => {
    expect(() => parseArgs(["--nope"])).toThrow(UsageError);
    expect(() => parseArgs(["--size", "XL"])).toThrow(UsageError);
    expect(() => parseArgs(["--reps", "0"])).toThrow(UsageError);
    expect(() => parseArgs(["--k", "abc"])).toThrow(UsageError);
    expect(() => parseArgs(["--tasks", "fact-qa,bogus"])).toThrow(UsageError);
    expect(() => parseArgs(["--arms", "neither"])).toThrow(UsageError);
    expect(() => parseArgs(["--k"])).toThrow(UsageError);
    expect(() => parseArgs(["--yes=1"])).toThrow(UsageError);
    expect(() => parseArgs(["positional"])).toThrow(UsageError);
  });
});

describe("resolvePiBinary", () => {
  it("finds a bare pi name on PATH", () => {
    const cmd = resolvePiBinary({
      piFlag: "pi",
      pathEnv: "/usr/bin:/usr/local/bin",
      fileExists: (p) => p === "/usr/local/bin/pi",
    });
    expect(cmd).toEqual({ file: "/usr/local/bin/pi", prefixArgs: [], isFallback: false });
  });

  it("falls back to node + installed cli.js when not on PATH", () => {
    const cmd = resolvePiBinary({
      piFlag: "pi",
      pathEnv: "/nonexistent",
      fileExists: () => false,
      nodeBinary: "/node",
    });
    expect(cmd.file).toBe("/node");
    expect(cmd.prefixArgs).toEqual([FALLBACK_PI_CLI]);
    expect(cmd.isFallback).toBe(true);
  });

  it("runs an explicit .js path via node", () => {
    const cmd = resolvePiBinary({
      piFlag: "/opt/pi/cli.js",
      pathEnv: "",
      fileExists: () => false,
      nodeBinary: "/node",
    });
    expect(cmd).toEqual({ file: "/node", prefixArgs: ["/opt/pi/cli.js"], isFallback: false });
  });

  it("uses an explicit non-js path directly and treats empty PATH as not-found", () => {
    expect(
      resolvePiBinary({ piFlag: "/opt/pi", pathEnv: undefined, fileExists: () => false }),
    ).toEqual({ file: "/opt/pi", prefixArgs: [], isFallback: false });
    const cmd = resolvePiBinary({
      piFlag: "pi",
      pathEnv: undefined,
      fileExists: () => false,
      nodeBinary: "/node",
    });
    expect(cmd.isFallback).toBe(true);
    expect(cmd.prefixArgs).toEqual([FALLBACK_PI_CLI]);
  });
});

describe("buildPiArgs", () => {
  const argOpts = {
    model: "nan/glm5.3-flash",
    thinking: "off",
    extensionPath: "/repo/src/index.ts",
  };

  it("builds the exact standard-arm argv", () => {
    expect(buildPiArgs("standard", "PROMPT", argOpts)).toEqual([
      "-ne",
      "-ns",
      "-nc",
      "--no-session",
      "--offline",
      "--mode",
      "json",
      "--model",
      "nan/glm5.3-flash",
      "--thinking",
      "off",
      "-p",
      "PROMPT",
    ]);
  });

  it("builds the okf-god argv with exactly the -e pair inserted; prompts stay byte-identical", () => {
    const prompt = "Using the documentation in this workspace… ANSWER: <value>";
    const std = buildPiArgs("standard", prompt, argOpts);
    const okf = buildPiArgs("okf-god", prompt, argOpts);
    const eIdx = okf.indexOf("-e");
    expect(eIdx).toBeGreaterThan(-1);
    expect(okf[eIdx + 1]).toBe("/repo/src/index.ts");
    const withoutE = [...okf.slice(0, eIdx), ...okf.slice(eIdx + 2)];
    expect(withoutE).toEqual(std);
    expect(okf).toContain("-p");
    expect(okf[okf.indexOf("-p") + 1]).toBe(prompt);
    expect(std).not.toContain("-e");
  });

  it("--warm inserts the -p WARM_UP_PROMPT pair right before the final -p pair, for both arms", () => {
    // pi only takes a message that starts with neither `-` nor `@`.
    expect(WARM_UP_PROMPT.startsWith("-")).toBe(false);
    expect(WARM_UP_PROMPT.startsWith("@")).toBe(false);
    for (const arm of ["standard", "okf-god"] as const) {
      const cold = buildPiArgs(arm, "PROMPT", argOpts);
      const warm = buildPiArgs(arm, "PROMPT", argOpts, true);
      const cut = cold.length - 2;
      expect(warm).toEqual([...cold.slice(0, cut), "-p", WARM_UP_PROMPT, ...cold.slice(cut)]);
      expect(warm.slice(-2)).toEqual(["-p", "PROMPT"]);
      expect(warm.filter((a) => a === "-p")).toHaveLength(2);
    }
    // The default regime keeps today's argv byte for byte.
    expect(buildPiArgs("standard", "PROMPT", argOpts, false)).toEqual(
      buildPiArgs("standard", "PROMPT", argOpts),
    );
    expect(buildPiArgs("okf-god", "PROMPT", argOpts, true)).toContain("--no-session");
  });
});

describe("armOrderForRep", () => {
  it("alternates arms per rep and keeps single-arm modes fixed", () => {
    const both: readonly ["standard", "okf-god"] = ["standard", "okf-god"];
    expect(armOrderForRep(0, both)).toEqual(["standard", "okf-god"]);
    expect(armOrderForRep(1, both)).toEqual(["okf-god", "standard"]);
    expect(armOrderForRep(2, both)).toEqual(["standard", "okf-god"]);
    expect(armOrderForRep(3, both)).toEqual(["okf-god", "standard"]);
    expect(armOrderForRep(0, ["okf-god"])).toEqual(["okf-god"]);
    expect(armOrderForRep(1, ["standard"])).toEqual(["standard"]);
  });
});

describe("csv rendering", () => {
  it("csvEscape quotes separators and doubles embedded quotes", () => {
    expect(csvEscape("plain")).toBe("plain");
    expect(csvEscape("a,b")).toBe('"a,b"');
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""');
    expect(csvEscape("line1\nline2")).toBe('"line1\nline2"');
    expect(csvEscape("carriage\rreturn")).toBe('"carriage\rreturn"');
    expect(csvEscape(null)).toBe("");
    expect(csvEscape(42)).toBe("42");
    expect(csvEscape(true)).toBe("true");
  });

  it("runRecordToCsvRow emits CSV_FIELDS-width rows with header and proper quoting", () => {
    const header = csvRow(CSV_FIELDS);
    expect(header.split(",").length).toBe(CSV_FIELDS.length);
    expect(header).toContain("runId,ts,arm,suite,taskId");

    const row = runRecordToCsvRow(
      rec({ arm: "standard", suite: "fact-qa", runId: "r1", extracted: "42, maybe" }),
    );
    const fields = splitCsvLine(row);
    expect(fields.length).toBe(CSV_FIELDS.length);
    expect(fields[0]).toBe("r1");
    expect(fields[2]).toBe("standard");
    expect(fields[3]).toBe("fact-qa");
    expect(fields[12]).toBe("42, maybe"); // quoted, not split
    expect(fields[23]).toBe("m"); // `model`, no longer the last column
    expect(fields.slice(24)).toEqual(["0", "", "", "0", "0", "{}", "false", "0", "0"]);
    expect(fields.slice(-2)).toEqual(["0", "0"]); // ownToolCalls, billedTokens
  });

  it("CSV_FIELDS keeps today's 24 names in order and appends the nine new ones", () => {
    expect(CSV_FIELDS).toHaveLength(33);
    expect(CSV_FIELDS.slice(0, 24)).toEqual([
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
    ]);
    expect(CSV_FIELDS.slice(24)).toEqual([
      "contentTokens",
      "neededTokens",
      "readingEfficiency",
      "toolCalls",
      "readCalls",
      "tools",
      "warm",
      "ownToolCalls",
      "billedTokens",
    ]);
  });

  it("runRecordToCsvRow emits the new fields: null → empty, tools as quoted JSON, warm as true/false", () => {
    const tools = {
      okf_read: { calls: 1, chars: 400, tokens: 100 },
      read: { calls: 1, chars: 80, tokens: 20 },
    };
    const row = splitCsvLine(
      runRecordToCsvRow(
        rec({
          arm: "okf-god",
          suite: "fact-qa",
          contentTokens: 120,
          neededTokens: 50,
          readingEfficiency: 5 / 12,
          toolCalls: 2,
          readCalls: 2,
          tools,
          warm: true,
        }),
      ),
    );
    expect(row).toHaveLength(33);
    expect(row.slice(24)).toEqual([
      "120",
      "50",
      String(5 / 12),
      "2",
      "2",
      JSON.stringify(tools),
      "true",
      "0",
      "0",
    ]);
    expect(row[29]).toBe(
      '{"okf_read":{"calls":1,"chars":400,"tokens":100},"read":{"calls":1,"chars":80,"tokens":20}}',
    );
    // A comma inside a tool name keeps the row's width: the JSON is quoted.
    const quoted = splitCsvLine(
      runRecordToCsvRow(
        rec({
          arm: "standard",
          suite: "fact-qa",
          tools: { "a,b": { calls: 1, chars: 8, tokens: 2 } },
        }),
      ),
    );
    expect(quoted).toHaveLength(33);
    expect(quoted[29]).toBe('{"a,b":{"calls":1,"chars":8,"tokens":2}}');
    expect(quoted.slice(24)).toEqual([
      "0",
      "",
      "",
      "0",
      "0",
      '{"a,b":{"calls":1,"chars":8,"tokens":2}}',
      "false",
      "0",
      "0",
    ]);
  });

  /** Minimal CSV field splitter honoring double-quote escaping (test-only). */
  function splitCsvLine(line: string): string[] {
    const out: string[] = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (inQuotes) {
        if (ch === '"') {
          if (line[i + 1] === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          cur += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        out.push(cur);
        cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  }
});

describe("mean/stddev", () => {
  it("computes arithmetic mean and sample stddev", () => {
    expect(mean([1, 2, 3])).toBe(2);
    expect(mean([])).toBe(0);
    expect(mean([5])).toBe(5);
    expect(stddev([2, 4])).toBeCloseTo(Math.SQRT2, 12);
    expect(stddev([5])).toBe(0);
    expect(stddev([1, 1, 1])).toBe(0);
    expect(stddev([])).toBe(0);
  });
});

describe("summarize", () => {
  it("groups by arm x suite with counts, accuracy, and token means", () => {
    const rows = summarize([
      rec({ arm: "standard", suite: "fact-qa", runId: "a", correct: true }),
      rec({
        arm: "standard",
        suite: "fact-qa",
        runId: "b",
        correct: false,
        timedOut: true,
        exitCode: null,
        signal: "SIGTERM",
        inputTokens: 200,
        totalTokens: 250,
        wallMs: 3000,
      }),
      rec({
        arm: "okf-god",
        suite: "fact-qa",
        runId: "c",
        inputTokens: 300,
        totalTokens: 400,
        wallMs: 2000,
      }),
    ]);
    expect(rows).toHaveLength(2);
    const std = rows.find((r) => r.arm === "standard")!;
    expect(std.suite).toBe("fact-qa");
    expect(std.runs).toBe(2);
    expect(std.completed).toBe(1);
    expect(std.timedOut).toBe(1);
    expect(std.accuracyMean).toBeCloseTo(0.5, 12);
    expect(std.inputTokensMean).toBe(150);
    expect(std.totalTokensMean).toBe(180); // (110 + 250) / 2
    expect(std.wallMsMean).toBe(2000);
    const okf = rows.find((r) => r.arm === "okf-god")!;
    expect(okf.runs).toBe(1);
    expect(okf.accuracyMean).toBe(1);
    expect(okf.accuracyStddev).toBe(0);
  });

  it("separates suites within the same arm", () => {
    const rows = summarize([
      rec({ arm: "standard", suite: "fact-qa", correct: true }),
      rec({ arm: "standard", suite: "multi-hop", correct: false }),
    ]);
    expect(rows.map((r) => r.suite).sort()).toEqual(["fact-qa", "multi-hop"]);
  });

  it("aggregates the four reading-efficiency pairs; the nullable ones are null when no record has a value", () => {
    const rows = summarize([
      rec({
        arm: "standard",
        suite: "fact-qa",
        contentTokens: 100,
        neededTokens: 50,
        readingEfficiency: 0.5,
        toolCalls: 2,
      }),
      rec({
        arm: "standard",
        suite: "fact-qa",
        contentTokens: 300,
        neededTokens: 150,
        readingEfficiency: 0.5,
        toolCalls: 4,
      }),
      rec({
        arm: "okf-god",
        suite: "fact-qa",
        contentTokens: 0,
        neededTokens: null,
        readingEfficiency: null,
        toolCalls: 0,
      }),
    ]);
    const std = rows.find((r) => r.arm === "standard")!;
    expect(std.contentTokensMean).toBe(200);
    expect(std.contentTokensStddev).toBeCloseTo(Math.SQRT2 * 100, 9);
    expect(std.neededTokensMean).toBe(100);
    expect(std.neededTokensStddev).toBeCloseTo(Math.SQRT2 * 50, 9);
    expect(std.readingEfficiencyMean).toBe(0.5);
    expect(std.readingEfficiencyStddev).toBe(0);
    expect(std.toolCallsMean).toBe(3);
    expect(std.toolCallsStddev).toBeCloseTo(Math.SQRT2, 12);
    const okf = rows.find((r) => r.arm === "okf-god")!;
    expect(okf.runs).toBe(1);
    expect(okf.contentTokensMean).toBe(0);
    expect(okf.toolCallsMean).toBe(0);
    expect(okf.neededTokensMean).toBeNull();
    expect(okf.neededTokensStddev).toBeNull();
    expect(okf.readingEfficiencyMean).toBeNull();
    expect(okf.readingEfficiencyStddev).toBeNull();
  });

  it("averages needed tokens and efficiency over the records that have a value only", () => {
    const [mixed] = summarize([
      rec({ arm: "standard", suite: "multi-hop", neededTokens: 40, readingEfficiency: 2 }),
      rec({ arm: "standard", suite: "multi-hop" }), // null: no manifest entry
    ]);
    expect(mixed!.runs).toBe(2);
    expect(mixed!.neededTokensMean).toBe(40);
    expect(mixed!.neededTokensStddev).toBe(0);
    expect(mixed!.readingEfficiencyMean).toBe(2);
    expect(mixed!.readingEfficiencyStddev).toBe(0);
  });
});

describe("renderSummary", () => {
  const info: SummaryInfo = {
    generatedAt: "2026-10-13T00:00:00.000Z",
    model: "nan/glm5.3-flash",
    thinking: "off",
    size: "S",
    seed: 42,
    reps: 3,
    arms: ["standard", "okf-god"],
    suites: ["fact-qa", "multi-hop"],
    totalRuns: 4,
    outDir: "/out",
    warm: false,
  };

  it("renders the table, delta rows, and all three honesty notes", () => {
    const rows = summarize([
      rec({ arm: "standard", suite: "fact-qa", correct: true }),
      rec({ arm: "standard", suite: "multi-hop", correct: false }),
      rec({ arm: "okf-god", suite: "fact-qa", correct: true }),
      rec({ arm: "okf-god", suite: "multi-hop", correct: true }),
    ]);
    const md = renderSummary(info, rows);
    expect(md).toContain("# okf-god benchmark summary");
    expect(md).toContain("| standard | fact-qa |");
    expect(md).toContain("| okf-god | multi-hop |");
    expect(md).toContain("Two-arm delta");
    expect(md).toContain("okf-god's tool declarations are part of the treatment");
    expect(md).toContain("cost input tokens even when unused");
    expect(md).toContain("cache-cold");
    expect(md).toContain("indicative, not statistically conclusive");
  });

  it("omits the delta section when only one arm ran", () => {
    const md = renderSummary(info, summarize([rec({ arm: "standard", suite: "fact-qa" })]));
    expect(md).not.toContain("Two-arm delta");
    expect(md).toContain("indicative, not statistically conclusive");
  });

  const twoArmRows = () =>
    summarize([
      rec({
        arm: "standard",
        suite: "fact-qa",
        contentTokens: 100,
        neededTokens: 50,
        readingEfficiency: 0.5,
        toolCalls: 2,
      }),
      rec({
        arm: "okf-god",
        suite: "fact-qa",
        contentTokens: 60,
        neededTokens: 50,
        readingEfficiency: 5 / 6,
        toolCalls: 1,
      }),
    ]);

  it("keeps the eleven columns and appends the four new ones to both tables (cold regime)", () => {
    const md = renderSummary(info, twoArmRows());
    const lines = md.split("\n");
    expect(lines[6]).toBe("- Runs recorded: 4 (raw data: `raw.jsonl` / `raw.csv` here)");
    expect(lines[7]).toBe("- Regime: cache-cold");
    expect(lines[8]).toBe(
      "- Prompt: plain — both arms get the same prompt scaffolding, so the okf-god arm must decide to use the tool",
    );
    expect(md).not.toContain("cache-warm");
    expect(lines.find((l) => l.startsWith("| Arm |"))).toBe(
      "| Arm | Suite | Runs | Completed | Timed out | Accuracy | Input tok | Output tok | CacheRead tok | Billed tok | Total tok | Wall ms (mean) | Content tok | Needed tok | Efficiency | Calls/run | Okf/run |",
    );
    expect(lines.find((l) => l.startsWith("| Suite |"))).toBe(
      "| Suite | Accuracy | Input tok | Output tok | CacheRead tok | Billed tok | Total tok | Wall ms | Content tok | Needed tok | Efficiency | Calls/run | Okf/run |",
    );
    // Tokens rounded like the token columns, efficiency at three decimals, calls at two.
    expect(md).toContain("| 100 ± 0 | 50 ± 0 | 0.500 ± 0.000 | 2.00 ± 0.00 |");
    expect(md).toContain("| 60 ± 0 | 50 ± 0 | 0.833 ± 0.000 | 1.00 ± 0.00 |");
    // Delta: okf-god − standard, — when a cell has no value.
    expect(md).toContain(
      "| fact-qa | +0.000 | +0 | +0 | +0 | +0 | +0 | +0 | -40 | +0 | +0.333 | -1.00 | +0.00 |",
    );
  });

  it("names the cache-warm regime in the header and replaces the cold note with the warm one", () => {
    const md = renderSummary({ ...info, warm: true }, twoArmRows());
    const lines = md.split("\n");
    expect(lines[7]).toBe("- Regime: cache-warm");
    expect(lines[8]).toMatch(/^- Prompt: (plain|guided) — /);
    expect(md).not.toContain("cache-cold");
    expect(md).not.toContain("--no-session` keeps both arms cache-cold");
    const note = lines.find((l) => l.startsWith("- Regime cache-warm"))!;
    expect(note).toContain("(`--warm`)");
    expect(note).toContain("warm-up prompt preceded every measured prompt in the same session");
    expect(note).toContain("no tool use");
    expect(note).toContain("fixed prefix (system prompt and tool declarations)");
    expect(note).toContain("`cacheRead` tokens are the evidence of what was warm");
    expect(note).toContain("`--no-session` stays in the argv and only disables persistence");
  });

  it("shows — for a cell whose records all have neededTokens null, in both tables and both regimes", () => {
    const rows = summarize([
      rec({ arm: "standard", suite: "fact-qa", neededTokens: null, readingEfficiency: null }),
      rec({ arm: "okf-god", suite: "fact-qa", neededTokens: null, readingEfficiency: null }),
    ]);
    for (const warm of [false, true]) {
      const md = renderSummary({ ...info, warm }, rows);
      expect(md).toContain("- Regime: cache-");
      // Both per-arm rows: content 0, needed —, efficiency —, calls 0.
      expect(md.match(/\| 0 ± 0 \| — \| — \| 0\.00 ± 0\.00 \|/g)).toHaveLength(2);
      // Delta row: content and calls are numbers, needed and efficiency —.
      expect(md).toContain(
        "| fact-qa | +0.000 | +0 | +0 | +0 | +0 | +0 | +0 | +0 | — | — | +0.00 | +0.00 |",
      );
    }
  });

  it("renders the four new honesty notes in both regimes", () => {
    const rows = summarize([rec({ arm: "standard", suite: "fact-qa" })]);
    for (const warm of [false, true]) {
      const md = renderSummary({ ...info, warm }, rows);
      expect(md).toContain(
        "- `Content tok`, `Needed tok` and `Efficiency` are chars/4 estimates, not the provider's tokenizer.",
      );
      expect(md).toContain(
        '- `Efficiency` is `—` when an invocation returned no document read (a `read` result, an `okf` result whose call had `operation: "read"`, ',
      );
      // Neither regime claims that `—` means the arm read no document content.
      expect(md).not.toContain("returned no document content");
      expect(md).toContain(
        "or `okf_read` as in captures recorded before `okf` replaced it), or when needed tokens are unavailable. Document content fetched through `bash` or another tool is not counted in `Content tok`: it shows only in that tool's entry of the raw `tools` breakdown.",
      );
      expect(md).toContain(
        "- `Needed tok` come from `manifest.json` (issue #3) and are unavailable (`—`) without it.",
      );
      expect(md).toContain(
        "- `Content tok` counts whole tool results: an `okf` read result (`okf_read` in older captures) carries its summary header and links line, a `read` result the file's lines, frontmatter included, and any truncation notice, ",
      );
      expect(md).toContain(
        "so an efficiency below 1 does not by itself mean the arm read more than the gold section.",
      );
      expect(md).toContain("okf-god's tool declarations are part of the treatment");
      expect(md).toContain(
        "- Small N — treat numbers as indicative, not statistically conclusive.",
      );
    }
    // The cold regime keeps today's note unchanged.
    expect(renderSummary(info, rows)).toContain("- `--no-session` keeps both arms cache-cold.");
  });
});

describe("plan helpers", () => {
  it("mungeTimestamp strips colons and dots from ISO timestamps", () => {
    expect(mungeTimestamp("2026-10-13T09:15:42.123Z")).toBe("2026-10-13T09-15-42-123Z");
    expect(mungeTimestamp("2026-10-13T09:15:42Z")).toBe("2026-10-13T09-15-42Z");
  });

  it("planCounts caps task counts at k and pool size", () => {
    expect(planCounts("S", 8)).toEqual({
      concepts: 30,
      chains: 4,
      factQaUpTo: 8,
      multiHop: 4,
      typedMultihop: 3,
      inForce: 2,
      negativeControl: 2,
    });
    expect(planCounts("S", 100)).toEqual({
      concepts: 30,
      chains: 4,
      factQaUpTo: 60,
      multiHop: 4,
      typedMultihop: 3,
      inForce: 2,
      negativeControl: 2,
    });
    expect(planCounts("M", 8).concepts).toBe(120);
    expect(planCounts("L", 8).concepts).toBe(500);
  });

  it("accepts the typed suites explicitly in canonical order; the default plan is unchanged", () => {
    expect(parseArgs(["--tasks", "negative-control,typed-multihop"]).suites).toEqual([
      "typed-multihop",
      "negative-control",
    ]);
    expect(parseArgs(["--tasks", "in-force"]).suites).toEqual(["in-force"]);
    expect(parseArgs([]).suites).toEqual(["fact-qa", "multi-hop"]);
  });

  it("renderPlan prints the regime: cache-cold by default, cache-warm naming the warm-up prompt with --warm", () => {
    const planInfo: PlanInfo = {
      size: "S",
      seed: 42,
      k: 8,
      reps: 3,
      suites: ["fact-qa", "multi-hop"],
      armsMode: "both",
      arms: ["standard", "okf-god"],
      model: "nan/glm5.3-flash",
      thinking: "off",
      warm: false,
      timeoutMs: 180_000,
      outDir: "/out",
      pi: { file: "pi", prefixArgs: [], isFallback: false },
      extensionPath: "/repo/src/index.ts",
      concepts: 30,
      chains: 4,
      factQa: 8,
      multiHop: 4,
      typedMultihop: 0,
      inForce: 0,
      negativeControl: 0,
      countsExact: false,
    };
    const cold = renderPlan(planInfo);
    expect(cold.split("\n")).toContain(
      "  regime:   cache-cold (the measured prompt is the session's first)",
    );
    expect(cold).not.toContain("cache-warm");
    const warm = renderPlan({ ...planInfo, warm: true });
    expect(warm.split("\n")).toContain(
      "  regime:   cache-warm (--warm: a warm-up prompt precedes every measured prompt in the same session)",
    );
    expect(warm).not.toContain("cache-cold");
    // Only the regime line differs.
    expect(warm.split("\n").filter((l) => !l.includes("regime:"))).toEqual(
      cold.split("\n").filter((l) => !l.includes("regime:")),
    );
  });
});

describe("neededTokensByTask", () => {
  it("maps id → floor(gold.chars / 4) and skips every entry without a usable gold section", () => {
    const manifest = {
      tasks: [
        {
          id: "fact-qa-a",
          suite: "fact-qa",
          gold: {
            file: "docs/a.md",
            headingPath: ["A", "Facts"],
            startLine: 3,
            endLine: 5,
            chars: 811,
          },
        },
        { id: "negative-control-x", suite: "negative-control", gold: null },
        { id: "fact-qa-b", suite: "fact-qa", gold: "docs/b.md" }, // not an object
        { id: "fact-qa-c", suite: "fact-qa", gold: { chars: 0 } }, // not positive
        { id: "fact-qa-d", suite: "fact-qa", gold: { chars: -4 } },
        { id: "fact-qa-e", suite: "fact-qa", gold: { chars: "800" } }, // not a number
        { id: "fact-qa-f", suite: "fact-qa", gold: { chars: Number.POSITIVE_INFINITY } },
        { suite: "fact-qa", gold: { chars: 800 } }, // no id
      ],
    };
    expect(neededTokensByTask(manifest)).toEqual(new Map([["fact-qa-a", 202]]));
    expect(neededTokensByTask({ tasks: [{ id: "l", gold: { chars: 4000.9 } }] })).toEqual(
      new Map([["l", 1000]]),
    );
  });

  it("returns an empty lookup for a missing value or a foreign shape, nothing for an unknown id", () => {
    for (const foreign of [
      undefined,
      null,
      "manifest",
      [],
      { tasks: "x" },
      { tasks: [null, "x", []] },
      {},
    ]) {
      expect(neededTokensByTask(foreign)).toEqual(new Map());
    }
    const lookup = neededTokensByTask({ tasks: [{ id: "a", gold: { chars: 8 } }] });
    expect(lookup.get("other")).toBeUndefined();
    expect(lookup.get("a")).toBe(2);
  });
});

describe("readingEfficiency", () => {
  it("is needed / content, null when needed tokens are unknown or no content was returned", () => {
    expect(readingEfficiency(202, 100)).toBe(2.02);
    expect(readingEfficiency(50, 200)).toBe(0.25);
    expect(readingEfficiency(null, 100)).toBeNull();
    expect(readingEfficiency(202, 0)).toBeNull();
    expect(readingEfficiency(null, 0)).toBeNull();
  });
});

describe("warm-regime wall clock", () => {
  it("wallMsOf runs from the first agent_settled to close only under --warm, and only when one was seen", () => {
    expect(wallMsOf({ startedAt: 1000, endedAt: 5000, firstSettledAt: 3000, warm: true })).toBe(
      2000,
    );
    expect(wallMsOf({ startedAt: 1000, endedAt: 5000, firstSettledAt: 3000, warm: false })).toBe(
      4000,
    );
    expect(wallMsOf({ startedAt: 1000, endedAt: 5000, firstSettledAt: null, warm: true })).toBe(
      4000,
    );
  });

  it("createSettledWatcher times the first complete agent_settled even when its bytes arrive in two chunks", () => {
    const record = `${JSON.stringify({ type: "agent_settled", aborted: false })}\n`;
    const cut = Math.floor(record.length / 2);
    const stamps = [11, 22, 33];
    const watcher = createSettledWatcher(() => stamps.shift() ?? -1);
    watcher.push(`${JSON.stringify({ type: "turn_end" })}\n${record.slice(0, cut)}`);
    expect(watcher.firstSettledAt).toBeNull(); // half a record is not a record yet
    watcher.push(record.slice(cut));
    expect(watcher.firstSettledAt).toBe(11);
    watcher.push(`${record}${record}`);
    expect(watcher.firstSettledAt).toBe(11); // the first one wins; later ones are not timed
    expect(stamps).toEqual([22, 33]);
  });

  it("ignores other records, malformed lines and a CR before the LF", () => {
    const watcher = createSettledWatcher(() => 7);
    watcher.push(
      `${JSON.stringify({ type: "agent_end", messages: [] })}\nnot json\n{"type":"agent_settled"`,
    );
    expect(watcher.firstSettledAt).toBeNull(); // the settled record is still incomplete
    watcher.push(',"aborted":false}\r\n');
    expect(watcher.firstSettledAt).toBe(7);
  });
});
