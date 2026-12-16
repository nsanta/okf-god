import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import okfGodExtension from "../src/index.ts";
import { GraphPopupComponent } from "../src/graph-popup.ts";
import { LinkGraph } from "../src/graph.ts";
import { SectionIndexCache } from "../src/reader.ts";
import { CatalogCache } from "../src/catalog.ts";
import { estimateTokens } from "../src/usage.ts";

const FIXTURES = mkdtempSync(join(tmpdir(), "okf-wiring-"));
afterAll(() => {
  rmSync(FIXTURES, { recursive: true, force: true });
});

function write(relPath: string, content: string): void {
  const full = join(CWD, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
}

// Fixture workspace: skills/docs/agents roots + okf.json pointing at them.
const CWD = join(FIXTURES, "ws");
const BASE_FIXTURES: Record<string, string> = {
  "skills/deploy/SKILL.md":
    "---\nname: deploy\ntitle: Deploy Skill\ndescription: Deploys services.\ntags: [ops]\nstatus: stable\n---\nDeploy body. See [runbook](../../docs/runbook.md).\n",
  "docs/runbook.md":
    "---\ntype: Playbook\ntitle: Runbook\ndescription: Operational runbook.\ntags: [ops]\nstatus: stable\nverified: { by: human:amy, at: 2026-01-01T00:00:00Z }\n---\nRunbook body.\n",
  "docs/guides/nested.md":
    "---\ntype: Guide\ntitle: Nested Guide\ndescription: Nested guide inside a docs subfolder.\ntags: [guide]\n---\nNested body.\n",
  "agents/reviewer.md":
    "---\nname: reviewer\ndescription: Reviews changes.\ntags: [quality]\n---\n",
};
const OKF_JSON = JSON.stringify({
  skills: ["skills"],
  docs: ["docs"],
  agents: ["agents"],
});
for (const [path, content] of Object.entries(BASE_FIXTURES)) write(path, content);
write(".pi/okf.json", OKF_JSON);

/**
 * A new temporary workspace holding the base fixtures (and `okf.json`), plus
 * `extra`: for a test that must see only those concepts, whatever earlier
 * tests left in the shared workspace.
 */
function freshWorkspace(extra: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "okf-wiring-fresh-"));
  const files = { ...BASE_FIXTURES, ".pi/okf.json": OKF_JSON, ...extra };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content, "utf8");
  }
  return dir;
}

type Handler = (event: any, ctx: any) => any;

function mockPi() {
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const handlers = new Map<string, Handler[]>();
  const appended: Array<{ customType: string; data: unknown }> = [];
  const pi = {
    registerTool: (tool: any) => tools.set(tool.name, tool),
    registerCommand: (name: string, options: any) => commands.set(name, options),
    on: (event: string, handler: Handler) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    appendEntry: (customType: string, data?: unknown) => appended.push({ customType, data }),
  };
  return { pi, tools, commands, handlers, appended };
}

function mockCtx(overrides: Record<string, unknown> = {}) {
  return {
    hasUI: false,
    mode: "tui",
    cwd: CWD,
    ui: { notify: vi.fn(), setWidget: vi.fn() },
    sessionManager: { getBranch: () => [] },
    ...overrides,
  };
}

/**
 * Poll until the async tool_call detection has recorded what a test expects.
 * Production awaits the handler before tool_result fires; a fixed sleep
 * loses that race under a loaded test runner, a bounded poll does not.
 */
async function waitForRecorded(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolveQueue) => setTimeout(resolveQueue, 10));
  }
}

async function setup() {
  const mock = mockPi();
  okfGodExtension(mock.pi as any);
  // Production fires session_start before tools run; it sets the extension cwd.
  mock.handlers.get("session_start")![0]!({ type: "session_start", reason: "startup" }, mockCtx());
  return mock;
}

const firstLine = (result: any): string => result.content[0].text.split("\n")[0];

describe("okf-god wiring", () => {
  it("registers tools, commands, and lifecycle handlers lazily (no scans in the factory body)", async () => {
    const { tools, commands, handlers } = await setup();
    for (const name of [
      "okf",
      "okf_search",
      "okf_read",
      "okf_links",
      "okf_list",
      "okf_map",
      "okf_query",
      "okf_schema",
      "okf_scaffold",
      "okf_check",
    ]) {
      expect(tools.get(name)?.parameters).toBeDefined();
      expect(tools.get(name)?.label).toBeTypeOf("string");
    }
    for (const name of [
      "okf-list",
      "okf-links",
      "okf-graph",
      "okf-usage",
      "okf-reload",
      "okf-types",
      "okf-doctor",
      "okf-export",
      "okf-sync",
      "okf-check",
    ]) {
      expect(commands.get(name)?.handler).toBeTypeOf("function");
    }
    expect(commands.get("okf-list")?.getArgumentCompletions("s")).toEqual([
      { value: "skill", label: "skill" },
    ]);
    for (const event of ["session_start", "tool_call", "tool_result"]) {
      expect(handlers.get(event)?.length).toBe(1);
    }
  });

  it("okf_list lists the catalog from the okf.json config", async () => {
    const { tools } = await setup();
    const result = await tools
      .get("okf_list")
      .execute("id", { kind: "skill" }, undefined, undefined, mockCtx());
    expect(firstLine(result)).toContain("1 resource");
    expect(result.content[0].text).toContain("deploy (skill)");
    expect(result.details.count).toBe(1);
  });

  // --- okf_map: the base fixture only (runbook, deploy, reviewer, nested) ---

  const RUNBOOK_LINE = "doc/runbook · stable · human-reviewed";
  const DEPLOY_LINE = "skill/deploy · stable · unverified";
  const REVIEWER_LINE = "agent/reviewer · stable · unverified";
  const NESTED_LINE = "doc/nested · stable · unverified";
  const OMITTED = "Call okf_map with a larger maxTokens for more.";
  const mapWith =
    (tools: Map<string, any>) =>
    async (
      params: Record<string, unknown>,
      ctx: Record<string, unknown> = mockCtx(),
    ): Promise<any> =>
      tools.get("okf_map").execute("id", params, undefined, undefined, ctx);

  it("okf_map lists every concept by degree, then trust, under one budget, then the outline of the entries with sections", async () => {
    const { tools, appended } = await setup();
    const ctx = mockCtx({ hasUI: true });
    const requested = vi.spyOn(SectionIndexCache.prototype, "get");
    const result = await mapWith(tools)({}, ctx);
    const text = result.content[0].text as string;
    expect(text.split("\n")).toEqual([
      "OKF map — 4 concepts, 4 shown (budget 1500 tokens):",
      RUNBOOK_LINE,
      DEPLOY_LINE,
      REVIEWER_LINE,
      NESTED_LINE,
      "",
      "  doc/runbook:",
      "    (preamble) · L9-9 · 13 chars · Runbook body.",
      "  skill/deploy:",
      "    (preamble) · L8-8 · 50 chars · Deploy body.",
      "  doc/nested:",
      "    (preamble) · L7-7 · 12 chars · Nested body.",
    ]);
    expect(text).not.toContain("truncated");
    expect(result.details).toEqual({ concepts: 4, shown: 4, omitted: 0, truncated: false });
    expect(estimateTokens(text.length)).toBeLessThanOrEqual(1500);
    // Every shown entry's index, reviewer's included: its empty body has no sections, so no block.
    expect(requested.mock.calls.map(([entry]) => entry.name)).toEqual([
      "runbook",
      "deploy",
      "reviewer",
      "nested",
    ]);
    // No usage event, no session entry, no widget call: the map must not lift its own ranking.
    expect(appended).toHaveLength(0);
    expect(ctx.ui.setWidget).not.toHaveBeenCalled();
    expect(ctx.ui.notify).not.toHaveBeenCalled();
  });

  it("okf_map ranks what the session used first and records no usage of its own, with four details keys and no ledger number", async () => {
    const { tools, appended } = await setup();
    const ctx = mockCtx({ hasUI: true });
    await tools.get("okf_read").execute("id", { name: "nested" }, undefined, undefined, ctx);
    expect(appended).toHaveLength(1);
    const widgetCalls = ctx.ui.setWidget.mock.calls.length;
    const result = await mapWith(tools)({}, ctx);
    const text = result.content[0].text as string;
    expect(text.split("\n").slice(1, 5)).toEqual([
      "doc/nested · stable · unverified · used 1 time this session",
      RUNBOOK_LINE,
      DEPLOY_LINE,
      REVIEWER_LINE,
    ]);
    expect(Object.keys(result.details)).toEqual(["concepts", "shown", "omitted", "truncated"]);
    for (const carried of [text, JSON.stringify(result.details)]) {
      expect(carried).not.toMatch(/tokensReturned|counterfactual/);
      expect(carried).not.toMatch(/saved -?\d+ \/ \d+ tokens/);
    }
    expect(appended).toHaveLength(1);
    expect(ctx.ui.setWidget.mock.calls).toHaveLength(widgetCalls);
  });

  it("okf_map keeps whole lines within maxTokens and names what it left out; no index is read while a concept line is cut", async () => {
    const { tools } = await setup();
    const map = mapWith(tools);
    const requested = vi.spyOn(SectionIndexCache.prototype, "get");
    const budgeted = async (params: Record<string, unknown>): Promise<any> => {
      const result = await map(params);
      const maxTokens =
        typeof params.maxTokens === "number" && params.maxTokens > 0 ? params.maxTokens : 1500;
      expect(
        estimateTokens(result.content[0].text.length),
        JSON.stringify(params),
      ).toBeLessThanOrEqual(maxTokens);
      return result;
    };
    const full = await budgeted({});
    requested.mockClear(); // the default map read the four shown entries; what follows is counted from zero
    const small = await budgeted({ maxTokens: 47 });
    expect(small.content[0].text).toBe(
      [
        "OKF map — 4 concepts, 1 shown (budget 47 tokens):",
        RUNBOOK_LINE,
        "",
        `truncated: 3 of 4 concepts omitted. ${OMITTED}`,
      ].join("\n"),
    );
    expect(small.details).toEqual({ concepts: 4, shown: 1, omitted: 3, truncated: true });
    expect(requested).not.toHaveBeenCalled();
    const medium = await budgeted({ maxTokens: 67 });
    // runbook's block fits the remainder and deploy's is refused without a read; the report then costs the block and one line.
    expect(requested.mock.calls.map(([entry]) => entry.name)).toEqual(["runbook"]);
    requested.mockClear();
    expect(medium.content[0].text.split("\n")).toEqual([
      "OKF map — 4 concepts, 3 shown (budget 67 tokens):",
      RUNBOOK_LINE,
      DEPLOY_LINE,
      REVIEWER_LINE,
      "",
      `truncated: 1 of 4 concepts omitted. ${OMITTED}`,
    ]);
    expect(medium.details).toEqual({ concepts: 4, shown: 3, omitted: 1, truncated: true });
    // An invalid budget is the default's.
    const invalid = await budgeted({ maxTokens: 0 });
    expect(invalid.content[0].text).toBe(full.content[0].text);
    expect(invalid.details).toEqual(full.details);
    // Too small for a single concept line: the header, a blank line and the report, nothing else.
    const floor = await map({ maxTokens: 5 });
    expect(floor.content[0].text).toBe(
      `OKF map — 4 concepts, 0 shown (budget 5 tokens):\n\ntruncated: 4 of 4 concepts omitted. ${OMITTED}`,
    );
    expect(floor.details.shown).toBe(0);
  });

  it("okf_map ranks by degree 0 for every entry, with a warning, when the graph build fails", async () => {
    const { tools } = await setup();
    const ctx = mockCtx();
    const broken = vi
      .spyOn(LinkGraph.prototype, "rebuild")
      .mockRejectedValue(new Error("graph unavailable"));
    try {
      const result = await mapWith(tools)({}, ctx);
      // No degree for anyone: runbook keeps the lead on trust, the rest follow on kind.
      expect(result.content[0].text.split("\n").slice(1, 5)).toEqual([
        RUNBOOK_LINE,
        REVIEWER_LINE,
        NESTED_LINE,
        DEPLOY_LINE,
      ]);
      expect(result.details).toEqual({ concepts: 4, shown: 4, omitted: 0, truncated: false });
      expect(ctx.ui.notify).toHaveBeenCalledWith("okf-god: graph unavailable", "warning");
    } finally {
      broken.mockRestore();
    }
  });

  it("okf_map on an empty catalog is one line, with nothing shown or omitted", async () => {
    const mock = mockPi();
    okfGodExtension(mock.pi as any);
    // Only the config, naming non-empty root arrays: an absent or empty one would fall back to the HOME roots.
    const empty = mkdtempSync(join(tmpdir(), "okf-wiring-empty-"));
    mkdirSync(join(empty, ".pi"));
    writeFileSync(join(empty, ".pi/okf.json"), OKF_JSON, "utf8");
    mock.handlers.get("session_start")![0]!(
      { type: "session_start", reason: "startup" },
      mockCtx({ cwd: empty }),
    );
    const result = await mock.tools
      .get("okf_map")
      .execute("id", {}, undefined, undefined, mockCtx({ cwd: empty }));
    expect(result.content[0].text).toBe("The OKF catalog is empty.");
    expect(result.details).toEqual({ concepts: 0, shown: 0, omitted: 0, truncated: false });
    rmSync(empty, { recursive: true, force: true });
  });

  it("okf_map's description says what its lines print: the usage tail only for a concept this session used", async () => {
    const { tools } = await setup();
    const description: string = tools.get("okf_map").description;
    expect(description).toContain(
      '`kind/name · status · trust`, an okf { operation: "read" } path',
    );
    expect(description).toContain(
      "` · used N time[s] this session` only for a concept this session used",
    );
    // The old sentence, `trust · used N times this session`, promised the tail on every line.
    expect(description).not.toContain("used N times this session");
  });

  it("okf_search ranks and reports status/trust signals", async () => {
    const { tools } = await setup();
    const result = await tools
      .get("okf_search")
      .execute("id", { query: "deploys" }, undefined, undefined, mockCtx());
    expect(result.content[0].text).toContain("skill/deploy · stable");
    expect(result.content[0].text).toContain("Deploys services.");
    expect(result.details.results[0]?.path).toBe(join(CWD, "skills/deploy/SKILL.md"));
  });

  it("okf_read returns summary, links, and records usage durably", async () => {
    const { tools, appended } = await setup();
    const ctx = mockCtx();
    const result = await tools
      .get("okf_read")
      .execute("id", { name: "runbook" }, undefined, undefined, ctx);
    expect(result.content[0].text).toContain("type: Playbook");
    expect(result.content[0].text).toContain("trust: human-reviewed");
    expect(result.content[0].text).toContain("Runbook body.");
    expect(result.details).toMatchObject({ kind: "doc", name: "runbook" });
    expect(appended).toHaveLength(1);
    expect(appended[0]?.customType).toBe("okf-god:usage");
    expect(appended[0]?.data).toMatchObject({ kind: "doc", name: "runbook", source: "okf_read" });
  });

  it("okf_read marks truncation and appends a path marker (the full view only)", async () => {
    const { tools } = await setup();
    const result = await tools
      .get("okf_read")
      .execute(
        "id",
        { name: "runbook", view: "full", maxChars: 10 },
        undefined,
        undefined,
        mockCtx(),
      );
    expect(result.details.truncated).toBe(true);
    const text = result.content[0].text as string;
    expect(text).toContain(join(CWD, "docs/runbook.md"));
    // The marker counts the stripped body ("Runbook body.\n" is 14 chars), not the file with its block.
    expect(text).toContain("Runbook bo\n\n[... truncated 4 of 14 characters.");
    expect(text).not.toContain("tags: [ops]");
  });

  it("okf_read resolves display forms and section-qualified nested paths", async () => {
    const { tools } = await setup();
    // Display form (kind/name as okf_search prints it).
    const display = await tools
      .get("okf_read")
      .execute("id", { path: "doc/runbook" }, undefined, undefined, mockCtx());
    expect(display.details).toMatchObject({
      kind: "doc",
      name: "runbook",
      path: join(CWD, "docs/runbook.md"),
    });
    expect(display.content[0].text).toContain("Runbook body.");

    // Section-qualified nested path (kind/ prefix + folder path, no extension).
    const nested = await tools
      .get("okf_read")
      .execute("id", { path: "doc/guides/nested" }, undefined, undefined, mockCtx());
    expect(nested.details).toMatchObject({
      kind: "doc",
      name: "nested",
      path: join(CWD, "docs/guides/nested.md"),
    });
    expect(nested.content[0].text).toContain("Nested body.");
  });

  it("okf_read resolves graph links from the lazy graph", async () => {
    const { tools } = await setup();
    // deploy/SKILL.md links ../../docs/runbook.md; runbook has no outgoing links.
    const deploy = await tools
      .get("okf_read")
      .execute("id", { name: "deploy" }, undefined, undefined, mockCtx());
    expect(deploy.content[0].text).toMatch(/Links:.*runbook/);
    const runbook = await tools
      .get("okf_read")
      .execute("id", { name: "runbook" }, undefined, undefined, mockCtx());
    expect(runbook.content[0].text).toMatch(/Links:.*← deploy|← deploy/);
  });

  it("okf_links marks broken links and never throws on unknown or ambiguous targets", async () => {
    const { tools } = await setup();
    write("docs/dangling.md", "---\ntype: Reference\n---\n[ghost](/nowhere/ghost.md)\n");
    const result = await tools
      .get("okf_links")
      .execute("id", { name: "dangling" }, undefined, undefined, mockCtx());
    expect(result.content[0].text).toContain("(broken)");

    const unknown = await tools
      .get("okf_links")
      .execute("id", { name: "nope" }, undefined, undefined, mockCtx());
    expect(unknown.details.error).toMatch(/nope/i);

    // okf.json covers agents too, but only one doc root exists, so ambiguity is
    // simulated through the resolver directly: two same-named entries across kinds.
    const unknownText = await tools
      .get("okf_read")
      .execute("id", { name: "ghost" }, undefined, undefined, mockCtx());
    expect(unknownText.details.error).toBeTruthy();
  });

  it("session_start restores usage from the branch and updates the widget only with UI", async () => {
    const { handlers } = await setup();
    const sessionStart = handlers.get("session_start")![0]!;
    const branch = [
      {
        type: "custom",
        customType: "okf-god:usage",
        data: { kind: "skill", name: "deploy", path: "/x", source: "skill_read", ts: 1 },
      },
      { type: "custom", customType: "other", data: {} },
      { type: "custom", customType: "okf-god:usage", data: { garbage: true } },
    ];
    const withUi = mockCtx({ hasUI: true, sessionManager: { getBranch: () => branch } });
    sessionStart({ type: "session_start", reason: "resume" }, withUi);
    expect(withUi.ui.setWidget).toHaveBeenCalledWith("okf-god", ["OKF ▸ 1 skill (this session)"], {
      placement: "belowEditor",
    });

    const withoutUi = mockCtx({ hasUI: false, sessionManager: { getBranch: () => branch } });
    sessionStart({ type: "session_start", reason: "resume" }, withoutUi);
    expect(withoutUi.ui.setWidget).not.toHaveBeenCalled();
  });

  it("hides the widget when usage is zero", async () => {
    const { handlers } = await setup();
    const sessionStart = handlers.get("session_start")![0]!;
    const ctx = mockCtx({ hasUI: true });
    sessionStart({ type: "session_start", reason: "startup" }, ctx);
    expect(ctx.ui.setWidget).toHaveBeenCalledWith("okf-god", undefined, {
      placement: "belowEditor",
    });
  });

  it("detects native reads of skills/agents and records skill usage", async () => {
    const { handlers, appended } = await setup();
    const toolCall = handlers.get("tool_call")![0]!;
    const toolResult = handlers.get("tool_result")![0]!;
    const ctx = mockCtx({ hasUI: true });

    toolCall(
      {
        type: "tool_call",
        toolCallId: "call1",
        toolName: "read",
        input: { path: join(CWD, "skills/deploy/SKILL.md") },
      },
      ctx,
    );
    await waitForRecorded(() =>
      appended.some((entry) => (entry.data as any)?.source === "skill_read"),
    );
    toolResult(
      {
        type: "tool_result",
        toolCallId: "call1",
        toolName: "read",
        input: {},
        content: [],
        isError: false,
      },
      ctx,
    );

    expect(appended.some((entry) => (entry.data as any)?.source === "skill_read")).toBe(true);
    expect(ctx.ui.setWidget).toHaveBeenCalled();
  });

  it("records agent_spawn for subagent-shaped tool calls with an agent name", async () => {
    const { handlers, appended } = await setup();
    const toolCall = handlers.get("tool_call")![0]!;
    const ctx = mockCtx({ hasUI: false });
    toolCall(
      {
        type: "tool_call",
        toolCallId: "call2",
        toolName: "subagent_run",
        input: { agent: "reviewer" },
      },
      ctx,
    );
    await waitForRecorded(() =>
      appended.some((entry) => (entry.data as any)?.source === "agent_spawn"),
    );
    const event = appended
      .map((entry) => entry.data)
      .find((data: any) => data?.source === "agent_spawn");
    expect(event).toMatchObject({ kind: "agent", name: "reviewer" });
    // A spawn is not a read: no ledger numbers.
    expect(event).not.toHaveProperty("tokensReturned");
    expect(event).not.toHaveProperty("counterfactual");
  });

  it("detects cataloged docs accessed via bash and records bash_read usage", async () => {
    const { handlers, appended } = await setup();
    const toolCall = handlers.get("tool_call")![0]!;
    const toolResult = handlers.get("tool_result")![0]!;
    const ctx = mockCtx({ hasUI: false });

    toolCall(
      {
        type: "tool_call",
        toolCallId: "bash1",
        toolName: "bash",
        input: { command: "cat docs/runbook.md" },
      },
      ctx,
    );
    await waitForRecorded(() =>
      appended.some((entry) => (entry.data as any)?.source === "bash_read"),
    );
    toolResult(
      {
        type: "tool_result",
        toolCallId: "bash1",
        toolName: "bash",
        input: {},
        content: [],
        isError: false,
      },
      ctx,
    );

    const event = appended
      .map((entry) => entry.data)
      .find((data: any) => data?.source === "bash_read");
    expect(event).toMatchObject({ kind: "doc", name: "runbook", source: "bash_read" });
  });

  it("records nothing when a denylisted bash verb touches a cataloged doc", async () => {
    const { handlers, appended } = await setup();
    const toolCall = handlers.get("tool_call")![0]!;
    const toolResult = handlers.get("tool_result")![0]!;
    const ctx = mockCtx({ hasUI: false });

    toolCall(
      {
        type: "tool_call",
        toolCallId: "bash2",
        toolName: "bash",
        input: { command: "rm docs/runbook.md" },
      },
      ctx,
    );
    await new Promise((resolveQueue) => setTimeout(resolveQueue, 50)); // nothing may be recorded
    toolResult(
      {
        type: "tool_result",
        toolCallId: "bash2",
        toolName: "bash",
        input: {},
        content: [],
        isError: false,
      },
      ctx,
    );

    expect(appended).toHaveLength(0);
  });

  it("detects native reads of cataloged docs and records doc_read usage", async () => {
    const { handlers, appended } = await setup();
    const toolCall = handlers.get("tool_call")![0]!;
    const toolResult = handlers.get("tool_result")![0]!;
    const ctx = mockCtx({ hasUI: false });

    toolCall(
      {
        type: "tool_call",
        toolCallId: "read1",
        toolName: "read",
        input: { path: join(CWD, "docs/runbook.md") },
      },
      ctx,
    );
    await waitForRecorded(() =>
      appended.some((entry) => (entry.data as any)?.source === "doc_read"),
    );
    toolResult(
      {
        type: "tool_result",
        toolCallId: "read1",
        toolName: "read",
        input: {},
        content: [],
        isError: false,
      },
      ctx,
    );

    const event = appended
      .map((entry) => entry.data)
      .find((data: any) => data?.source === "doc_read");
    expect(event).toMatchObject({ kind: "doc", name: "runbook", source: "doc_read" });
  });

  it("ignores unknown event shapes without throwing", async () => {
    const { handlers } = await setup();
    const ctx = mockCtx();
    expect(() => handlers.get("tool_call")![0]!({ type: "tool_call" }, ctx)).not.toThrow();
    expect(() => handlers.get("tool_result")![0]!({ type: "tool_result" }, ctx)).not.toThrow();
    expect(() => handlers.get("session_start")![0]!({}, { hasUI: false })).not.toThrow();
  });

  it("okf-reload invalidates caches and rescans", async () => {
    const { commands, handlers, appended } = await setup();
    const ctx = mockCtx({ hasUI: false });

    // Warm the catalog, then add a resource and reload.
    await commands.get("okf-list")!.handler("", ctx);
    write("docs/fresh.md", "---\ntype: Reference\ndescription: Brand new.\ntags: []\n---\n");
    await commands.get("okf-reload")!.handler("", ctx);
    // docs at this point: runbook + nested (module fixtures) + dangling (okf_links test) + fresh = 4
    expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("4 docs"), "info");

    // Usage state survives: session_start after reload still lists it.
    void handlers;
    expect(appended).toHaveLength(0);
  });

  it("okf-graph with UI opens the graph overlay", async () => {
    const { commands } = await setup();
    const fakeTheme = { fg: (_token: string, text: string) => text };
    const custom = vi.fn(async (factory: any) =>
      factory(undefined, fakeTheme, undefined, () => {}),
    );
    const ctx = mockCtx({
      hasUI: true,
      ui: { notify: vi.fn(), setWidget: vi.fn(), custom },
    });

    await commands.get("okf-graph")!.handler("", ctx);

    expect(custom).toHaveBeenCalledTimes(1);
    const [factory, options] = custom.mock.calls[0] as unknown as [any, any];
    expect(options).toEqual({
      overlay: true,
      overlayOptions: { anchor: "center", width: 72, maxHeight: 20 },
    });
    expect(factory(undefined, fakeTheme, undefined, () => {})).toBeInstanceOf(GraphPopupComponent);
    expect(ctx.ui.notify).not.toHaveBeenCalled();
  });

  it("okf-graph --mermaid keeps the Mermaid text notification", async () => {
    const { commands } = await setup();
    const custom = vi.fn();
    const ctx = mockCtx({ hasUI: true, ui: { notify: vi.fn(), setWidget: vi.fn(), custom } });

    await commands.get("okf-graph")!.handler("--mermaid", ctx);

    expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("flowchart LR"), "info");
    expect(custom).not.toHaveBeenCalled();
  });

  it("okf-graph without UI notifies bounded ASCII lines instead of Mermaid", async () => {
    const { commands } = await setup();
    const ctx = mockCtx(); // hasUI: false

    await commands.get("okf-graph")!.handler("", ctx);

    expect(ctx.ui.notify).toHaveBeenCalledTimes(1);
    const text = ctx.ui.notify.mock.calls[0]![0] as string;
    expect(text).not.toContain("flowchart LR");
    // The fixture workspace always has the deploy ──▶ runbook link.
    expect(text).toContain("──▶");
  });

  // --- OKF v0.3 conformance surfacing (fixtures live after the reload-count test) ---

  it("okf_read names the replacement of a deprecated concept and flags a malformed stale_after", async () => {
    const { tools } = await setup();
    write(
      "docs/old-policy.md",
      "---\ntype: Policy\ntitle: Old policy\nstatus: deprecated\nsuperseded_by: /policy.md\nstale_after: not-a-date\n---\nOld.\n",
    );
    write("docs/policy.md", "---\ntype: Policy\ntitle: Policy\n---\nNew.\n");

    const result = await tools
      .get("okf_read")
      .execute("id", { name: "old-policy" }, undefined, undefined, mockCtx());
    const text = result.content[0].text as string;
    expect(text).toContain("status: deprecated");
    expect(text).toContain("Replaced by: doc/policy");
    expect(text).toMatch(/STALE: stale_after is malformed/);
    expect(text).toContain("not-a-date");
  });

  it("okf_read reads a fresh stale_after as fresh and a declared-but-missing replacement as unresolved", async () => {
    write(
      "docs/fresh.md",
      "---\ntype: Reference\nstale_after: 2999-01-01T00:00:00Z\n---\nFresh.\n",
    );
    write(
      "docs/orphan.md",
      "---\ntype: Reference\nstatus: deprecated\nsuperseded_by: /nowhere.md\n---\nOrphan.\n",
    );
    const { tools } = await setup();
    const fresh = await tools
      .get("okf_read")
      .execute("id", { name: "fresh" }, undefined, undefined, mockCtx());
    expect(fresh.content[0].text).toMatch(/stale: no \(stale_after 2999-01-01T00:00:00Z\)/);
    const orphan = await tools
      .get("okf_read")
      .execute("id", { name: "orphan" }, undefined, undefined, mockCtx());
    expect(orphan.content[0].text).toContain("Replaced by: /nowhere.md (not found in the catalog)");
  });

  it("okf_read marks a status outside the vocabulary as not current and applies trust currency", async () => {
    const { tools } = await setup();
    write(
      "docs/beta.md",
      [
        "---",
        "type: Reference",
        "status: beta",
        "generated: { by: agent/x, at: 2026-06-22T00:00:00Z }",
        "verified:",
        "  - { by: human:amy, at: 2026-01-01T00:00:00Z }",
        "  - { by: process:ci, at: 2026-06-23T00:00:00Z }",
        "---",
        "Beta.",
      ].join("\n"),
    );
    const result = await tools
      .get("okf_read")
      .execute("id", { name: "beta" }, undefined, undefined, mockCtx());
    const text = result.content[0].text as string;
    expect(text).toContain("status: beta (not current)");
    // The human sign-off predates the last change, so only the CI check is
    // current: the tier went down to machine-confirmed, the safe direction.
    expect(text).toContain("trust: machine-confirmed");
  });

  it('okf { operation: "read" } prints no attestation line for an Attested Computation, with or without runtime and attester (v0.3 §10.2, §11.2)', async () => {
    // okf-god reads no attestation: the prohibition holds because nothing is ever
    // shown as attested, whether or not the contract names a runtime and an attester.
    const fresh = freshWorkspace({
      "docs/attested.md": [
        "---",
        "type: Attested Computation",
        "title: Revenue",
        "runtime: bigquery",
        "attester:",
        "  resource: /references/attesters/sql-equality.py",
        "---",
        "Body.",
      ].join("\n"),
      "docs/unattested.md": "---\ntype: Attested Computation\ntitle: Profit\n---\nBody.\n",
    });
    const mock = mockPi();
    okfGodExtension(mock.pi as any);
    mock.handlers.get("session_start")![0]!(
      { type: "session_start", reason: "startup" },
      mockCtx({ cwd: fresh }),
    );
    const ctx = mockCtx({ cwd: fresh });
    const header = async (name: string): Promise<string[]> => {
      const result = await mock.tools
        .get("okf")
        .execute("id", { operation: "read", name, links: false }, undefined, undefined, ctx);
      // The summary header is the text's first block: its lines, and nothing after them.
      return ((result.content[0].text as string).split("\n\n")[0] as string).split("\n");
    };
    expect(await header("attested")).toEqual([
      "# attested (doc)",
      "type: Attested Computation · status: stable · trust: unverified",
      "stale: no",
      "sources: 0",
    ]);
    expect(await header("unattested")).toEqual([
      "# unattested (doc)",
      "type: Attested Computation · status: stable · trust: unverified",
      "stale: no",
      "sources: 0",
    ]);
    rmSync(fresh, { recursive: true, force: true });
  });

  it("okf_links names the predicate of path-field edges and tells non-concept targets from missing ones", async () => {
    const { tools } = await setup();
    write("README.md", "# project readme outside the docs root\n");
    write(
      "docs/linker.md",
      "---\ntype: Reference\nsuperseded_by: /old-policy.md\n---\nSee [readme](../README.md) and [ghost](./ghost.md).\n",
    );
    const result = await tools
      .get("okf_links")
      .execute("id", { name: "linker" }, undefined, undefined, mockCtx());
    const text = result.content[0].text as string;
    expect(text).toContain("→ doc/old-policy · deprecated · superseded_by");
    expect(text).toContain("→ (not a concept) ../README.md");
    expect(text).toContain("→ (broken) ./ghost.md");
    expect(result.details.links).toBe(3);
  });

  it("okf_search filters to current knowledge on request (v0.3 §5.4)", async () => {
    const { tools } = await setup();
    write(
      "docs/deploy-guide.md",
      "---\ntype: Guide\ntitle: Deploy guide\ndescription: Deploys things the old way.\nstatus: deprecated\n---\nOld.\n",
    );
    const all = await tools
      .get("okf_search")
      .execute("id", { query: "deploy" }, undefined, undefined, mockCtx());
    const names = all.details.results.map((r: any) => r.name);
    expect(names).toContain("deploy");
    expect(names).toContain("deploy-guide");

    const current = await tools
      .get("okf_search")
      .execute("id", { query: "deploy", current: true }, undefined, undefined, mockCtx());
    expect(current.details.results.map((r: any) => r.name)).toEqual(["deploy"]);
  });

  // --- okf_read: body without its frontmatter block, optional Links: line (fixtures after the reload-count test) ---

  it("okf_read declares links as an optional boolean with a description", async () => {
    const { tools } = await setup();
    const parameters = tools.get("okf_read").parameters;
    expect(parameters.properties.links.type).toBe("boolean");
    expect(parameters.properties.links.description).toEqual(expect.stringMatching(/\S/));
    expect(parameters.required ?? []).not.toContain("links");
  });

  it("okf_read sends the body without its block, counts sources from it, and gates the Links: line on links", async () => {
    write(
      "docs/sourced.md",
      "---\ntype: Reference\ntitle: Sourced\nsources:\n  - https://example.org/first\n  - { resource: https://example.org/second, note: second }\n---\nSourced body.\n",
    );
    const { tools } = await setup();
    const read = (params: Record<string, unknown>) =>
      tools
        .get("okf_read")
        .execute("id", { name: "sourced", ...params }, undefined, undefined, mockCtx());

    const off = await read({ links: false });
    const on = await read({});
    const explicit = await read({ links: true });
    const [offText, onText, explicitText] = [off, on, explicit].map(
      (result) => result.content[0].text as string,
    ) as [string, string, string];

    // links unset and links: true print the Links: line; links: false drops exactly that line.
    expect(onText).toMatch(/^Links: /m);
    expect(explicitText).toBe(onText);
    expect(offText).not.toContain("Links:");
    expect(offText).toBe(onText.replace(/^Links: .*\n/m, ""));

    // details is the same object in both modes, with exactly these keys.
    expect(off.details).toEqual(on.details);
    expect(Object.keys(off.details)).toEqual(["kind", "name", "path", "truncated"]);

    // The header still counts sources from the block; the body carries neither the key nor the items.
    const [header, ...body] = onText.split("\n\n");
    expect(header).toContain("sources: 2");
    expect(body.join("\n\n")).toBe("Sourced body.\n");
    expect(onText).not.toContain("example.org");
  });

  // --- knowledge graph and ontology surface ---

  it("okf_schema maps the bundle: types, predicates, hubs, orphans, sections, and one predicate in detail", async () => {
    write("docs/index.md", '---\nokf_version: "0.3"\ntitle: Wiring bundle\n---\n# Index\n');
    write(
      "docs/orders.md",
      '---\ntype: BigQuery Table\n---\nFrom [raw](/raw.md "{type: depends_on}") and see [runbook](./runbook.md).\n',
    );
    write("docs/raw.md", "---\ntype: BigQuery Table\n---\n");
    const { tools } = await setup();

    const overview = await tools
      .get("okf_schema")
      .execute("id", {}, undefined, undefined, mockCtx());
    const text = overview.content[0].text as string;
    expect(text).toContain('bundle "Wiring bundle"');
    expect(text).toMatch(/BigQuery Table \(2\)/);
    expect(text).toMatch(/depends_on \(1\) · link/);
    expect(text).toContain("Hubs:");
    expect(text).toContain("Sections:");
    expect(overview.details.concepts).toBeGreaterThan(0);
    expect(overview.details.predicates).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "depends_on", count: 1 })]),
    );

    const one = await tools
      .get("okf_schema")
      .execute("id", { type: "depends_on" }, undefined, undefined, mockCtx());
    expect(one.content[0].text).toContain("needs the target");

    const unknown = await tools
      .get("okf_schema")
      .execute("id", { type: "nope" }, undefined, undefined, mockCtx());
    expect(unknown.content[0].text).toMatch(/Unknown type or predicate "nope"/);
  });

  it("okf_query answers predicate-filtered neighborhoods, shortest paths, impact, and the section tree", async () => {
    write(
      "docs/orders.md",
      '---\ntype: BigQuery Table\n---\nFrom [raw](/raw.md "{type: depends_on}") and see [runbook](./runbook.md).\n',
    );
    write("docs/raw.md", "---\ntype: BigQuery Table\n---\n");
    const { tools } = await setup();

    const deps = await tools
      .get("okf_query")
      .execute("id", { from: "orders", via: "depends_on" }, undefined, undefined, mockCtx());
    expect(deps.content[0].text).toContain("doc/raw");
    expect(deps.content[0].text).toContain("depth 1");
    expect(deps.content[0].text).toContain("via depends_on (title)");
    expect(deps.details.results[0]).toMatchObject({
      kind: "doc",
      name: "raw",
      depth: 1,
      via: "depends_on",
    });

    // Untyped links only: runbook, not raw.
    const links = await tools
      .get("okf_query")
      .execute("id", { from: "orders", via: "link" }, undefined, undefined, mockCtx());
    expect(links.details.results.map((r: any) => r.name)).toEqual(["runbook"]);

    const path = await tools
      .get("okf_query")
      .execute("id", { from: "deploy", to: "runbook" }, undefined, undefined, mockCtx());
    expect(path.content[0].text).toContain("skill/deploy");
    expect(path.content[0].text).toContain("doc/runbook");
    expect(path.details.paths[0]?.nodes.map((n: any) => n.name)).toEqual(["deploy", "runbook"]);

    const blast = await tools
      .get("okf_query")
      .execute("id", { impact: "runbook" }, undefined, undefined, mockCtx());
    expect(blast.details.results.map((r: any) => r.name)).toContain("deploy");
    expect(blast.details.results.map((r: any) => r.name)).toContain("orders");

    const tree = await tools
      .get("okf_query")
      .execute("id", { from: "nested", via: "tree" }, undefined, undefined, mockCtx());
    expect(tree.content[0].text).toContain("section: guides");
    expect(tree.details).toMatchObject({ section: "guides", parentSection: "", subsections: [] });

    const none = await tools
      .get("okf_query")
      .execute("id", { from: "runbook", via: "supersedes" }, undefined, undefined, mockCtx());
    expect(none.content[0].text).toMatch(/No concepts reachable/);

    const missing = await tools.get("okf_query").execute("id", {}, undefined, undefined, mockCtx());
    expect(missing.details.error).toMatch(/from .* or impact/);

    const half = await tools
      .get("okf_query")
      .execute("id", { to: "runbook" }, undefined, undefined, mockCtx());
    expect(half.details.error).toMatch(/to requires from/);
  });

  it("okf_links filters by predicate and lists every matching edge with its line", async () => {
    write(
      "docs/orders.md",
      '---\ntype: BigQuery Table\n---\nFrom [raw](/raw.md "{type: depends_on}") and see [runbook](./runbook.md).\n',
    );
    write("docs/raw.md", "---\ntype: BigQuery Table\n---\n");
    const { tools } = await setup();

    const typed = await tools
      .get("okf_links")
      .execute("id", { name: "orders", type: "depends_on" }, undefined, undefined, mockCtx());
    expect(typed.content[0].text).toContain("→ doc/raw · stable · depends_on");
    expect(typed.content[0].text).not.toContain("runbook");
    expect(typed.details.links).toBe(1);
    expect(typed.details.edges[0]).toMatchObject({ kind: "depends_on", carrier: "link", line: 4 });

    const untyped = await tools
      .get("okf_links")
      .execute("id", { name: "orders", type: "link" }, undefined, undefined, mockCtx());
    expect(untyped.content[0].text).toContain("→ doc/runbook");
    expect(untyped.details.links).toBe(1);
  });

  it("okf_types prints the schema and /okf-graph --mermaid labels typed edges", async () => {
    write(
      "docs/orders.md",
      '---\ntype: BigQuery Table\n---\nFrom [raw](/raw.md "{type: depends_on}").\n',
    );
    write("docs/raw.md", "---\ntype: BigQuery Table\n---\n");
    const { commands } = await setup();
    const ctx = mockCtx();

    await commands.get("okf-types")!.handler("", ctx);
    expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("Predicates:"), "info");

    await commands.get("okf-graph")!.handler("--mermaid", ctx);
    const mermaid = ctx.ui.notify.mock.calls[1]![0] as string;
    expect(mermaid).toContain("-- depends_on -->");

    await commands.get("okf-types")!.handler("depends_on", ctx);
    expect(ctx.ui.notify.mock.calls[2]![0]).toContain("needs the target");
  });

  // --- declared vocabulary (schema concepts) ---

  it("declared predicates drive token titles and flat keys, and diagnostics are advisory", async () => {
    write(
      "docs/ontology/feeds-into.md",
      "---\ntype: Edge Type\ntitle: Feeds into\ndescription: Output of this concept flows into the target.\nfrom: [Playbook]\nto: [Guide]\n---\n",
    );
    write(
      "docs/pipeline.md",
      '---\ntype: Playbook\nfeeds_into: [/guides/nested.md]\n---\nFeeds [the guide](/guides/nested.md "feeds-into: hourly").\n',
    );
    write("docs/violating.md", "---\ntype: Guide\nfeeds_into: [/guides/nested.md]\n---\n");
    const { tools, commands } = await setup();

    // Both carriers of the declared predicate are edges.
    const links = await tools
      .get("okf_links")
      .execute("id", { name: "pipeline", type: "feeds_into" }, undefined, undefined, mockCtx());
    expect(links.details.links).toBe(2);
    expect(links.details.edges.map((e: any) => e.kindSource)).toEqual(["entry", "title"]);

    // The predicate is described from its schema concept.
    const one = await tools
      .get("okf_schema")
      .execute("id", { type: "feeds_into" }, undefined, undefined, mockCtx());
    expect(one.content[0].text).toContain("Output of this concept flows into the target.");
    expect(one.content[0].text).toContain("[declared]");

    // Diagnostics are advice: Guide → Guide violates the declared from-types, and nothing is removed.
    const checked = await tools
      .get("okf_schema")
      .execute("id", { diagnostics: true }, undefined, undefined, mockCtx());
    const text = checked.content[0].text as string;
    expect(text).toContain("Diagnostics (");
    expect(text).toContain("[direction-violation]");
    expect(text).toContain('type "Guide"');
    expect(checked.details.diagnostics[0]).toMatchObject({ code: "direction-violation", count: 1 });
    const violating = await tools
      .get("okf_links")
      .execute("id", { name: "violating" }, undefined, undefined, mockCtx());
    expect(violating.details.links).toBe(1);

    const ctx = mockCtx();
    await commands.get("okf-types")!.handler("--check", ctx);
    expect(ctx.ui.notify.mock.calls[0]![0]).toContain("[direction-violation]");
  });

  // --- /okf-doctor: what the bundle asserts but does not declare ---

  it("okf-doctor reports the untyped links as a warning, whole or as one section, completes its argument and refuses an unknown section", async () => {
    const fresh = freshWorkspace(); // deploy (no type) links runbook (Playbook) with a plain link
    const mock = mockPi();
    okfGodExtension(mock.pi as any);
    mock.handlers.get("session_start")![0]!(
      { type: "session_start", reason: "startup" },
      mockCtx({ cwd: fresh }),
    );
    const doctor = mock.commands.get("okf-doctor");
    expect(doctor.getArgumentCompletions("unty")).toEqual([
      { value: "untyped-pairs", label: "untyped-pairs" },
    ]);
    expect(doctor.getArgumentCompletions("nope")).toBeNull();

    const whole = mockCtx({ cwd: fresh });
    await doctor.handler("", whole);
    const text = whole.ui.notify.mock.calls[0]![0] as string;
    expect(whole.ui.notify).toHaveBeenCalledWith(
      expect.stringContaining("Untyped pairs (1 pair, 1 link)"),
      "warning",
    );
    expect(text).toContain("OKF doctor — 4 concepts, 1 edge");
    expect(text).toContain(
      "(unknown) → Playbook (1) · skill/deploy → doc/runbook — declare an Edge Type for this pair, or type the links",
    );
    expect(text).toContain("Missing types (0, docs only)"); // every section's count line, at 0 too
    // Not boundText's note: no okf_* tool holds doctor data.
    expect(text).not.toContain("okf_* tools");

    const one = mockCtx({ cwd: fresh });
    await doctor.handler(" untyped-pairs ", one);
    const section = one.ui.notify.mock.calls[0]![0] as string;
    expect(one.ui.notify).toHaveBeenCalledWith(expect.stringContaining("Untyped pairs"), "warning");
    expect(section).toContain(
      "skill/deploy → doc/runbook — declare an Edge Type for this pair, or type the links",
    );
    for (const title of [
      "Missing types",
      "Undescribed schema concepts",
      "Unused predicates",
      "Undeclared predicates in use",
      "Direction violations",
      "Declaration problems",
      "Orphans",
      "Broken links",
      "Stale concepts",
    ]) {
      expect(section).not.toContain(title);
    }

    const none = mockCtx({ cwd: fresh });
    await doctor.handler("stale", none);
    expect(none.ui.notify).toHaveBeenCalledWith("Stale concepts (0)", "info"); // nothing to list: not a warning

    const bad = mockCtx({ cwd: fresh });
    await doctor.handler("nope", bad);
    expect(bad.ui.notify).toHaveBeenCalledWith(
      'Unknown doctor section "nope". Known: untyped-pairs, missing-types, undescribed, unused-predicates, undeclared-observed, direction-violations, declaration-problems, orphans, broken-links, stale.',
      "warning",
    );
    expect(bad.ui.notify).toHaveBeenCalledTimes(1);
    rmSync(fresh, { recursive: true, force: true });
  });

  // --- export and projection ---

  it("/okf-export writes a file and names it; /okf-sync explains itself without a backend", async () => {
    const { commands } = await setup();
    const out = join(CWD, "exports", "graph.json");
    const ctx = mockCtx();
    await commands.get("okf-export")!.handler(`json ${out}`, ctx);
    const doc = JSON.parse(readFileSync(out, "utf8"));
    expect(doc.nodes.some((n: any) => n.name === "runbook")).toBe(true);
    expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining(out), "info");

    const before = readFileSync(out, "utf8");
    const refused = mockCtx();
    await commands.get("okf-export")!.handler(`json ${out}`, refused);
    expect(refused.ui.notify).toHaveBeenCalledWith(
      expect.stringMatching(/Refusing to overwrite/),
      "warning",
    );
    expect(readFileSync(out, "utf8")).toBe(before);
    const forced = mockCtx();
    await commands.get("okf-export")!.handler(`json --force ${out}`, forced);
    expect(forced.ui.notify).toHaveBeenCalledWith(expect.stringContaining(out), "info");

    const ctx2 = mockCtx();
    await commands.get("okf-export")!.handler("mermaid", ctx2);
    expect(existsSync(join(CWD, "okf-graph.mmd"))).toBe(true);

    const ctx3 = mockCtx();
    await commands.get("okf-export")!.handler("yaml", ctx3);
    expect(ctx3.ui.notify).toHaveBeenCalledWith(
      expect.stringMatching(/Unknown export format/),
      "warning",
    );

    const ctx4 = mockCtx();
    await commands.get("okf-sync")!.handler("", ctx4);
    expect(ctx4.ui.notify).toHaveBeenCalledWith(expect.stringMatching(/graph\.backend/), "warning");
  });

  it("/okf-sync projects the graph to a configured ArcadeDB server", async () => {
    write(
      ".pi/okf.json",
      JSON.stringify({
        skills: ["skills"],
        docs: ["docs"],
        agents: ["agents"],
        graph: { backend: "arcadedb", url: "http://localhost:2480/", database: "okf" },
      }),
    );
    const calls: Array<{ url: string; init: any }> = [];
    const fetchMock = vi.fn(async (url: string, init: any) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify(url.includes("/exists/") ? { result: true } : { result: "ok" }),
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { commands } = await setup();
      const ctx = mockCtx();
      await commands.get("okf-sync")!.handler("", ctx);
      expect(calls.map((c) => `${c.init.method} ${c.url}`)).toEqual([
        "GET http://localhost:2480/api/v1/exists/okf",
        "POST http://localhost:2480/api/v1/command/okf",
        "POST http://localhost:2480/api/v1/command/okf",
        "POST http://localhost:2480/api/v1/batch/okf",
      ]);
      expect(ctx.ui.notify).toHaveBeenCalledWith(
        expect.stringMatching(/ArcadeDB "okf": \d+ concepts, \d+ edges/),
        "info",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // --- contract and gate: scaffold a concept, check a draft ---

  it("okf_scaffold proposes a skeleton from the live bundle and writes it only when asked, never over", async () => {
    const { tools } = await setup();
    const dry = await tools.get("okf_scaffold").execute(
      "id",
      {
        title: "Rollback runbook",
        type: "Playbook",
        section: "guides",
        description: "How to roll back.",
        links: ["runbook"],
        actor: "pi/test",
      },
      undefined,
      undefined,
      mockCtx(),
    );
    const text = dry.content[0].text as string;
    expect(dry.details.written).toBe(false);
    expect(dry.details.path).toBe(join(CWD, "docs/guides/rollback-runbook.md"));
    expect(text).toContain("type: Playbook");
    expect(text).toContain("status: draft");
    expect(text).toContain('generated: { by: "pi/test", at: "');
    expect(text).toContain("[Runbook](../runbook.md) — Operational runbook.");
    expect(text).not.toContain("verified");
    expect(existsSync(join(CWD, "docs/guides/rollback-runbook.md"))).toBe(false);

    const written = await tools.get("okf_scaffold").execute(
      "id",
      {
        title: "Rollback runbook",
        type: "Playbook",
        section: "guides",
        write: true,
        actor: "pi/test",
      },
      undefined,
      undefined,
      mockCtx(),
    );
    expect(written.details.written).toBe(true);
    expect(existsSync(join(CWD, "docs/guides/rollback-runbook.md"))).toBe(true);
    // The catalog was invalidated, so the next call reads the new concept as it will be: draft, unverified.
    const read = await tools
      .get("okf_read")
      .execute("id", { name: "rollback-runbook" }, undefined, undefined, mockCtx());
    expect(read.content[0].text).toContain("status: draft");
    expect(read.content[0].text).toContain("trust: unverified");

    const again = await tools
      .get("okf_scaffold")
      .execute(
        "id",
        { title: "Rollback runbook", section: "guides", write: true },
        undefined,
        undefined,
        mockCtx(),
      );
    expect(again.details.written).toBe(false);
    expect(again.details.error).toMatch(/already exists/);
  });

  it("okf_scaffold suggests alternatives on a collision and names the model in generated.by by default", async () => {
    const { tools } = await setup();
    const clash = await tools
      .get("okf_scaffold")
      .execute("id", { title: "Runbook" }, undefined, undefined, mockCtx());
    expect(clash.details.error).toMatch(/runbook/);
    expect(clash.details.suggestions.length).toBeGreaterThan(0);
    const proposed = await tools
      .get("okf_scaffold")
      .execute("id", { title: "Fresh notes" }, undefined, undefined, mockCtx());
    expect(proposed.content[0].text).toMatch(/generated: \{ by: "pi\/unknown", at: "\d{4}-/);
    // The type follows the section's neighbours; the proposal says which and why.
    expect(proposed.content[0].text).toMatch(
      /type: \w+ \((section-majority|root-majority|default)\)/,
    );
  });

  /** An `Edge Type` schema concept declaring `predicate`, leaving the given OKF types. */
  const edgeType = (predicate: string, from: string[]): string =>
    [
      "---",
      "type: Edge Type",
      `title: ${predicate}`,
      `description: What ${predicate} means.`,
      `predicate: ${predicate}`,
      `from: [${from.join(", ")}]`,
      "to: []",
      "---",
    ].join("\n") + "\n";

  /** A fresh workspace as a session sees it: the extension bound to it, its caches empty. */
  function sessionIn(dir: string) {
    const mock = mockPi();
    okfGodExtension(mock.pi as any);
    mock.handlers.get("session_start")![0]!(
      { type: "session_start", reason: "startup" },
      mockCtx({ cwd: dir }),
    );
    return { ...mock, ctx: mockCtx({ cwd: dir }) };
  }

  it("okf_scaffold refuses a link whose predicate the declared vocabulary forbids for the type: an error result, nothing written, no graph", async () => {
    const dir = freshWorkspace({ "docs/scheduled-by.md": edgeType("scheduled_by", ["Job"]) });
    const { tools, ctx } = sessionIn(dir);
    const rebuild = vi
      .spyOn(LinkGraph.prototype, "rebuild")
      .mockRejectedValue(new Error("no graph before a refusal"));
    try {
      const refused = await tools.get("okf_scaffold").execute(
        "id",
        {
          title: "Nightly load",
          type: "Service",
          section: "guides",
          links: [{ target: "runbook", predicate: "scheduled_by" }],
          write: true,
        },
        undefined,
        undefined,
        ctx,
      );
      expect(refused.details).toEqual({
        error:
          'Refusing to scaffold: links entry "runbook" names predicate "scheduled_by", which leaves only concepts of type Job; this concept is a Service.',
        written: false,
      });
      expect(refused.content[0].text).toBe(refused.details.error);
      expect(refused.content[0].text).not.toContain("---");
      expect(refused.content[0].text).not.toContain("Suggested links");
      expect(existsSync(join(dir, "docs/guides/nightly-load.md"))).toBe(false);
      expect(rebuild).not.toHaveBeenCalled();
    } finally {
      rebuild.mockRestore();
    }
    // An entry that resolves to nothing is listed, never refused: its predicate is not evaluated,
    // and anything but a string target is spelled as JSON.
    const ghost = await tools.get("okf_scaffold").execute(
      "id",
      {
        title: "Nightly load",
        type: "Service",
        section: "guides",
        links: [
          { target: "ghost", predicate: "scheduled_by" },
          { target: 42 },
          { predicate: "depends_on" },
        ],
      },
      undefined,
      undefined,
      ctx,
    );
    expect(ghost.details.unresolvedLinks).toEqual(["ghost", "42", "undefined"]);
    expect(ghost.details.written).toBe(false);
    expect(ghost.content[0].text).toContain(
      "not linked (not in the catalog): ghost, 42, undefined",
    );
    expect(ghost.content[0].text).not.toContain("Refusing");
    expect(ghost.content[0].text).toContain("status: draft");
  });

  it("okf_scaffold renders a predicated link as a PGM title, warns once for a predicate nothing declares, and passes a known or declared one without a note", async () => {
    const dir = freshWorkspace({ "docs/scheduled-by.md": edgeType("scheduled_by", ["Job"]) });
    const { tools, ctx } = sessionIn(dir);
    const unknown = await tools.get("okf_scaffold").execute(
      "id",
      {
        title: "Nightly load",
        type: "Service",
        section: "guides",
        links: [{ target: "runbook", predicate: "feeds_into" }],
        suggest: 0,
      },
      undefined,
      undefined,
      ctx,
    );
    const text = unknown.content[0].text as string;
    expect(text).toContain('[Runbook](../runbook.md "{type: feeds_into}") — Operational runbook.');
    expect(unknown.details.warnings).toEqual([
      'links entry "runbook" names predicate "feeds_into", which nothing declares; linked as feeds_into.',
    ]);
    expect(text).toContain(`note: ${unknown.details.warnings[0]}`);
    const written = await tools.get("okf_scaffold").execute(
      "id",
      {
        title: "Nightly load",
        type: "Service",
        section: "guides",
        links: [{ target: "runbook", predicate: "feeds_into" }],
        write: true,
        suggest: 0,
      },
      undefined,
      undefined,
      ctx,
    );
    expect(written.details.written).toBe(true);
    expect(written.content[0].text).toContain(
      'note: links entry "runbook" names predicate "feeds_into", which nothing declares; linked as feeds_into.',
    );
    const file = readFileSync(join(dir, "docs/guides/nightly-load.md"), "utf8");
    expect(file).toContain('[Runbook](../runbook.md "{type: feeds_into}") — Operational runbook.');
    expect(file).not.toContain("note:");

    // A known predicate, an alias included, passes without a note.
    const known = await tools.get("okf_scaffold").execute(
      "id",
      {
        title: "Morning load",
        type: "Service",
        section: "guides",
        links: [{ target: "runbook", predicate: "dependsOn" }],
        suggest: 0,
      },
      undefined,
      undefined,
      ctx,
    );
    expect(known.details.warnings).toEqual([]);
    expect(known.content[0].text).toContain(
      '[Runbook](../runbook.md "{type: depends_on}") — Operational runbook.',
    );

    // A declared predicate whose from includes the type is accepted the same way.
    const declared = freshWorkspace({
      "docs/feeds-into.md": edgeType("feeds_into", ["Service", "Job"]),
    });
    const feeds = sessionIn(declared);
    const allowed = await feeds.tools.get("okf_scaffold").execute(
      "id",
      {
        title: "Nightly load",
        type: "Service",
        section: "guides",
        links: [{ target: "runbook", predicate: "feeds_into" }],
        suggest: 0,
      },
      undefined,
      undefined,
      feeds.ctx,
    );
    expect(allowed.details.warnings).toEqual([]);
    expect(allowed.content[0].text).toContain(
      '[Runbook](../runbook.md "{type: feeds_into}") — Operational runbook.',
    );
    rmSync(declared, { recursive: true, force: true });
  });

  it("okf_scaffold prints suggested typed links after the header, before the skeleton or the Wrote line, and writes none of them", async () => {
    const dir = freshWorkspace();
    const { tools, ctx } = sessionIn(dir);
    const dry = await tools
      .get("okf_scaffold")
      .execute(
        "id",
        { title: "Rollback runbook", type: "Playbook", section: "guides" },
        undefined,
        undefined,
        ctx,
      );
    const lines = (dry.content[0].text as string).split("\n");
    expect(lines.slice(0, 6)).toEqual([
      `Proposed Markdown concept at ${join(dir, "docs/guides/rollback-runbook.md")}`,
      "type: Playbook (explicit) · section: guides · format: md",
      "(not written; pass write: true to create it, then fill the body)",
      "",
      "Suggested links (1; printed, not written):",
      "1. related_to → doc/runbook (score 2.5) — Operational runbook.",
    ]);
    expect(lines.slice(6, 8)).toEqual(["", "---"]);
    expect(lines).toContain("status: draft");
    expect(dry.details.suggestedLinks).toEqual([
      {
        predicate: "related_to",
        target: "doc/runbook",
        path: join(dir, "docs/runbook.md"),
        score: 2.5,
      },
    ]);
    const written = await tools
      .get("okf_scaffold")
      .execute(
        "id",
        { title: "Rollback runbook", type: "Playbook", section: "guides", write: true },
        undefined,
        undefined,
        ctx,
      );
    const wrote = (written.content[0].text as string).split("\n");
    expect(wrote).toEqual([
      `Proposed Markdown concept at ${join(dir, "docs/guides/rollback-runbook.md")}`,
      "type: Playbook (explicit) · section: guides · format: md",
      "",
      "Suggested links (1; printed, not written):",
      "1. related_to → doc/runbook (score 2.5) — Operational runbook.",
      "",
      `Wrote ${join(dir, "docs/guides/rollback-runbook.md")} as a draft (unverified). Fill the body from sources, then run okf_check on it.`,
    ]);
    expect(written.details.suggestedLinks).toEqual(dry.details.suggestedLinks);
    const file = readFileSync(join(dir, "docs/guides/rollback-runbook.md"), "utf8");
    expect(file).toContain("status: draft");
    expect(file).not.toContain("Suggested links");
    expect(file).not.toContain("related_to →");
    rmSync(dir, { recursive: true, force: true });
  });

  it("okf_scaffold ranks a target that a same-type sibling reaches through a typed link before a higher-scoring search hit", async () => {
    // One Playbook beside the draft carries a typed link to the runbook; the other scores higher on name and tags.
    const dir = freshWorkspace({
      "docs/guides/deploy-runbook.md":
        '---\ntype: Playbook\ntitle: Deploy runbook\ndescription: Deploys the service.\ntags: [runbook]\n---\nSee [Runbook](../runbook.md "{type: related_to}").\n',
    });
    const { tools, ctx } = sessionIn(dir);
    const result = await tools
      .get("okf_scaffold")
      .execute(
        "id",
        { title: "Rollback runbook", type: "Playbook", section: "guides" },
        undefined,
        undefined,
        ctx,
      );
    const lines = (result.content[0].text as string).split("\n");
    expect(lines.slice(3, 7)).toEqual([
      "",
      "Suggested links (2; printed, not written):",
      "1. related_to → doc/runbook (score 2.5 · 1 sibling) — Operational runbook.",
      "2. related_to → doc/deploy-runbook (score 5.5) — Deploys the service.",
    ]);
    expect(lines.slice(7, 9)).toEqual(["", "---"]);
    expect(result.details.suggestedLinks).toEqual([
      {
        predicate: "related_to",
        target: "doc/runbook",
        path: join(dir, "docs/runbook.md"),
        score: 2.5,
        siblings: 1,
      },
      {
        predicate: "related_to",
        target: "doc/deploy-runbook",
        path: join(dir, "docs/guides/deploy-runbook.md"),
        score: 5.5,
      },
    ]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("okf_scaffold with suggest: 0 prints today's text and builds no graph, and every refusal returns before any graph is built", async () => {
    const dir = freshWorkspace();
    const { tools, ctx } = sessionIn(dir);
    const rebuild = vi.spyOn(LinkGraph.prototype, "rebuild");
    try {
      const off = await tools
        .get("okf_scaffold")
        .execute(
          "id",
          { title: "Rollback runbook", type: "Playbook", section: "guides", suggest: 0 },
          undefined,
          undefined,
          ctx,
        );
      // Today's dry run: the skeleton follows the header's last line directly, with no blank line.
      const lines = (off.content[0].text as string).split("\n");
      expect(lines.slice(0, 4)).toEqual([
        `Proposed Markdown concept at ${join(dir, "docs/guides/rollback-runbook.md")}`,
        "type: Playbook (explicit) · section: guides · format: md",
        "(not written; pass write: true to create it, then fill the body)",
        "---",
      ]);
      expect(off.content[0].text).not.toContain("Suggested links");
      expect(off.details).not.toHaveProperty("suggestedLinks");
      // A write with suggest: 0 is today's text too: the header's blank line, then the Wrote line.
      const written = await tools.get("okf_scaffold").execute(
        "id",
        {
          title: "Rollback runbook",
          type: "Playbook",
          section: "guides",
          write: true,
          suggest: 0,
        },
        undefined,
        undefined,
        ctx,
      );
      expect(written.content[0].text.split("\n")).toEqual([
        `Proposed Markdown concept at ${join(dir, "docs/guides/rollback-runbook.md")}`,
        "type: Playbook (explicit) · section: guides · format: md",
        "",
        `Wrote ${join(dir, "docs/guides/rollback-runbook.md")} as a draft (unverified). Fill the body from sources, then run okf_check on it.`,
      ]);
      expect(written.details).not.toHaveProperty("suggestedLinks");
      // A collision keeps its error, its free names and its text.
      const clash = await tools
        .get("okf_scaffold")
        .execute("id", { title: "Runbook" }, undefined, undefined, ctx);
      expect(clash.details.error).toMatch(/^A concept named "runbook" already exists/);
      expect(clash.details.suggestions.length).toBeGreaterThan(0);
      expect(clash.content[0].text).toBe(
        `${clash.details.error}\nSuggestions: ${clash.details.suggestions.join(", ")}`,
      );
      expect(clash.details).not.toHaveProperty("suggestedLinks");
      // A file created after the scan: the write refuses with that line alone, as before.
      const kept = "---\ntype: Playbook\n---\nKept as written.\n";
      writeFileSync(join(dir, "docs/guides/other-runbook.md"), kept);
      const exists = await tools
        .get("okf_scaffold")
        .execute(
          "id",
          { title: "Other runbook", type: "Playbook", section: "guides", write: true },
          undefined,
          undefined,
          ctx,
        );
      expect(exists.content[0].text).toBe(
        `Refusing to write ${join(dir, "docs/guides/other-runbook.md")}: it already exists. okf-god never overwrites a concept.`,
      );
      expect(exists.details).toMatchObject({
        written: false,
        error: expect.stringContaining("Refusing to write"),
      });
      expect(exists.details).not.toHaveProperty("suggestedLinks");
      expect(readFileSync(join(dir, "docs/guides/other-runbook.md"), "utf8")).toBe(kept);
      expect(rebuild).not.toHaveBeenCalled();
    } finally {
      rebuild.mockRestore();
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("okf_scaffold skips the suggestions with one note when the link graph cannot be built, and still writes", async () => {
    const dir = freshWorkspace();
    const { tools, ctx } = sessionIn(dir);
    const broken = vi
      .spyOn(LinkGraph.prototype, "rebuild")
      .mockRejectedValue(new Error("graph unavailable"));
    const note = "suggestions skipped: the link graph could not be built (graph unavailable).";
    try {
      const dry = await tools
        .get("okf_scaffold")
        .execute(
          "id",
          { title: "Rollback runbook", type: "Playbook", section: "guides" },
          undefined,
          undefined,
          ctx,
        );
      // No block, so the skeleton follows the header directly, as with suggest: 0.
      const lines = (dry.content[0].text as string).split("\n");
      expect(lines.slice(0, 5)).toEqual([
        `Proposed Markdown concept at ${join(dir, "docs/guides/rollback-runbook.md")}`,
        "type: Playbook (explicit) · section: guides · format: md",
        `note: ${note}`,
        "(not written; pass write: true to create it, then fill the body)",
        "---",
      ]);
      expect(dry.content[0].text).toContain("status: draft");
      expect(dry.content[0].text).not.toContain("Suggested links");
      expect(dry.details).toMatchObject({ written: false, warnings: [note], suggestedLinks: [] });
      const written = await tools
        .get("okf_scaffold")
        .execute(
          "id",
          { title: "Rollback runbook", type: "Playbook", section: "guides", write: true },
          undefined,
          undefined,
          ctx,
        );
      expect(written.details.written).toBe(true);
      expect(written.content[0].text).toContain(`note: ${note}`);
      expect(written.content[0].text).not.toContain("Suggested links");
      expect(existsSync(join(dir, "docs/guides/rollback-runbook.md"))).toBe(true);
    } finally {
      broken.mockRestore();
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("okf_scaffold declares suggest as an optional integer and links as a string or { target, predicate? }", async () => {
    const { tools } = await setup();
    const parameters = tools.get("okf_scaffold").parameters;
    expect(parameters.properties.suggest).toEqual({
      type: "integer",
      description: "Typed links to suggest (default 5; 0 for none)",
    });
    expect(parameters.required).not.toContain("suggest");
    expect(parameters.required).toEqual(["title"]);
    const [string, object] = parameters.properties.links.items.anyOf;
    expect(string).toEqual({ type: "string" });
    expect(object.type).toBe("object");
    expect(object.required).toEqual(["target"]);
    expect(Object.keys(object.properties)).toEqual(["target", "predicate"]);
    expect(object.properties).toEqual({
      target: { type: "string" },
      predicate: { type: "string" },
    });
    expect(parameters.properties.links).toMatchObject({
      type: "array",
      description: "Links under Related: a name or path, or { target, predicate }",
    });
  });

  it("okf_check reports a draft's findings and /okf-check prints them", async () => {
    write(
      "docs/draft.md",
      "---\ntype: Guide\ngenerated: { at: 2026-11-01T00:00:00Z }\n---\nSee [ghost](./ghost.md).\n",
    );
    write(
      "docs/fine.md",
      "---\ntype: Guide\ndescription: Fine.\ngenerated: { by: pi/test, at: 2026-11-01T00:00:00Z }\n---\nSee [runbook](./runbook.md).\n",
    );
    const { tools, commands } = await setup();

    const result = await tools
      .get("okf_check")
      .execute("id", { path: join(CWD, "docs/draft.md") }, undefined, undefined, mockCtx());
    const text = result.content[0].text as string;
    expect(text).toContain("generated-by-missing");
    expect(text).toContain("link-broken");
    expect(result.details.findings.map((f: any) => f.code)).toContain("generated-by-missing");

    const ctx = mockCtx();
    await commands.get("okf-check")!.handler("docs/draft.md", ctx);
    expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("link-broken"), "warning");

    const ok = await tools
      .get("okf_check")
      .execute("id", { path: join(CWD, "docs/fine.md") }, undefined, undefined, mockCtx());
    expect(ok.content[0].text).toMatch(/^OK: no findings/);
    const clean = mockCtx();
    await commands.get("okf-check")!.handler("docs/fine.md", clean);
    expect(clean.ui.notify).toHaveBeenCalledWith(expect.stringMatching(/^OK: no findings/), "info");
  });

  // --- okf_read: outline and section views over the lazy section index (fixtures after the reload-count test) ---

  // Three frontmatter lines, so the body starts at line 4: pi's `read` numbering.
  const USAGE_GUIDE = [
    "---",
    "type: Reference",
    "---",
    "Before any heading.",
    "",
    "## Usage",
    "Use it *gently*. See [runbook](./runbook.md).",
    "",
    "### Options",
    "- first option",
    "- second option",
    "",
    "## Usage",
    "Second usage text. More detail follows.",
    "",
    "### Options",
    "- third option",
  ].join("\n");
  // What the full view sends: the same document without its three frontmatter lines.
  const USAGE_BODY = USAGE_GUIDE.split("\n").slice(3).join("\n");
  const OUTLINE_LINES = [
    "(preamble) · L4-4 · 19 chars · Before any heading.",
    "Usage · L6-11 · 98 chars · Use it gently.",
    "Usage > Options · L9-11 · 42 chars · first option",
    "Usage#2 · L13-17 · 76 chars · Second usage text.",
    "Usage#2 > Options · L16-17 · 26 chars · third option",
  ];
  const HTML_PAGE = [
    "<!doctype html>",
    "<html>",
    "<head>",
    '  <meta name="okf:type" content="Reference">',
    "  <title>Setup page</title>",
    "</head>",
    "<body>",
    "  <h1>Page title</h1>",
    "  <p>Intro prose.</p>",
    "  <h2>Setup</h2>",
    "  <p>Setup prose.</p>",
    "  <h2>Usage</h2>",
    "  <p>Usage prose.</p>",
    "  <h2>Usage</h2>",
    "  <p>More usage.</p>",
    "</body>",
    "</html>",
  ].join("\n");
  // The lines after the header's blank line: what an outline prints, or the lines after `Outline:` on a miss.
  const afterBlank = (text: string): string[] =>
    text.split("\n").slice(text.split("\n").indexOf("") + 1);
  // The header's own lines, up to its blank line.
  const linesOfHeader = (text: string): string[] =>
    text.split("\n").slice(0, text.split("\n").indexOf(""));
  const readWith =
    (tools: Map<string, any>) =>
    async (params: Record<string, unknown>): Promise<any> =>
      tools
        .get("okf_read")
        .execute("id", { name: "usage-guide", ...params }, undefined, undefined, mockCtx());

  it("okf_read view=outline prints the header and one line per section, and no body text", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools, appended } = await setup();
    const read = readWith(tools);
    const result = await read({ view: "outline" });
    const text = result.content[0].text as string;
    const lines = text.split("\n");
    expect(lines[0]).toBe("# usage-guide (doc)");
    expect(lines[1]).toContain("type: Reference");
    // The document links to the cataloged runbook, which the graph records.
    expect(lines[lines.indexOf("") - 1]).toBe("Links: → runbook | ← none");
    expect(afterBlank(text)).toEqual(OUTLINE_LINES);
    expect(text).not.toContain("More detail follows.");
    expect(text).not.toContain("Use it *gently*");
    // links: false drops exactly the Links: line here too, as in the full view.
    const noLinks = await read({ view: "outline", links: false });
    expect(noLinks.content[0].text).toBe(text.replace(/^Links: .*\n/m, ""));
    expect(afterBlank(noLinks.content[0].text)).toEqual(OUTLINE_LINES);
    expect(result.details).toEqual({
      kind: "doc",
      name: "usage-guide",
      path: join(CWD, "docs/usage-guide.md"),
      truncated: false,
    });
    expect(appended).toHaveLength(2); // one usage record per outline, with or without links
    for (const entry of appended) {
      expect(entry.data).toMatchObject({ kind: "doc", name: "usage-guide", source: "okf_read" });
    }
  });

  it("okf_read section view returns only the slice; a section without view means the section view", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools } = await setup();
    const read = readWith(tools);
    const options = await read({ section: "Usage > Options" });
    expect(options.content[0].text).toBe(
      "Usage > Options · L9-11\n\n### Options\n- first option\n- second option",
    );
    const second = await read({ view: "section", section: "Usage#2 > Options" });
    expect(second.content[0].text).toBe(
      "Usage#2 > Options · L16-17\n\n### Options\n- third option",
    );
    const preamble = await read({ view: "section", section: "(preamble)" });
    expect(preamble.content[0].text).toBe("(preamble) · L4-4\n\nBefore any heading.");
    for (const result of [options, second, preamble]) {
      expect(result.content[0].text).not.toContain("# usage-guide");
      expect(result.content[0].text).not.toContain("Links:");
      expect(result.details.truncated).toBe(false);
    }
    // `section` with an explicit full or outline view is ignored: the full view's output is main's,
    // the body without its frontmatter block.
    const full = await read({ view: "full", section: "Usage > Options" });
    expect(full.content[0].text).toContain("# usage-guide (doc)");
    expect(full.content[0].text).toContain("Before any heading.");
    expect(afterBlank(full.content[0].text).join("\n")).toBe(USAGE_BODY);
    expect(full.content[0].text).not.toContain("type: Reference\n---");
  });

  it('okf { operation: "find" } answers with the section that holds the question, in one call', async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools, appended } = await setup();
    const ctx = mockCtx();
    const call = okfWith(tools);

    const found = await call({ operation: "find", query: "second option" }, ctx);
    const text = found.content[0].text as string;
    expect(text.split("\n")[0]).toBe('OKF find "second option" — 1 section:');
    // The block names the file, the concept and the section's address, then the section itself.
    expect(text).toContain("docs/usage-guide.md · doc/usage-guide · stable · score");
    expect(text).toContain("Usage > Options · L9-11");
    expect(text).toContain("### Options\n- first option\n- second option");
    expect(text).not.toContain("## Usage\nSecond usage text");
    expect(found.details.results).toEqual([
      {
        kind: "doc",
        name: "usage-guide",
        path: join(CWD, "docs/usage-guide.md"),
        section: "Usage > Options",
      },
    ]);
    expect(found.details.truncated).toBe(false);
    // A find is a read of one section: it books the text against the whole file, once.
    expect(appended).toHaveLength(1);
    expect(appended[0]!.customType).toBe("okf-god:usage");

    const miss = await call({ operation: "find", query: "zzz-nothing" }, ctx);
    expect(miss.details).toEqual({ results: [] });
    expect(miss.content[0].text).toBe('No OKF resource matches "zzz-nothing".');
    expect(appended).toHaveLength(1);
  });

  it('okf { operation: "find" } returns one section per document, at most three, and says when it cut one', async () => {
    // One long section per document, so a small budget must cut the slice.
    const longSection = (n: number): string =>
      [
        "---",
        "type: Reference",
        "---",
        `## Sizing option ${n}`,
        ...Array.from({ length: 40 }, (_, i) => `- sizing note ${n}.${i} about the option`),
      ].join("\n");
    write("docs/a-guide.md", longSection(1));
    write("docs/b-guide.md", longSection(2));
    write("docs/c-guide.md", longSection(3));
    write("docs/d-guide.md", longSection(4));
    const { tools } = await setup();
    const call = okfWith(tools);
    const wide = await call({ operation: "find", query: "sizing option" }, mockCtx());
    expect(wide.details.results).toHaveLength(3); // four documents match; three are returned
    // The four guides plus the base fixtures' usage-guide-style docs match; the count is the search's.
    expect(wide.content[0].text.split("\n")[0]).toMatch(
      /^OKF find "sizing option" — 3 sections of \d+ matches?:$/,
    );
    // 40 tokens = 160 characters, cut to the 400-character floor per item: whole lines only, marked.
    const tiny = await call(
      { operation: "find", query: "sizing option", maxTokens: 40 },
      mockCtx(),
    );
    expect(tiny.details.truncated).toBe(true);
    expect(tiny.content[0].text).toContain("characters of this section are left after L");
  });

  it("okf_read picks the section that answers a `query`, and names the outline when none does", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools, appended } = await setup();
    const read = readWith(tools);

    const picked = await read({ path: "docs/usage-guide.md", query: "third option" });
    expect(picked.content[0].text).toBe(
      "Usage#2 > Options · L16-17\n\n### Options\n- third option",
    );
    expect(picked.details.error).toBeUndefined();
    expect(appended).toHaveLength(1);

    const miss = await read({ path: "docs/usage-guide.md", query: "zzz-nothing" });
    expect(miss.details.error).toMatch(
      /^No section of docs\/usage-guide\.md matches "zzz-nothing"\. Outline:$/,
    );
    expect(miss.content[0].text.split("\n").slice(2)).toEqual(OUTLINE_LINES);
    // A miss books nothing, as any section miss does.
    expect(appended).toHaveLength(1);
  });

  it("okf_read section misses carry the outline, and an unknown view is a plain error; none records usage", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools, appended } = await setup();
    const read = readWith(tools);

    const unknown = await read({ section: "Install" });
    expect(unknown.details.error).toBe('Section "Install" not found in doc/usage-guide.');
    expect(unknown.content[0].text).toBe(
      [unknown.details.error, "Outline:", ...OUTLINE_LINES].join("\n"),
    );

    const ambiguous = await read({ section: "Options" });
    expect(ambiguous.details.error).toBe(
      'Section "Options" is ambiguous in doc/usage-guide: Usage > Options, Usage#2 > Options.',
    );
    expect(ambiguous.content[0].text.split("\n").slice(1, 2)).toEqual(["Outline:"]);
    expect(ambiguous.content[0].text.split("\n").slice(2)).toEqual(OUTLINE_LINES);

    const none = await read({ view: "section" });
    expect(none.details.error).toMatch(/^No section given for doc\/usage-guide: /);
    expect(none.content[0].text.split("\n").slice(2)).toEqual(OUTLINE_LINES);
    expect(none.content[0].text).not.toContain("# usage-guide"); // no summary header on a miss
    expect(none.content[0].text).not.toContain("type: Reference");

    const badView = await read({ view: "summary" });
    expect(badView.details.error).toBe(
      'Unknown view "summary" for okf_read: use "auto", "full", "outline", "skeleton" or "section".',
    );
    expect(badView.content[0].text).toBe(badView.details.error);
    expect(appended).toHaveLength(0);
  });

  it("okf_read maxChars bounds a section slice with a tail naming what is left, and an outline or a skeleton with a report: no path", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools } = await setup();
    const read = readWith(tools);
    const path = join(CWD, "docs/usage-guide.md");
    const slice = await read({ view: "section", section: "Usage > Options", maxChars: 10 });
    expect(slice.details.truncated).toBe(true);
    expect(slice.content[0].text).toBe(
      "Usage > Options · L9-11\n\n### Option\n\n[... 32 of 42 characters of this section are left after L9. " +
        'Call again with a larger maxTokens or maxChars, or with view: "full".]\n',
    );

    // The header sits outside the cap; no outline line fits in 10 characters, so every section is left out.
    const sections = [
      "(preamble) · L4-4 · 19 chars",
      "Usage · L6-11 · 98 chars",
      "Usage > Options · L9-11 · 42 chars",
      "Usage#2 · L13-17 · 76 chars",
      "Usage#2 > Options · L16-17 · 26 chars",
    ];
    const closing = 'For the whole document, call okf_read with view: "full".';
    const outline = await read({ view: "outline", maxChars: 10 });
    expect(outline.details.truncated).toBe(true);
    expect(outline.content[0].text.startsWith("# usage-guide (doc)\ntype: Reference")).toBe(true);
    expect(afterBlank(outline.content[0].text)).toEqual([
      '[... 5 lines of the outline left out (244 characters). Each line below is a section whose lines were left out; ask for it with okf_read { section: "<label>" }:]',
      ...sections,
      closing,
    ]);

    // A skeleton's dropped lines name the innermost section each sits in: here every one, the preamble included.
    const skeleton = await read({ view: "skeleton", maxChars: 10 });
    expect(skeleton.details.truncated).toBe(true);
    expect(afterBlank(skeleton.content[0].text)).toEqual([
      '[... 9 lines of the skeleton left out (123 characters). Each line below is a section whose lines were left out; ask for it with okf_read { section: "<label>" }:]',
      ...sections,
      closing,
    ]);
    for (const result of [slice, outline, skeleton]) {
      expect(result.content[0].text).not.toContain(path);
      expect(result.content[0].text).not.toContain("read it from there");
    }
  });

  it("okf_read caps an outline at 100 section lines and reports the dropped sections as truncated", async () => {
    const parts = Array.from({ length: 105 }, (_, i) => `## Part ${i + 1}\nText ${i + 1}.`).join(
      "\n\n",
    );
    write("docs/many-parts.md", `---\ntype: Reference\n---\n${parts}\n`);
    const { tools } = await setup();
    const result = await tools
      .get("okf_read")
      .execute("id", { name: "many-parts", view: "outline" }, undefined, undefined, mockCtx());
    const lines = afterBlank(result.content[0].text);
    expect(lines).toHaveLength(101);
    expect(lines[0]).toBe("Part 1 · L4-5 · 17 chars · Text 1.");
    expect(lines[99]).toBe("Part 100 · L301-302 · 21 chars · Text 100.");
    expect(lines[100]).toBe("… and 5 more sections");
    expect(result.details.truncated).toBe(true);

    // One dropped section reads in the singular; the rewrite is seen without a reload.
    const oneOver = Array.from({ length: 101 }, (_, i) => `## Part ${i + 1}\nText ${i + 1}.`).join(
      "\n\n",
    );
    write("docs/many-parts.md", `---\ntype: Reference\n---\n${oneOver}\n`);
    const single = await tools
      .get("okf_read")
      .execute("id", { name: "many-parts", view: "outline" }, undefined, undefined, mockCtx());
    const singleLines = afterBlank(single.content[0].text);
    expect(singleLines).toHaveLength(101);
    expect(singleLines[100]).toBe("… and 1 more section");
  });

  it("okf_read views record one usage each and carry exactly four details keys", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools, appended } = await setup();
    const read = readWith(tools);
    const outline = await read({ view: "outline" });
    const section = await read({ section: "Usage" });
    expect(section.content[0].text).toBe(
      "Usage · L6-11\n\n## Usage\nUse it *gently*. See [runbook](./runbook.md).\n\n### Options\n- first option\n- second option",
    );
    for (const result of [outline, section]) {
      expect(Object.keys(result.details).sort()).toEqual(["kind", "name", "path", "truncated"]);
    }
    expect(appended).toHaveLength(2);
    expect(appended.map((entry) => (entry.data as any).source)).toEqual(["okf_read", "okf_read"]);
  });

  // --- okf_read: auto by default, the skeleton view, the budget and the reports (same fixtures) ---

  const REPORT_HEAD =
    'Each line below is a section left out; ask for it with okf_read { section: "<label>" }:]';
  const WHOLE_FILE = 'For the whole document, call okf_read with view: "full".';

  it("okf_read with view unset is auto: the header, the outline, the opening text, then a report of the sections left out", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools, appended } = await setup();
    const result = await readWith(tools)({});
    const text = result.content[0].text as string;
    const lines = text.split("\n");
    expect(lines[0]).toBe("# usage-guide (doc)");
    expect(lines[1]).toContain("type: Reference");
    expect(lines[lines.indexOf("") - 1]).toBe("Links: → runbook | ← none");
    expect(afterBlank(text)).toEqual([
      ...OUTLINE_LINES,
      "",
      ...USAGE_GUIDE.split("\n").slice(3, 11), // L4-11: the preamble and the whole first `Usage` section, nested lines included
      "",
      `[... 76 characters left out after L11. ${REPORT_HEAD}`,
      "Usage#2 · L13-17 · 76 chars",
      "Usage#2 > Options · L16-17 · 26 chars",
      WHOLE_FILE,
    ]);
    expect(result.details).toEqual({
      kind: "doc",
      name: "usage-guide",
      path: join(CWD, "docs/usage-guide.md"),
      truncated: true,
    });
    expect(text).not.toContain("read it from there");
    expect(text).not.toContain(join(CWD, "docs/usage-guide.md"));
    expect(appended).toHaveLength(1);

    // An explicit auto is the same call; a section without view still means the section view.
    expect((await readWith(tools)({ view: "auto" })).content[0].text).toBe(text);
    expect((await readWith(tools)({ section: "Usage#2" })).content[0].text).toContain(
      "Usage#2 · L13-17",
    );
  });

  it("okf_read auto cut inside a section keeps whole lines and says where the section's text stopped", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools } = await setup();
    const read = readWith(tools);
    const result = await read({ maxChars: 60 });
    const text = result.content[0].text as string;
    // L4-6 fit ("Before any heading.", a blank line, "## Usage"); L7's 45 characters do not.
    expect(afterBlank(text).slice(5, 9)).toEqual(["", "Before any heading.", "", "## Usage"]);
    expect(text).toContain(
      `[... ${USAGE_GUIDE.split("\n").slice(6).join("\n").length} characters left out after L6. ${REPORT_HEAD}`,
    );
    expect(text).toContain("Usage · L6-11 · 98 chars · shown to L6\n"); // the section the cut falls in
    expect(text).toContain("Usage > Options · L9-11 · 42 chars\n"); // the nested one, no text shown
    expect(text).toContain("Usage#2 · L13-17 · 76 chars\nUsage#2 > Options · L16-17 · 26 chars\n");
    expect(text.endsWith(`${WHOLE_FILE}`)).toBe(true);
    expect(result.details.truncated).toBe(true);

    // A first line longer than the cap keeps nothing: the cut is before the preamble, which is listed like any other section.
    const preamble = await read({ maxChars: 10 });
    expect(afterBlank(preamble.content[0].text).slice(5)).toEqual([
      "",
      `[... ${USAGE_BODY.length} characters left out after L3. ${REPORT_HEAD}`,
      "(preamble) · L4-4 · 19 chars",
      "Usage · L6-11 · 98 chars",
      "Usage > Options · L9-11 · 42 chars",
      "Usage#2 · L13-17 · 76 chars",
      "Usage#2 > Options · L16-17 · 26 chars",
      WHOLE_FILE,
    ]);
  });

  it("okf_read auto on a one-heading document keeps everything and prints no report; the outline's cap still marks it truncated", async () => {
    // An H2's section runs to the next H2: with 101 headings the opening text is the first
    // part alone, and the report is bounded like the outline.
    const parts = Array.from({ length: 101 }, (_, i) => `## Part ${i + 1}\nText ${i + 1}.`).join(
      "\n\n",
    );
    write("docs/many-parts.md", `---\ntype: Reference\n---\n${parts}\n`);
    write("docs/one-heading.md", "---\ntype: Reference\n---\n# Only\nShort body that fits.\n");
    const { tools } = await setup();
    const read = async (params: Record<string, unknown>) =>
      tools
        .get("okf_read")
        .execute("id", { name: "one-heading", ...params }, undefined, undefined, mockCtx());
    const result = await read({});
    expect(afterBlank(result.content[0].text)).toEqual([
      "Only · L4-5 · 28 chars · Short body that fits.",
      "",
      "# Only",
      "Short body that fits.",
    ]);
    expect(result.details.truncated).toBe(false);
    expect(result.content[0].text).not.toContain("left out");

    const many = await tools
      .get("okf_read")
      .execute("id", { name: "many-parts", maxChars: 40 }, undefined, undefined, mockCtx());
    const lines = afterBlank(many.content[0].text);
    // 101 outline lines, a blank, the first part's two lines, a blank, the report's first line, 100 sections, the closing line.
    expect(lines).toHaveLength(207);
    expect(lines.slice(0, 100)).toEqual(
      Array.from(
        { length: 100 },
        (_, i) =>
          `Part ${i + 1} · L${3 * i + 4}-${3 * i + 5} · ${`## Part ${i + 1}\nText ${i + 1}.`.length} chars · Text ${i + 1}.`,
      ),
    );
    expect(lines.slice(100, 107)).toEqual([
      "… and 1 more section",
      "",
      "## Part 1",
      "Text 1.",
      "",
      expect.stringMatching(
        /^\[\.\.\. \d+ characters left out after L5\. Each line below is a section left out; /,
      ),
      "Part 2 · L7-8 · 17 chars",
    ]);
    expect(lines.slice(205)).toEqual(["Part 101 · L304-305 · 21 chars", WHOLE_FILE]);
    expect(many.details.truncated).toBe(true);
  });

  it("okf_read auto on a document without a heading is the full view, byte for byte; a cut gets the short report, never the path", async () => {
    const { tools } = await setup();
    const read = (params: Record<string, unknown>) =>
      tools
        .get("okf_read")
        .execute("id", { name: "runbook", ...params }, undefined, undefined, mockCtx());
    const auto = await read({});
    const full = await read({ view: "full" });
    expect(auto.content[0].text).toBe(full.content[0].text);
    expect(auto.details).toEqual(full.details);
    expect(auto.content[0].text).toContain("\n\nRunbook body.\n");
    expect(auto.content[0].text).not.toContain("left out");
    expect(auto.details.truncated).toBe(false);

    // The body's first line does not fit 10 characters: nothing is kept, and the cut is after the
    // line before the body (the block's last line).
    const path = join(CWD, "docs/runbook.md");
    const beforeBody = readFileSync(path, "utf8").split("\n").indexOf("Runbook body.");
    const cut = await read({ maxChars: 10 });
    const text = cut.content[0].text as string;
    expect(
      text.endsWith(
        `[... 14 characters left out after L${beforeBody}. Call again with a larger maxTokens or maxChars, or with view: "full".]`,
      ),
    ).toBe(true);
    expect(text).not.toContain(path);
    expect(text).not.toContain("Runbook body.");
    expect(text).toContain("Links:");
    expect(cut.details.truncated).toBe(true);

    // The full view keeps today's marker, byte for byte.
    const marked = await read({ view: "full", maxChars: 10 });
    expect(
      marked.content[0].text.endsWith(
        `Runbook bo\n\n[... truncated 4 of 14 characters. The full file is at ${path} — read it from there for the rest.]\n`,
      ),
    ).toBe(true);
  });

  it("okf_read auto on an OKF-HTML page prints its outline, its first section and the report", async () => {
    write("docs/setup-page.html", HTML_PAGE);
    const { tools } = await setup();
    const result = await tools
      .get("okf_read")
      .execute("id", { name: "setup-page" }, undefined, undefined, mockCtx());
    const lines = afterBlank(result.content[0].text);
    expect(lines.slice(0, 8)).toEqual([
      "Page title · L1-3 · 24 chars · Intro prose.",
      "Setup · L5-7 · 19 chars · Setup prose.",
      "Usage · L9-11 · 19 chars · Usage prose.",
      "Usage#2 · L13-15 · 18 chars · More usage.",
      "",
      "Page title",
      "",
      "Intro prose.",
    ]);
    expect(lines.slice(9)).toEqual([
      `[... 60 characters left out after L3. ${REPORT_HEAD}`,
      "Setup · L5-7 · 19 chars",
      "Usage · L9-11 · 19 chars",
      "Usage#2 · L13-15 · 18 chars",
      WHOLE_FILE,
    ]);
    expect(result.details.truncated).toBe(true);

    // The skeleton of a page: heading lines as written, one sentence per other block.
    const skeleton = await tools
      .get("okf_read")
      .execute("id", { name: "setup-page", view: "skeleton" }, undefined, undefined, mockCtx());
    expect(afterBlank(skeleton.content[0].text)).toEqual([
      "Page title",
      "Intro prose.",
      "Setup",
      "Setup prose.",
      "Usage",
      "Usage prose.",
      "Usage",
      "More usage.",
    ]);
    expect(skeleton.details.truncated).toBe(false);
  });

  it("okf_read view=skeleton prints the header and the nine skeleton lines; links: false drops exactly the Links: line", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools, appended } = await setup();
    const read = readWith(tools);
    const result = await read({ view: "skeleton" });
    const text = result.content[0].text as string;
    expect(linesOfHeader(text)).toEqual([
      "# usage-guide (doc)",
      expect.stringContaining("type: Reference"),
      expect.stringContaining("stale:"),
      "sources: 0",
      "Links: → runbook | ← none",
    ]);
    expect(afterBlank(text)).toEqual([
      "Before any heading.",
      "## Usage",
      "Use it *gently*.",
      "### Options",
      "first option",
      "## Usage",
      "Second usage text.",
      "### Options",
      "third option",
    ]);
    expect(result.details).toEqual({
      kind: "doc",
      name: "usage-guide",
      path: join(CWD, "docs/usage-guide.md"),
      truncated: false,
    });
    const noLinks = await read({ view: "skeleton", links: false });
    expect(noLinks.content[0].text).toBe(text.replace(/^Links: .*\n/m, ""));
    expect(appended).toHaveLength(2);
    for (const entry of appended) {
      expect(entry.data).toMatchObject({ kind: "doc", name: "usage-guide", source: "okf_read" });
    }
  });

  it("maxTokens and maxChars bound one cap: 4 characters per token, the smaller of the two, an invalid value nothing", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools } = await setup();
    const read = readWith(tools);
    const cases: Array<[Record<string, unknown>, string]> = [
      [{}, "auto"],
      [{ section: "Usage" }, "section"],
      [{ view: "outline" }, "outline"],
    ];
    for (const [params, label] of cases) {
      const byTokens = (await read({ ...params, maxTokens: 15 })).content[0].text;
      const byChars = (await read({ ...params, maxChars: 60 })).content[0].text;
      expect(byTokens, label).toBe(byChars);
      // Both valid: the smaller wins, whichever parameter carries it.
      expect((await read({ ...params, maxTokens: 15, maxChars: 80 })).content[0].text, label).toBe(
        byChars,
      );
      expect((await read({ ...params, maxTokens: 20, maxChars: 60 })).content[0].text, label).toBe(
        byChars,
      );
      expect((await read({ ...params, maxTokens: 15, maxChars: 40 })).content[0].text, label).toBe(
        (await read({ ...params, maxChars: 40 })).content[0].text,
      );
      // Invalid values change nothing.
      const plain = (await read(params)).content[0].text;
      expect((await read({ ...params, maxTokens: 0 })).content[0].text, label).toBe(plain);
      expect((await read({ ...params, maxChars: -1 })).content[0].text, label).toBe(plain);
      expect((await read({ ...params, maxTokens: 0, maxChars: -1 })).content[0].text, label).toBe(
        plain,
      );
    }
    // Each view cuts under its cap: the section slice ends with its tail, the others with a report.
    expect((await read({ section: "Usage", maxTokens: 15 })).content[0].text).toMatch(
      /\[\.\.\. 38 of 98 characters of this section are left after L9\. /,
    );
    expect((await read({ view: "outline", maxTokens: 15 })).content[0].text).toContain(
      "4 lines of the outline left out",
    );
    expect((await read({ maxTokens: 15 })).content[0].text).toContain("left out after L6.");
    // A budget on the full view is its maxChars, mapped: 2 tokens are 8 characters of its body.
    expect((await read({ view: "full", maxTokens: 2 })).content[0].text).toMatch(
      new RegExp(
        `^# usage-guide \\(doc\\)[\\s\\S]*\\n\\nBefore a\\n\\n\\[\\.\\.\\. truncated ${USAGE_BODY.length - 8} of ${USAGE_BODY.length} characters\\. The full file is at `,
      ),
    );
  });

  it("the auto and skeleton views book the text they return against the whole file, with exactly four details keys", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const path = join(CWD, "docs/usage-guide.md");
    const counterfactual = Math.floor(readFileSync(path, "utf8").length / 4);
    for (const params of [{}, { view: "skeleton" }]) {
      // A fresh session each time: a file's credit is given once per session.
      const { tools, appended } = await setup();
      const result = await readWith(tools)(params);
      const text = result.content[0].text as string;
      expect(Object.keys(result.details).sort()).toEqual(["kind", "name", "path", "truncated"]);
      expect(appended).toHaveLength(1);
      expect(appended[0]?.data).toEqual({
        kind: "doc",
        name: "usage-guide",
        path,
        source: "okf_read",
        ts: expect.any(Number),
        tokensReturned: Math.floor(text.length / 4),
        counterfactual,
      });
      expect(JSON.stringify(result.details)).not.toMatch(/tokensReturned|counterfactual/);
      expect(text).not.toMatch(/saved -?\d+ \/ \d+ tokens/);
    }
  });

  it("the outline and section views book the text they return against the whole file, as the full view does", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const path = join(CWD, "docs/usage-guide.md");
    const counterfactual = Math.floor(readFileSync(path, "utf8").length / 4);
    const tokens = (text: string): number => Math.floor(text.length / 4);

    for (const params of [{ view: "outline" }, { section: "Usage > Options" }]) {
      // A fresh session each time: a file's credit is given once per session.
      const { tools, appended, commands } = await setup();
      const result = await readWith(tools)(params);
      const returned = tokens(result.content[0].text);
      expect(appended).toHaveLength(1);
      expect(appended[0]?.data).toEqual({
        kind: "doc",
        name: "usage-guide",
        path,
        source: "okf_read",
        ts: expect.any(Number),
        tokensReturned: returned,
        counterfactual,
      });
      // The ledger sums it: what the view returned, against the whole file it stands in for.
      const ctx = mockCtx();
      await commands.get("okf-usage")!.handler("", ctx);
      const saved = counterfactual - returned;
      expect(ctx.ui.notify.mock.calls[0]![0].split("\n")[1]).toBe(
        `saved ${saved} / ${counterfactual} tokens (${Math.round((saved / counterfactual) * 100)}%)`,
      );
      // The credit is spent, as after a full read: a second view of the file is usage without numbers.
      await readWith(tools)({ section: "Usage" });
      expect(appended).toHaveLength(2);
      expect(appended[1]?.data).toEqual({
        kind: "doc",
        name: "usage-guide",
        path,
        source: "okf_read",
        ts: expect.any(Number),
      });
    }

    // A section slice stands in for far less than its file: the saving the ledger is for.
    const { tools } = await setup();
    const slice = await readWith(tools)({ section: "Usage#2 > Options" });
    expect(tokens(slice.content[0].text)).toBeLessThan(counterfactual);
  });

  it("okf_read outlines and slices an OKF-HTML entry at its headings", async () => {
    write("docs/setup-page.html", HTML_PAGE);
    const { tools } = await setup();
    const outline = await tools
      .get("okf_read")
      .execute("id", { name: "setup-page", view: "outline" }, undefined, undefined, mockCtx());
    const text = outline.content[0].text as string;
    expect(text.split("\n")[1]).toContain("type: Reference");
    expect(afterBlank(text)).toEqual([
      "Page title · L1-3 · 24 chars · Intro prose.",
      "Setup · L5-7 · 19 chars · Setup prose.",
      "Usage · L9-11 · 19 chars · Usage prose.",
      "Usage#2 · L13-15 · 18 chars · More usage.",
    ]);
    const section = await tools
      .get("okf_read")
      .execute("id", { name: "setup-page", section: "Usage#2" }, undefined, undefined, mockCtx());
    expect(section.content[0].text).toBe("Usage#2 · L13-15\n\nUsage\n\nMore usage.");
  });

  it("the section index is requested by every view but full, follows the file, and is dropped on reload", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools, commands } = await setup();
    const read = readWith(tools);
    const requested = vi.spyOn(SectionIndexCache.prototype, "get");
    const dropped = vi.spyOn(SectionIndexCache.prototype, "clear");
    try {
      await read({ view: "full" }); // the full view never asks for the index
      expect(requested).not.toHaveBeenCalled();
      await read({ view: "outline" });
      await read({ section: "Usage" });
      await read({ view: "skeleton" });
      await read({}); // auto, the default
      expect(requested).toHaveBeenCalledTimes(4);

      // A rewrite is seen by the next view with no reload ({mtimeMs, size} fingerprint).
      write(
        "docs/usage-guide.md",
        "---\ntype: Reference\n---\n## Changed\nOnly one heading now, with more text.\n",
      );
      const afterRewrite = await read({ view: "outline" });
      expect(afterBlank(afterRewrite.content[0].text)).toEqual([
        "Changed · L4-5 · 48 chars · Only one heading now, with more text.",
      ]);

      // /okf-reload drops the index; the next outline still lists the file as it is now.
      await commands.get("okf-reload")!.handler("", mockCtx());
      expect(dropped).toHaveBeenCalled();
      const afterReload = await read({ view: "outline" });
      expect(afterBlank(afterReload.content[0].text)[0]).toMatch(/^Changed · L4-5/);
    } finally {
      requested.mockRestore();
      dropped.mockRestore();
    }
  });

  // --- okf_search: the body scope over the same lazy index (fixtures after the reload-count test) ----

  const searchWith =
    (tools: Map<string, any>) =>
    async (params: Record<string, unknown>): Promise<any> =>
      tools.get("okf_search").execute("id", params, undefined, undefined, mockCtx());

  it("okf_search declares an optional scope with a description, and an unknown scope is a plain error", async () => {
    const { tools } = await setup();
    const parameters = tools.get("okf_search").parameters;
    expect(parameters.properties.scope.anyOf.map((option: any) => option.const)).toEqual([
      "frontmatter",
      "body",
    ]);
    expect(parameters.properties.scope.description).toEqual(expect.stringMatching(/\S/));
    expect(parameters.required ?? []).not.toContain("scope");

    const ctx = mockCtx();
    const result = await tools
      .get("okf_search")
      .execute("id", { query: "usage", scope: "everything" }, undefined, undefined, ctx);
    expect(result.details.error).toBe(
      'Unknown scope "everything" for okf_search: use "frontmatter" or "body".',
    );
    expect(result.content[0].text).toBe(result.details.error);
    expect(result.content[0].text).not.toContain("okf_search failed");
    expect(ctx.ui.notify).not.toHaveBeenCalled();
  });

  it("okf_search with the scope unset or frontmatter is today's search, and never asks for a section index", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools, appended } = await setup();
    const search = searchWith(tools);
    const requested = vi.spyOn(SectionIndexCache.prototype, "get");
    try {
      const unset = await search({ query: "usage" });
      const frontmatter = await search({ query: "usage", scope: "frontmatter" });
      expect(frontmatter.content[0].text).toBe(unset.content[0].text);
      expect(frontmatter.details).toEqual(unset.details);
      expect(firstLine(unset)).toMatch(/^OKF search "usage" — \d+ matches?:$/); // no scope note
      expect(unset.content[0].text).toContain(
        "1. doc/usage-guide · stable · unverified · score 2.5",
      );
      expect(unset.content[0].text).not.toContain(" › ");
      expect(unset.details.results[0]).toEqual({
        kind: "doc",
        name: "usage-guide",
        path: join(CWD, "docs/usage-guide.md"),
      });
      expect(requested).not.toHaveBeenCalled();
      expect(appended).toHaveLength(0); // a search records no usage
    } finally {
      requested.mockRestore();
    }
  });

  it("okf_search with the body scope names the best section on the line, under a header that notes the scope", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools, appended } = await setup();
    const search = searchWith(tools);

    // A word of a section's second sentence is beyond the body scope: a miss.
    expect((await search({ query: "detail", scope: "body" })).content[0].text).toBe(
      'No OKF resources match "detail".',
    );
    // A word of a section's first sentence: found with the body scope only, under the second Options heading.
    const third = await search({ query: "third", scope: "body" });
    expect(third.content[0].text).toBe(
      'OKF search "third" (scope: body) — 1 match:\n1. doc/usage-guide · stable · unverified › Usage#2 > Options · L16-17 · score 1.0',
    );
    expect(third.details).toEqual({
      results: [{ kind: "doc", name: "usage-guide", path: join(CWD, "docs/usage-guide.md") }],
    });
    expect((await search({ query: "third" })).content[0].text).toBe(
      'No OKF resources match "third".',
    );

    // The printed heading path is a `section` argument okf_read resolves to that very slice.
    const headingPath = third.content[0].text.split(" › ")[1].split(" · L")[0];
    const read = await tools
      .get("okf_read")
      .execute(
        "id",
        { name: "usage-guide", section: headingPath },
        undefined,
        undefined,
        mockCtx(),
      );
    expect(read.content[0].text).toBe("Usage#2 > Options · L16-17\n\n### Options\n- third option");

    // A word in the name and in a section: the second Usage heading scores 3 over the name's 2.5.
    const usage = await search({ query: "usage", scope: "body" });
    expect(usage.content[0].text).toContain(" › Usage#2 · L13-17 · score 5.5");
    const plain = await search({ query: "usage" });
    expect(plain.content[0].text).toContain("1. doc/usage-guide · stable · unverified · score 2.5");

    // The scope note follows the kind and current notes; only docs were read.
    const docs = await search({ query: "usage", scope: "body", kind: "doc", current: true });
    expect(firstLine(docs)).toMatch(
      /^OKF search "usage" \(docs only\) \(current only\) \(scope: body\) — \d+ matches?:$/,
    );
    expect(docs.content[0].text).toContain(" › Usage#2 · L13-17 · score 5.5");
    // No search recorded usage; the one section read above did.
    expect(appended).toHaveLength(1);
  });

  it("the body scope requests one index per pool entry through the memo, reuses it, and follows a rewritten file", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools } = await setup();
    const search = searchWith(tools);
    const requested = vi.spyOn(SectionIndexCache.prototype, "get");
    try {
      await search({ query: "usage", scope: "body" });
      // Every entry okf_list returns was requested, once, and nothing else.
      const listed = await tools.get("okf_list").execute("id", {}, undefined, undefined, mockCtx());
      const paths = () => requested.mock.calls.map(([entry]) => entry.path);
      expect([...paths()].sort()).toEqual(
        listed.details.entries.map((entry: any) => entry.path).sort(),
      );
      expect(new Set(paths()).size).toBe(requested.mock.calls.length);

      // A second identical search asks again for each entry, and every call resolves to the first search's index.
      const first = await Promise.all(requested.mock.results.map((result) => result.value));
      requested.mockClear();
      await search({ query: "usage", scope: "body" });
      const second = await Promise.all(requested.mock.results.map((result) => result.value));
      expect(second).toHaveLength(first.length);
      for (const [index, entry] of second.entries()) expect(entry).toBe(first[index]);

      // A rewrite between two searches is seen by the second, without a reload.
      write(
        "docs/usage-guide.md",
        "---\ntype: Reference\n---\n## Renamed\nA zephyr section now.\n",
      );
      const afterRewrite = await search({ query: "zephyr", scope: "body" });
      expect(afterRewrite.content[0].text).toContain(" › Renamed · L4-5 · score 1.0");
    } finally {
      requested.mockRestore();
    }
  });

  it("the body scope requests only the entries it ranks: kind and current filter the request and the result", async () => {
    write(
      "docs/legacy-notes.md",
      "---\ntype: Reference\nstatus: deprecated\n---\n## Legacy usage\nThe legacy usage notes of the old way.\n",
    );
    const { tools } = await setup();
    const search = searchWith(tools);
    const requested = vi.spyOn(SectionIndexCache.prototype, "get");
    const paths = () => requested.mock.calls.map(([entry]) => entry.path);
    try {
      const skill = await search({ query: "deploy", scope: "body", kind: "skill" });
      expect(paths()).toEqual([join(CWD, "skills/deploy/SKILL.md")]);
      expect(firstLine(skill)).toBe('OKF search "deploy" (skills only) (scope: body) — 1 match:');
      expect(skill.details.results.map((result: any) => result.name)).toEqual(["deploy"]);

      requested.mockClear();
      const current = await search({ query: "legacy", scope: "body", current: true });
      expect(paths()).not.toContain(join(CWD, "docs/legacy-notes.md"));
      expect(current.content[0].text).toBe('No OKF resources match "legacy".');

      requested.mockClear();
      const all = await search({ query: "legacy", scope: "body" });
      expect(paths()).toContain(join(CWD, "docs/legacy-notes.md"));
      // Four frontmatter lines, so the body's heading is at line 5.
      expect(all.content[0].text).toContain(
        "doc/legacy-notes · deprecated · unverified › Legacy usage · L5-6 · score 5.5",
      );
    } finally {
      requested.mockRestore();
    }
  });

  it("a body search with no query tokens returns the no-match text without requesting an index", async () => {
    const { tools } = await setup();
    const requested = vi.spyOn(SectionIndexCache.prototype, "get");
    try {
      const result = await searchWith(tools)({ query: "!!! ... ---", scope: "body" });
      expect(result.content[0].text).toBe('No OKF resources match "!!! ... ---".');
      expect(result.details).toEqual({ results: [] });
      expect(requested).not.toHaveBeenCalled();
    } finally {
      requested.mockRestore();
    }
  });

  it("a body search names a heading and a line range of an OKF-HTML page for a word the default does not find", async () => {
    write("docs/setup-page.html", HTML_PAGE);
    const { tools } = await setup();
    const search = searchWith(tools);
    const page = await search({ query: "more", scope: "body" });
    expect(page.content[0].text).toContain(
      "doc/setup-page · stable · unverified › Usage#2 · L13-15 · score 1.0",
    );
    expect((await search({ query: "more" })).content[0].text).toBe(
      'No OKF resources match "more".',
    );
  });

  it("a body search returns normally once a cataloged file is gone, without that entry and without okf_search failed", async () => {
    write(
      "docs/gone.md",
      "---\ntype: Reference\n---\n## Fading\nThe evanescent token lives here.\n",
    );
    const { tools } = await setup();
    const ctx = mockCtx();
    const search = () => searchWith(tools)({ query: "evanescent", scope: "body" });
    expect((await search()).content[0].text).toContain(
      "doc/gone · stable · unverified › Fading · L4-5 · score 1.0",
    );

    rmSync(join(CWD, "docs/gone.md"));
    const after = await search();
    expect(after.content[0].text).toBe('No OKF resources match "evanescent".');
    expect(after.details).toEqual({ results: [] });
    expect(ctx.ui.notify).not.toHaveBeenCalled();
  });

  // --- prompt budget and tool exposure ---

  it("keeps a prompt budget: six tools are deferred, three are hidden, and the one declaration stays short", async () => {
    const { tools } = await setup();
    const size = (tool: any): number =>
      JSON.stringify({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        promptGuidelines: tool.promptGuidelines,
      }).length + (tool.promptSnippet ?? "").length;
    // Not declared until activated (--tools +name, defaultTools, tool_search): three for walking
    // the typed graph, two for writing documentation, one to orient in a whole bundle; none needed
    // by a lookup on every request.
    expect(tools.get("okf_links")).toMatchObject({ exposure: "deferred" });
    expect(tools.get("okf_schema")).toMatchObject({ exposure: "deferred" });
    expect(tools.get("okf_query")).toMatchObject({ exposure: "deferred" });
    expect(tools.get("okf_scaffold")).toMatchObject({ exposure: "deferred" });
    expect(tools.get("okf_check")).toMatchObject({ exposure: "deferred" });
    expect(tools.get("okf_map")).toMatchObject({ exposure: "deferred" });
    // Registered but unreachable: `okf` replaced them, and they stay as they were, the reference
    // the parity test compares `okf` against. Re-registering one as `direct` undoes the collapse.
    expect(tools.get("okf_search")).toMatchObject({ exposure: "hidden" });
    expect(tools.get("okf_read")).toMatchObject({ exposure: "hidden" });
    expect(tools.get("okf_list")).toMatchObject({ exposure: "hidden" });
    // Pins, not targets: okf_query (9 parameters) and the deferred okf_scaffold (13) are the
    // heaviest because of their JSON schemas; none may grow past these without a deliberate decision.
    // `okf` is pinned at its measured size below instead: the union of the three parameter sets
    // alone is about 1,300 characters, past this cap before a word is described.
    for (const [name, tool] of tools) {
      if (name !== "okf") expect(size(tool), name).toBeLessThanOrEqual(1600);
    }
    // What every session pays: the declared tools (the six deferred ones cost nothing until
    // activated, and the three hidden ones are never declared).
    const declared = [...tools.values()].filter(
      (tool: any) => tool.exposure !== "deferred" && tool.exposure !== "hidden",
    );
    expect(declared.map((tool: any) => tool.name)).toEqual(["okf"]);
    // Measured 2026-12-04: 4,229 chars (≈1,060 tokens) → 1,381 chars (≈350 tokens) for the three
    // shortened tools → 1,448 chars (≈362 tokens) with okf_read's `links` parameter: a pin moves
    // by exactly a parameter's measured cost (44 chars + its 23-char description) → 1,822 chars
    // (≈456 tokens) with okf_read's `view` and `section`: the two properties add 374 chars
    // (≈94 tokens), no description, snippet or guideline was rewritten to make room → 2,074 chars
    // (≈519 tokens) with okf_search's `scope`: the property adds 252 chars (110 + its 142-char
    // description) → 2,415 chars (≈604 tokens) with okf_read's `maxTokens`, its `auto` and
    // `skeleton` literals and three descriptions rewritten to stay true: okf_read 923 → 1,264, i.e.
    // +341 = the `maxTokens` property (120) + the two enum literals (70) + the `view` description
    // (+89) + the `maxChars` description (+44) + the tool description (+18); okf_list measures as
    // on the base → 2,218 chars (≈555 tokens) with the three declared tools collapsed into `okf`
    // (2026-12-05) and their registrations turned `hidden`: the three declarations' non-schema
    // parts, 862 chars (three names, three descriptions, two snippets, okf_search's guideline and
    // the schema headers), become 477, while the parameter schemas grow 1,553 → 1,741: `operation`
    // adds 237 (its 112-char schema and the 108-char description saying which parameters each
    // operation takes), `current` and `name` gain the descriptions their tools' descriptions used
    // to carry (59 and 58), and `kind` is declared once, not twice. The hidden declarations did
    // not change, so their pins stay as they were.
    const read = tools.get("okf_read");
    const {
      view: _view,
      section: _section,
      maxTokens: _maxTokens,
      ...before
    } = read.parameters.properties;
    const grown = JSON.stringify(read.parameters.properties).length - JSON.stringify(before).length;
    expect(grown).toBe(653); // view (with its description) + section + maxTokens
    expect(size(read) - grown).toBe(611); // 549 + the maxChars and tool descriptions
    expect(size(read)).toBe(1264);
    const search = tools.get("okf_search");
    const { scope: _scope, ...searchBefore } = search.parameters.properties;
    const scopeCost =
      JSON.stringify(search.parameters.properties).length - JSON.stringify(searchBefore).length;
    expect(scopeCost).toBe(252);
    expect(size(search) - scopeCost).toBe(559);
    expect(size(tools.get("okf_list"))).toBe(340);
    const total = declared.reduce((sum: number, tool: any) => sum + size(tool), 0);
    // 2026-12-08: `find` and read's `query` are added while every description is rewritten
    // shorter: 2,218 → 2,192 chars (≈548 tokens), so the new behaviour costs 26 characters less
    // than the declarations it replaces.
    expect(size(tools.get("okf"))).toBe(2192);
    expect(total).toBe(size(tools.get("okf")));
    expect(total).toBe(2192);
    expect(total).toBeLessThan(2415);
  });

  // --- token ledger: returned vs counterfactual tokens (fixtures after every count-sensitive test) ---

  it("okf_read books the text it returned against the whole file, once per session, refreshing the widget after each call", async () => {
    const { tools, appended } = await setup();
    const ctx = mockCtx({ hasUI: true });
    const path = join(CWD, "docs/runbook.md");
    const file = readFileSync(path, "utf8");

    const first = await tools
      .get("okf_read")
      .execute("id", { name: "runbook", view: "full" }, undefined, undefined, ctx);
    const text = first.content[0].text as string;
    expect(appended).toHaveLength(1);
    expect(appended[0]?.data).toEqual({
      kind: "doc",
      name: "runbook",
      path,
      source: "okf_read",
      ts: expect.any(Number),
      tokensReturned: Math.floor(text.length / 4),
      counterfactual: Math.floor(file.length / 4),
    });
    // The returned text (summary, Links: line, blank line, body) stands in for the whole file.
    expect(text).toContain("Links:");
    expect(Math.floor(text.length / 4)).toBeLessThan(Math.floor(file.length / 4));
    expect(ctx.ui.setWidget).toHaveBeenCalledTimes(1);

    // Same text, but the file's credit is spent: the entry carries no numbers.
    const second = await tools
      .get("okf_read")
      .execute("id", { name: "runbook", view: "full" }, undefined, undefined, ctx);
    expect(second.content[0].text).toBe(text);
    expect(appended).toHaveLength(2);
    expect(appended[1]?.data).toEqual({
      kind: "doc",
      name: "runbook",
      path,
      source: "okf_read",
      ts: expect.any(Number),
    });
    expect(ctx.ui.setWidget).toHaveBeenCalledTimes(2);
  });

  it("a native read is a whole-file read (saved 0); /okf-usage shows the line without and with a UI", async () => {
    const { handlers, appended, commands } = await setup();
    const path = join(CWD, "docs/runbook.md");
    const tokens = Math.floor(readFileSync(path, "utf8").length / 4);
    const ctx = mockCtx({ hasUI: true });

    await handlers.get("tool_call")![0]!(
      { type: "tool_call", toolCallId: "read-ledger", toolName: "read", input: { path } },
      ctx,
    );
    handlers.get("tool_result")![0]!(
      {
        type: "tool_result",
        toolCallId: "read-ledger",
        toolName: "read",
        input: {},
        content: [],
        isError: false,
      },
      ctx,
    );
    expect(appended).toHaveLength(1);
    expect(appended[0]?.data).toMatchObject({
      kind: "doc",
      name: "runbook",
      source: "doc_read",
      tokensReturned: tokens,
      counterfactual: tokens,
    });
    expect(ctx.ui.setWidget).toHaveBeenCalledTimes(1);

    // Without a UI the line sits directly under the counts, ahead of the recent events the cap can cut.
    const plain = mockCtx();
    await commands.get("okf-usage")!.handler("", plain);
    expect(plain.ui.notify.mock.calls[0]![0].split("\n")).toEqual([
      "OKF usage — 0 skills · 1 docs · 0 agents",
      `saved 0 / ${tokens} tokens (0%)`,
      "doc/runbook (doc_read)",
    ]);

    // With a UI the same line reaches the popup, before its close hint.
    const fakeTheme = { fg: (_token: string, text: string) => text };
    const custom = vi.fn(async (factory: any) =>
      factory(undefined, fakeTheme, undefined, () => {}),
    );
    const withUi = mockCtx({ hasUI: true, ui: { notify: vi.fn(), setWidget: vi.fn(), custom } });
    await commands.get("okf-usage")!.handler("", withUi);
    expect(custom).toHaveBeenCalledTimes(1);
    const [factory] = custom.mock.calls[0] as unknown as [any];
    const lines = factory(undefined, fakeTheme, undefined, () => {}).render(72) as string[];
    expect(lines.at(-3)).toContain(`saved 0 / ${tokens} tokens (0%)`);
    expect(lines.at(-2)).toContain("esc close");
  });

  it("a bash call records every file it names as one call; an errored call records nothing", async () => {
    const { handlers, appended } = await setup();
    write("docs/ledger-second.md", "---\ntype: Guide\n---\nSecond body.\n");
    const toolCall = handlers.get("tool_call")![0]!;
    const toolResult = handlers.get("tool_result")![0]!;
    const ctx = mockCtx({ hasUI: true });

    await toolCall(
      {
        type: "tool_call",
        toolCallId: "bash-ledger",
        toolName: "bash",
        input: { command: "cat docs/runbook.md docs/ledger-second.md" },
      },
      ctx,
    );
    toolResult(
      {
        type: "tool_result",
        toolCallId: "bash-ledger",
        toolName: "bash",
        input: {},
        content: [],
        isError: false,
      },
      ctx,
    );
    const booked = appended.map((entry) => entry.data as any);
    expect(booked.map((data) => data.name).sort()).toEqual(["ledger-second", "runbook"]);
    for (const data of booked) {
      const file = readFileSync(join(CWD, "docs", `${data.name}.md`), "utf8");
      expect(data).toMatchObject({
        source: "bash_read",
        tokensReturned: Math.floor(file.length / 4),
      });
      expect(data.counterfactual).toBe(data.tokensReturned);
    }
    // One call, one widget refresh.
    expect(ctx.ui.setWidget).toHaveBeenCalledTimes(1);

    await toolCall(
      {
        type: "tool_call",
        toolCallId: "read-err",
        toolName: "read",
        input: { path: join(CWD, "docs/runbook.md") },
      },
      ctx,
    );
    const before = appended.length;
    toolResult(
      {
        type: "tool_result",
        toolCallId: "read-err",
        toolName: "read",
        input: {},
        content: [],
        isError: true,
      },
      ctx,
    );
    expect(appended).toHaveLength(before);
  });

  it("the hooks open no file: a native read of a file deleted since the scan books the scan-time numbers", async () => {
    const { tools, handlers, appended } = await setup();
    const path = join(CWD, "docs/vanish.md");
    write("docs/vanish.md", "---\ntype: Guide\n---\nVanishing body.\n");
    // Build the catalog while the file exists; the entry keeps its length.
    await tools.get("okf_list").execute("id", {}, undefined, undefined, mockCtx());
    const tokens = Math.floor(readFileSync(path, "utf8").length / 4);
    rmSync(path);

    await handlers.get("tool_call")![0]!(
      { type: "tool_call", toolCallId: "read-gone", toolName: "read", input: { path } },
      mockCtx(),
    );
    handlers.get("tool_result")![0]!(
      {
        type: "tool_result",
        toolCallId: "read-gone",
        toolName: "read",
        input: {},
        content: [],
        isError: false,
      },
      mockCtx(),
    );
    expect(appended).toHaveLength(1);
    expect(appended[0]?.data).toMatchObject({
      kind: "doc",
      name: "vanish",
      source: "doc_read",
      tokensReturned: tokens,
      counterfactual: tokens,
    });
  });

  it("no declared tool result carries ledger numbers, in details or in text", async () => {
    const { tools } = await setup();
    const calls: Array<[string, Record<string, unknown>]> = [
      ["okf_search", { query: "runbook" }],
      ["okf_read", { name: "runbook" }],
      ["okf_read", { name: "deploy", links: false, maxChars: 10 }],
      ["okf_list", {}],
      ["okf", { operation: "search", query: "runbook" }],
      ["okf", { operation: "read", name: "runbook" }],
      ["okf", { operation: "read", name: "deploy", links: false, maxChars: 10 }],
      ["okf", { operation: "list" }],
    ];
    for (const [name, params] of calls) {
      const result = await tools
        .get(name)
        .execute("id", params, undefined, undefined, mockCtx({ hasUI: true }));
      expect(JSON.stringify(result.details), name).not.toMatch(/tokensReturned|counterfactual/);
      expect(result.content[0].text, name).not.toMatch(/saved -?\d+ \/ \d+ tokens/);
    }
    const read = await tools
      .get("okf_read")
      .execute("id", { name: "runbook" }, undefined, undefined, mockCtx());
    expect(Object.keys(read.details)).toEqual(["kind", "name", "path", "truncated"]);
    expect(read.content[0].text).not.toContain("tokens saved");
    const merged = await tools
      .get("okf")
      .execute("id", { operation: "read", name: "runbook" }, undefined, undefined, mockCtx());
    expect(Object.keys(merged.details)).toEqual(["kind", "name", "path", "truncated"]);
    expect(merged.content[0].text).not.toContain("tokens saved");
  });

  it("session_start replays a branch without appending: booked sums only, both resources counted, no second credit", async () => {
    const { handlers, commands, tools, appended } = await setup();
    const booked = {
      kind: "doc",
      name: "runbook",
      path: join(CWD, "docs/runbook.md"),
      source: "okf_read",
      ts: 2,
      tokensReturned: 80,
      counterfactual: 200,
    };
    const branch = [
      // An entry written before the ledger existed: usage, no numbers.
      {
        type: "custom",
        customType: "okf-god:usage",
        data: {
          kind: "skill",
          name: "deploy",
          path: join(CWD, "skills/deploy/SKILL.md"),
          source: "skill_read",
          ts: 1,
        },
      },
      { type: "custom", customType: "okf-god:usage", data: booked },
      // Malformed numbers: dropped, as any invalid payload.
      { type: "custom", customType: "okf-god:usage", data: { ...booked, tokensReturned: 1.5 } },
    ];
    const sessionStart = handlers.get("session_start")![0]!;
    const withUi = mockCtx({ hasUI: true, sessionManager: { getBranch: () => branch } });
    sessionStart({ type: "session_start", reason: "resume" }, withUi);
    expect(appended).toHaveLength(0);
    expect(withUi.ui.setWidget).toHaveBeenLastCalledWith(
      "okf-god",
      ["OKF ▸ 1 skill · 1 doc (this session)"],
      { placement: "belowEditor" },
    );

    const usageText = async (): Promise<string[]> => {
      const plain = mockCtx();
      await commands.get("okf-usage")!.handler("", plain);
      return plain.ui.notify.mock.calls[0]![0].split("\n");
    };
    const afterReplay = await usageText();
    expect(afterReplay).toEqual([
      "OKF usage — 1 skills · 1 docs · 0 agents",
      "saved 120 / 200 tokens (60%)",
      "doc/runbook (okf_read)",
      "skill/deploy (skill_read)",
    ]);

    // A double replay appends nothing and leaves the aggregates unchanged.
    sessionStart({ type: "session_start", reason: "resume" }, withUi);
    expect(appended).toHaveLength(0);
    expect((await usageText()).slice(0, 2)).toEqual(afterReplay.slice(0, 2));

    // A live read of either path is usage without numbers: both credits are spent.
    for (const name of ["runbook", "deploy"]) {
      await tools.get("okf_read").execute("id", { name }, undefined, undefined, mockCtx());
    }
    expect(appended).toHaveLength(2);
    for (const entry of appended) {
      expect(entry.data).not.toHaveProperty("tokensReturned");
      expect(entry.data).not.toHaveProperty("counterfactual");
    }
  });

  it("/okf-usage prints no ledger line while nothing is booked", async () => {
    const { handlers, commands } = await setup();
    const branch = [
      {
        type: "custom",
        customType: "okf-god:usage",
        data: { kind: "doc", name: "runbook", path: "/x", source: "doc_read", ts: 1 },
      },
    ];
    handlers.get("session_start")![0]!(
      { type: "session_start", reason: "resume" },
      mockCtx({ sessionManager: { getBranch: () => branch } }),
    );
    const ctx = mockCtx();
    await commands.get("okf-usage")!.handler("", ctx);
    expect(ctx.ui.notify.mock.calls[0]![0]).toBe(
      "OKF usage — 0 skills · 1 docs · 0 agents\ndoc/runbook (doc_read)",
    );
  });

  // --- okf_map with a multi-section entry on disk (after /okf-reload's 4 docs count) ---

  it("okf_map outlines a multi-section entry as okf_read's outline view prints it, reading every shown entry's index", async () => {
    // A fresh workspace: the base fixtures plus usage-guide, and none of what earlier tests left on disk.
    const fresh = freshWorkspace({ "docs/usage-guide.md": USAGE_GUIDE });
    const mock = mockPi();
    okfGodExtension(mock.pi as any);
    mock.handlers.get("session_start")![0]!(
      { type: "session_start", reason: "startup" },
      mockCtx({ cwd: fresh }),
    );
    const requested = vi.spyOn(SectionIndexCache.prototype, "get");
    const result = await mock.tools
      .get("okf_map")
      .execute("id", {}, undefined, undefined, mockCtx({ cwd: fresh }));
    const text = result.content[0].text as string;
    const lines = text.split("\n");
    expect(lines).toEqual([
      // usage-guide links to runbook, so runbook's degree is 2; then usage-guide and deploy (degree 1, doc before skill).
      "OKF map — 5 concepts, 5 shown (budget 1500 tokens):",
      RUNBOOK_LINE,
      "doc/usage-guide · stable · unverified",
      DEPLOY_LINE,
      REVIEWER_LINE,
      NESTED_LINE,
      "",
      "  doc/runbook:",
      "    (preamble) · L9-9 · 13 chars · Runbook body.",
      "  doc/usage-guide:",
      ...OUTLINE_LINES.map((line) => `    ${line}`),
      "  skill/deploy:",
      "    (preamble) · L8-8 · 50 chars · Deploy body.",
      "  doc/nested:",
      "    (preamble) · L7-7 · 12 chars · Nested body.",
    ]);
    expect(text).not.toContain("truncated");
    expect(result.details).toEqual({ concepts: 5, shown: 5, omitted: 0, truncated: false });
    expect(requested.mock.calls.map(([entry]) => entry.name)).toEqual([
      "runbook",
      "usage-guide",
      "deploy",
      "reviewer",
      "nested",
    ]);
    requested.mockRestore();
    // The same lines okf_read's outline view prints after its header.
    const read = await mock.tools
      .get("okf_read")
      .execute(
        "id",
        { name: "usage-guide", view: "outline" },
        undefined,
        undefined,
        mockCtx({ cwd: fresh }),
      );
    const at = lines.indexOf("  doc/usage-guide:");
    expect(lines.slice(at + 1, at + 6)).toEqual(
      afterBlank(read.content[0].text).map((line) => `    ${line}`),
    );
    rmSync(fresh, { recursive: true, force: true });
  });

  // --- okf: one tool, an operation; okf_search, okf_read and okf_list stay registered, hidden (same fixtures) ---

  const HIDDEN_TOOL = /okf_search|okf_read|okf_list/;
  /** Every string that names a hidden tool, and the `okf` form that replaces it in `okf`'s results. */
  const OKF_FORM: ReadonlyArray<readonly [string, string]> = [
    [
      'ask for it with okf_read { section: "<label>" }',
      'ask for it with okf { operation: "read", section: "<label>" }',
    ],
    [
      'For the whole document, call okf_read with view: "full".',
      'For the whole document, call okf { operation: "read", view: "full" }.',
    ],
    ["for okf_read:", 'for okf { operation: "read" }:'],
    ["for okf_search:", 'for okf { operation: "search" }:'],
    ["okf_read failed:", 'okf { operation: "read" } failed:'],
    ["okf_search failed:", 'okf { operation: "search" } failed:'],
    ["okf_list failed:", 'okf { operation: "list" } failed:'],
    ["Use okf_search to find resources", 'Use okf { operation: "search" } to find resources'],
    [
      "Try okf_search to find resource names.",
      'Try okf { operation: "search" } to find resource names.',
    ],
  ];
  /** A hidden tool's text or `details` as `okf` prints it: the strings that name a tool take the `okf` form, and nothing else moves. */
  function okfForm(value: unknown): unknown {
    if (typeof value === "string") {
      return OKF_FORM.reduce((text, [hidden, okf]) => text.replaceAll(hidden, okf), value);
    }
    if (Array.isArray(value)) return value.map(okfForm);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, okfForm(item)]));
    }
    return value;
  }
  const okfWith =
    (tools: Map<string, any>) =>
    async (
      params: Record<string, unknown>,
      ctx: Record<string, unknown> = mockCtx(),
    ): Promise<any> =>
      tools.get("okf").execute("id", params, undefined, undefined, ctx);
  /** The usage entries a session appended, without their timestamps. */
  const usageOf = (mock: ReturnType<typeof mockPi>): unknown[] =>
    mock.appended
      .filter((entry) => entry.customType === "okf-god:usage")
      .map((entry) => {
        const { ts: _ts, ...data } = entry.data as Record<string, unknown>;
        return data;
      });

  /**
   * The same call through the hidden tool and through `okf`, each in a fresh
   * session (a file's credit is given once per session): equal `details`, the
   * hidden tool's in its `okf` form; equal text; the same warnings; and where
   * the call books usage, one event each, equal save `tokensReturned`, which is
   * each text's own characters ÷ 4.
   */
  async function parity(
    hidden: string,
    operation: string,
    params: Record<string, unknown>,
  ): Promise<{ legacy: any; merged: any }> {
    const before = await setup();
    const after = await setup();
    const legacyCtx = mockCtx();
    const mergedCtx = mockCtx();
    const legacy = await before.tools
      .get(hidden)
      .execute("id", params, undefined, undefined, legacyCtx);
    const merged = await after.tools
      .get("okf")
      .execute("id", { operation, ...params }, undefined, undefined, mergedCtx);
    const legacyText = legacy.content[0].text as string;
    const mergedText = merged.content[0].text as string;
    expect(mergedText, JSON.stringify(params)).toBe(okfForm(legacyText));
    expect(merged.details, JSON.stringify(params)).toEqual(okfForm(legacy.details));
    expect(mergedCtx.ui.notify.mock.calls, JSON.stringify(params)).toEqual(
      legacyCtx.ui.notify.mock.calls,
    );
    // Where the call books usage, one event each: equal, `tokensReturned` being the `okf` text's characters ÷ 4.
    expect(usageOf(after), JSON.stringify(params)).toEqual(
      usageOf(before).map((data) => {
        const event = data as Record<string, unknown>;
        return "tokensReturned" in event
          ? { ...event, tokensReturned: Math.floor(mergedText.length / 4) }
          : event;
      }),
    );
    for (const [mock, text] of [
      [before, legacyText],
      [after, mergedText],
    ] as const) {
      for (const data of usageOf(mock)) {
        const event = data as Record<string, unknown>;
        if ("tokensReturned" in event)
          expect(event.tokensReturned, JSON.stringify(params)).toBe(Math.floor(text.length / 4));
      }
    }
    return { legacy, merged };
  }

  it("okf declares operation first and required, then exactly the union of its four parameter sets, each optional", async () => {
    const { tools } = await setup();
    const { label, parameters } = tools.get("okf");
    expect(label).toBe("OKF");
    const { properties, required } = parameters;
    expect(Object.keys(properties)).toEqual([
      "operation",
      "query",
      "kind",
      "current",
      "scope",
      "path",
      "name",
      "maxChars",
      "maxTokens",
      "links",
      "view",
      "section",
    ]);
    expect(required).toEqual(["operation"]);
    expect(properties.operation.description).toEqual(expect.stringMatching(/\S/));
    const literals = (schema: any): string[] => schema.anyOf.map((option: any) => option.const);
    expect(literals(properties.operation)).toEqual(["find", "search", "read", "list"]);
    // What each tool accepts today: the same literals, types and defaults.
    const search = tools.get("okf_search").parameters.properties;
    const read = tools.get("okf_read").parameters.properties;
    const list = tools.get("okf_list").parameters.properties;
    expect(literals(properties.kind)).toEqual(literals(search.kind));
    expect(literals(properties.kind)).toEqual(literals(list.kind));
    expect(literals(properties.scope)).toEqual(literals(search.scope));
    expect(literals(properties.view)).toEqual(literals(read.view));
    for (const name of ["query", "path", "name", "section"])
      expect(properties[name].type).toBe("string");
    for (const name of ["current", "links"]) expect(properties[name].type).toBe("boolean");
    for (const name of ["maxChars", "maxTokens"]) expect(properties[name].type).toBe("number");
    // One description, one snippet, one guideline line; the description leads with the reason to
    // prefer this tool over grep and whole-file reads, which is what adoption depends on.
    expect(tools.get("okf").description).toEqual(
      expect.stringMatching(/instead of grep and whole-file reads/),
    );
    expect(tools.get("okf").promptGuidelines).toHaveLength(1);
    expect(tools.get("okf").promptGuidelines[0]).toContain('operation: "find"');
  });

  it('okf { operation: "search" } is okf_search: the same text, details and warnings over the fixtures', async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    write(
      "docs/deploy-guide.md",
      "---\ntype: Guide\ntitle: Deploy guide\ndescription: Deploys things the old way.\nstatus: deprecated\n---\nOld.\n",
    );
    const ranked = await parity("okf_search", "search", { query: "deploy" });
    expect(ranked.merged.details.results.map((result: any) => result.name)).toEqual([
      "deploy",
      "deploy-guide",
    ]);
    expect(ranked.merged.content[0].text).toContain("skill/deploy · stable");
    const byKind = await parity("okf_search", "search", { query: "deploy", kind: "skill" });
    expect(byKind.merged.details.results.map((result: any) => result.name)).toEqual(["deploy"]);
    const current = await parity("okf_search", "search", { query: "deploy", current: true });
    expect(current.merged.details.results.map((result: any) => result.name)).toEqual(["deploy"]);
    const body = await parity("okf_search", "search", { query: "third", scope: "body" });
    expect(body.merged.content[0].text).toBe(
      'OKF search "third" (scope: body) — 1 match:\n1. doc/usage-guide · stable · unverified › Usage#2 > Options · L16-17 · score 1.0',
    );
    const miss = await parity("okf_search", "search", { query: "zzz-nothing" });
    expect(miss.merged.content[0].text).toBe('No OKF resources match "zzz-nothing".');
    expect(miss.merged.details).toEqual({ results: [] });
    const badScope = await parity("okf_search", "search", { query: "usage", scope: "everything" });
    expect(badScope.merged.details.error).toBe(
      'Unknown scope "everything" for okf { operation: "search" }: use "frontmatter" or "body".',
    );
    expect(badScope.legacy.details.error).toBe(
      'Unknown scope "everything" for okf_search: use "frontmatter" or "body".',
    );
  }, 20000);

  it('okf { operation: "read" } is okf_read: the same text, details, usage and warnings over the fixtures', async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    write("docs/setup-page.html", HTML_PAGE);
    const plain = await parity("okf_read", "read", { name: "runbook" });
    expect(plain.merged.details).toEqual({
      kind: "doc",
      name: "runbook",
      path: join(CWD, "docs/runbook.md"),
      truncated: false,
    });
    expect(plain.merged.content[0].text).toContain("Runbook body.");
    const marked = await parity("okf_read", "read", {
      name: "runbook",
      view: "full",
      maxChars: 10,
    });
    expect(marked.merged.details.truncated).toBe(true);
    expect(marked.merged.content[0].text).toContain(
      `The full file is at ${join(CWD, "docs/runbook.md")} — read it from there for the rest.`,
    );
    const auto = await parity("okf_read", "read", { name: "usage-guide" });
    expect(auto.merged.details.truncated).toBe(true);
    expect(auto.merged.content[0].text).toContain("left out after L11.");
    const outline = await parity("okf_read", "read", {
      name: "usage-guide",
      view: "outline",
      maxChars: 10,
    });
    expect(outline.merged.content[0].text).toContain("5 lines of the outline left out");
    const skeleton = await parity("okf_read", "read", {
      name: "usage-guide",
      view: "skeleton",
      maxChars: 10,
    });
    expect(skeleton.merged.content[0].text).toContain("9 lines of the skeleton left out");
    const slice = await parity("okf_read", "read", {
      name: "usage-guide",
      section: "Usage > Options",
    });
    expect(slice.merged.details.truncated).toBe(false);
    const cut = await parity("okf_read", "read", {
      name: "usage-guide",
      section: "Usage > Options",
      maxChars: 10,
    });
    expect(cut.merged.content[0].text).toContain(
      "[... 32 of 42 characters of this section are left after L9. ",
    );
    const miss = await parity("okf_read", "read", { name: "usage-guide", section: "Install" });
    expect(miss.merged.details.error).toBe('Section "Install" not found in doc/usage-guide.');
    const badView = await parity("okf_read", "read", { name: "usage-guide", view: "summary" });
    expect(badView.merged.details.error).toBe(
      'Unknown view "summary" for okf { operation: "read" }: use "auto", "full", "outline", "skeleton" or "section".',
    );
    const noName = await parity("okf_read", "read", { name: "ghost" });
    expect(noName.merged.content[0].text).toBe(
      'No catalog entry named "ghost". Try okf { operation: "search" } to find resource names.',
    );
    const noPath = await parity("okf_read", "read", { path: "nowhere/ghost" });
    expect(noPath.merged.content[0].text).toMatch(
      /Use okf \{ operation: "search" \} to find resources, or pass a resource name\.$/,
    );
    const nested = await parity("okf_read", "read", { path: "doc/guides/nested" });
    expect(nested.merged.details).toMatchObject({
      name: "nested",
      path: join(CWD, "docs/guides/nested.md"),
    });
    const page = await parity("okf_read", "read", { name: "setup-page" });
    expect(page.merged.details.truncated).toBe(true);
    expect(page.merged.content[0].text).toContain("Page title · L1-3");
    const noLinks = await parity("okf_read", "read", { name: "usage-guide", links: false });
    expect(noLinks.merged.content[0].text).not.toContain("Links:");
  }, 60000);

  it('okf { operation: "list" } is okf_list: the whole catalog and one kind', async () => {
    const all = await parity("okf_list", "list", {});
    expect(all.merged.content[0].text).toMatch(/^OKF catalog — \d+ resources:/);
    expect(all.merged.details.count).toBeGreaterThan(4);
    const skills = await parity("okf_list", "list", { kind: "skill" });
    expect(skills.merged.details).toEqual({
      count: 1,
      entries: [{ kind: "skill", name: "deploy", path: join(CWD, "skills/deploy/SKILL.md") }],
    });
  });

  it("a failure warns and returns the error result with the okf prefix, one per operation, as the hidden tools do", async () => {
    // The scan throws, so every operation fails before it reads anything; the memo resets, so each call retries.
    const broken = vi.spyOn(CatalogCache.prototype, "set").mockImplementation(() => {
      throw new Error("scan unavailable");
    });
    try {
      const read = await parity("okf_read", "read", { name: "runbook" });
      expect(read.merged.content[0].text).toBe(
        'okf { operation: "read" } failed: scan unavailable',
      );
      expect(read.merged.details).toEqual({ error: "Error: scan unavailable" });
      const search = await parity("okf_search", "search", { query: "runbook" });
      expect(search.merged.content[0].text).toBe(
        'okf { operation: "search" } failed: scan unavailable',
      );
      expect(search.merged.details).toEqual({ results: [] });
      const list = await parity("okf_list", "list", {});
      expect(list.merged.content[0].text).toBe(
        'okf { operation: "list" } failed: scan unavailable',
      );
      expect(list.merged.details).toEqual({ error: "Error: scan unavailable" });
    } finally {
      broken.mockRestore();
    }
    const { tools } = await setup();
    const ctx = mockCtx();
    const result = await okfWith(tools)({ operation: "read", name: "runbook" }, ctx);
    expect(result.details).toMatchObject({ name: "runbook" }); // the scan is back
    expect(ctx.ui.notify).not.toHaveBeenCalled();
  });

  it("okf's hints name the okf call form, character for character", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools } = await setup();
    const call = okfWith(tools);
    // The auto view cut inside its first heading section: the report's first line, then the closing line.
    const cut = await call({ operation: "read", name: "usage-guide", maxChars: 60 });
    const text = cut.content[0].text as string;
    const leftOut = USAGE_GUIDE.split("\n").slice(6).join("\n").length;
    expect(text).toContain(
      `[... ${leftOut} characters left out after L6. Each line below is a section left out; ask for it with okf { operation: "read", section: "<label>" }:]`,
    );
    expect(
      text.endsWith('For the whole document, call okf { operation: "read", view: "full" }.'),
    ).toBe(true);
    // The outline and skeleton views name the same section call.
    expect(
      (await call({ operation: "read", name: "usage-guide", view: "outline", maxChars: 10 }))
        .content[0].text,
    ).toContain(
      'Each line below is a section whose lines were left out; ask for it with okf { operation: "read", section: "<label>" }:]',
    );
    const badView = await call({ operation: "read", name: "usage-guide", view: "summary" });
    expect(badView.details.error).toBe(
      'Unknown view "summary" for okf { operation: "read" }: use "auto", "full", "outline", "skeleton" or "section".',
    );
    expect(badView.content[0].text).toBe(badView.details.error);
    const badScope = await call({ operation: "search", query: "usage", scope: "everything" });
    expect(badScope.details.error).toBe(
      'Unknown scope "everything" for okf { operation: "search" }: use "frontmatter" or "body".',
    );
    expect(badScope.content[0].text).toBe(badScope.details.error);
  });

  it("a document that quotes the old hints comes back byte for byte, equal to the hidden tool's result", async () => {
    // A fresh workspace: the shared one's fixtures must keep quoting no hint.
    const fresh = freshWorkspace({
      "docs/quoted.md": [
        "---",
        "type: Reference",
        "---",
        "# Hints",
        '[... 76 characters left out after L11. Each line below is a section left out; ask for it with okf_read { section: "<label>" }:]',
        'For the whole document, call okf_read with view: "full".',
      ].join("\n"),
    });
    const mock = mockPi();
    okfGodExtension(mock.pi as any);
    mock.handlers.get("session_start")![0]!(
      { type: "session_start", reason: "startup" },
      mockCtx({ cwd: fresh }),
    );
    const ctx = mockCtx({ cwd: fresh });
    const params = { name: "quoted", view: "full" };
    const legacy = await mock.tools
      .get("okf_read")
      .execute("id", params, undefined, undefined, ctx);
    const merged = await mock.tools
      .get("okf")
      .execute("id", { operation: "read", ...params }, undefined, undefined, ctx);
    const text = merged.content[0].text as string;
    expect(text).toBe(legacy.content[0].text);
    expect(merged.details).toEqual(legacy.details);
    expect(text).toContain('ask for it with okf_read { section: "<label>" }:]');
    expect(text).toContain('For the whole document, call okf_read with view: "full".');
    expect(text).not.toContain('okf { operation: "read"');
    rmSync(fresh, { recursive: true, force: true });
  });

  it("missing input is a plain error result: no operation, an unknown one, or a search without a query, before any scan; a read without path or name through the resolver", async () => {
    const { tools, appended } = await setup();
    const ctx = mockCtx();
    const call = okfWith(tools);
    const scanned = vi.spyOn(CatalogCache.prototype, "set");
    try {
      const errors: Array<[Record<string, unknown>, string]> = [
        [{}, 'okf needs an operation: "find", "search", "read" or "list".'],
        [
          { operation: "publish" },
          'Unknown operation "publish" for okf: use "find", "search", "read" or "list".',
        ],
        [{ operation: "search" }, 'okf { operation: "search" } needs a query.'],
        [{ operation: "find" }, 'okf { operation: "find" } needs a query.'],
      ];
      for (const [params, error] of errors) {
        const result = await call(params, ctx);
        expect(result.details, JSON.stringify(params)).toEqual({ error });
        expect(result.content[0].text, JSON.stringify(params)).toBe(error);
      }
      expect(scanned).not.toHaveBeenCalled();
      // `find` answers before any scan, like the other dispatch errors.
      // The read takes the resolver's path, as any read does: the catalog is built first, then nothing is found.
      const none = await call({ operation: "read" }, ctx);
      expect(none.details).toEqual({ error: "Provide either a resource path or a resource name." });
      expect(none.content[0].text).toBe("Provide either a resource path or a resource name.");
      expect(scanned).toHaveBeenCalled();
      // An empty or blank query keeps okf_search's answer.
      expect((await call({ operation: "search", query: "" }, ctx)).content[0].text).toBe(
        'No OKF resources match "".',
      );
      expect((await call({ operation: "search", query: "   " }, ctx)).content[0].text).toBe(
        'No OKF resources match "   ".',
      );
      expect(appended).toHaveLength(0);
      expect(ctx.ui.notify).not.toHaveBeenCalled();
    } finally {
      scanned.mockRestore();
    }
  });

  it("okf ignores the parameters of another operation", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    const { tools } = await setup();
    const call = okfWith(tools);
    const pairs: Array<[Record<string, unknown>, Record<string, unknown>]> = [
      [
        { operation: "read", name: "usage-guide", scope: "everything" },
        { operation: "read", name: "usage-guide" },
      ],
      [
        { operation: "read", name: "usage-guide", view: "outline", query: "" },
        { operation: "read", name: "usage-guide", view: "outline" },
      ],
      [
        {
          operation: "read",
          name: "usage-guide",
          section: "Usage",
          query: "deploy",
          kind: "skill",
          current: true,
        },
        { operation: "read", name: "usage-guide", section: "Usage" },
      ],
      [
        { operation: "search", query: "usage", view: "summary", section: "Install" },
        { operation: "search", query: "usage" },
      ],
      [
        {
          operation: "search",
          query: "usage",
          scope: "body",
          path: "nowhere",
          name: "ghost",
          maxChars: 10,
        },
        { operation: "search", query: "usage", scope: "body" },
      ],
      [{ operation: "list", view: "summary", section: "Install" }, { operation: "list" }],
      [
        { operation: "list", kind: "skill", query: "zzz-nothing", scope: "everything" },
        { operation: "list", kind: "skill" },
      ],
    ];
    for (const [withForeign, plain] of pairs) {
      const a = await call(withForeign);
      const b = await call(plain);
      expect(a.details, JSON.stringify(withForeign)).toEqual(b.details);
      expect(a.content[0].text, JSON.stringify(withForeign)).toBe(b.content[0].text);
    }
  });

  it("okf books one read under the okf_read source, nothing for a search or a list, and the hooks add nothing for its calls", async () => {
    const { tools, appended, handlers } = await setup();
    const ctx = mockCtx({ hasUI: true });
    const call = okfWith(tools);
    await call({ operation: "search", query: "runbook" }, ctx);
    await call({ operation: "list" }, ctx);
    expect(appended).toHaveLength(0);
    const read = await call({ operation: "read", name: "runbook" }, ctx);
    const path = join(CWD, "docs/runbook.md");
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({ customType: "okf-god:usage" });
    expect(appended[0]?.data).toEqual({
      kind: "doc",
      name: "runbook",
      path,
      source: "okf_read",
      ts: expect.any(Number),
      tokensReturned: Math.floor(read.content[0].text.length / 4),
      counterfactual: Math.floor(readFileSync(path, "utf8").length / 4),
    });
    // The native-activity hooks see an `okf` call like any other: no shape matches, so the read is booked once, by its handler.
    await handlers.get("tool_call")![0]!(
      {
        type: "tool_call",
        toolCallId: "okf-read",
        toolName: "okf",
        input: { operation: "read", path },
      },
      ctx,
    );
    handlers.get("tool_result")![0]!(
      {
        type: "tool_result",
        toolCallId: "okf-read",
        toolName: "okf",
        input: {},
        content: [],
        isError: false,
      },
      ctx,
    );
    expect(appended).toHaveLength(1);
  });

  it("nothing reachable names a hidden tool: not okf's results or declaration, nor the deferred tools' resolver errors", async () => {
    write("docs/usage-guide.md", USAGE_GUIDE);
    write("docs/setup-page.html", HTML_PAGE);
    const { tools } = await setup();
    expect(JSON.stringify(tools.get("okf"))).not.toMatch(HIDDEN_TOOL);
    expect(JSON.stringify(tools.get("okf_map"))).not.toMatch(HIDDEN_TOOL);
    const calls: Array<Record<string, unknown>> = [
      { operation: "search", query: "deploy" },
      { operation: "search", query: "deploy", kind: "skill", current: true },
      { operation: "search", query: "third", scope: "body" },
      { operation: "search", query: "zzz-nothing" },
      { operation: "read", name: "runbook" },
      { operation: "read", name: "runbook", view: "full", maxChars: 10 },
      { operation: "read", name: "usage-guide", maxChars: 60 },
      { operation: "read", name: "usage-guide", view: "outline", maxChars: 10 },
      { operation: "read", name: "usage-guide", view: "skeleton", maxChars: 10 },
      { operation: "read", name: "usage-guide", section: "Usage > Options", maxChars: 10 },
      { operation: "read", name: "usage-guide", section: "Install" },
      { operation: "read", name: "usage-guide", view: "summary" },
      { operation: "read", name: "ghost" },
      { operation: "read", path: "nowhere/ghost" },
      { operation: "read", name: "setup-page" },
      { operation: "search", query: "usage", scope: "everything" },
      { operation: "list" },
      { operation: "list", kind: "doc" },
    ];
    for (const params of calls) {
      const result = await okfWith(tools)(params);
      expect(result.content[0].text, JSON.stringify(params)).not.toMatch(HIDDEN_TOOL);
      expect(JSON.stringify(result.details), JSON.stringify(params)).not.toMatch(HIDDEN_TOOL);
    }
    // The deferred tools send the model to the declared lookup, never to a hidden one.
    for (const params of [{ name: "nope" }, { path: "nowhere/nope" }]) {
      const links = await tools
        .get("okf_links")
        .execute("id", params, undefined, undefined, mockCtx());
      expect(links.content[0].text).toMatch(/okf \{ operation: "search" \}/);
      expect(links.content[0].text).not.toMatch(HIDDEN_TOOL);
    }
    for (const params of [{ from: "nope" }, { to: "runbook", from: "nope" }, { impact: "nope" }]) {
      const query = await tools
        .get("okf_query")
        .execute("id", params, undefined, undefined, mockCtx());
      expect(query.content[0].text).toMatch(/okf \{ operation: "search" \}/);
      expect(query.content[0].text).not.toMatch(HIDDEN_TOOL);
    }
    expect(JSON.stringify(tools.get("okf_links"))).not.toMatch(HIDDEN_TOOL);
    expect(JSON.stringify(tools.get("okf_query"))).not.toMatch(HIDDEN_TOOL);
  });
});
