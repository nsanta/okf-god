import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import okfGodExtension from "../src/index.ts";
import { CatalogCache } from "../src/catalog.ts";

// The write-time check: the second step of the `tool_result` handler. Each test
// loads the extension against its own mock host, with a fresh temporary
// workspace as the session's working directory: `.pi/okf.json` names skills,
// docs and agents as roots, each holding one concept.

const CONCEPTS: Record<string, string> = {
  "skills/deploy/SKILL.md":
    "---\nname: deploy\ndescription: Deploys services.\n---\nDeploy body.\n",
  "docs/runbook.md":
    "---\ntype: Playbook\ndescription: Operational runbook.\ngenerated: { by: human:amy, at: 2026-01-01T00:00:00Z }\n---\nRunbook body.\n",
  "agents/reviewer.md": "---\nname: reviewer\ndescription: Reviews changes.\n---\n",
};
/** `type` alone, then a link: no description and no `generated` (two infos), one warning at line 4. */
const X_WITH_BROKEN_LINK = "---\ntype: Guide\n---\nSee [y](./y.md).\n";

const workspaces: string[] = [];
afterAll(() => {
  for (const dir of workspaces) rmSync(dir, { recursive: true, force: true });
});
afterEach(() => {
  vi.restoreAllMocks();
});

function put(dir: string, path: string, content: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content, "utf8");
}

/** A new workspace holding the three concepts, plus `extra` files. */
function workspace(extra: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "okf-write-check-"));
  workspaces.push(dir);
  const files = {
    ...CONCEPTS,
    ".pi/okf.json": JSON.stringify({ skills: ["skills"], docs: ["docs"], agents: ["agents"] }),
    ...extra,
  };
  for (const [path, content] of Object.entries(files)) put(dir, path, content);
  return dir;
}

/** A context without a dialog-capable UI: the check notifies without testing hasUI. */
function ctx(cwd: string) {
  return {
    hasUI: false,
    mode: "tui",
    cwd,
    ui: { notify: vi.fn(), setWidget: vi.fn() },
    sessionManager: { getBranch: () => [] },
  };
}

/** The `tool_result` of one call: pi passes the call's arguments back with the result. */
function result(toolName: string, input: Record<string, unknown>, isError = false) {
  return { type: "tool_result", toolCallId: "call-1", toolName, input, content: [], isError };
}

/** The extension loaded against a mock host, its working directory set the way production sets it. */
function load(cwd: string) {
  const tools = new Map<string, any>();
  const handlers = new Map<string, Array<(event: any, context: any) => any>>();
  const appended = vi.fn();
  const pi = {
    registerTool: (tool: any) => tools.set(tool.name, tool),
    registerCommand: () => {},
    on: (event: string, handler: (event: any, context: any) => any) =>
      handlers.set(event, [...(handlers.get(event) ?? []), handler]),
    appendEntry: appended,
  };
  okfGodExtension(pi as any);
  handlers.get("session_start")![0]!({ type: "session_start", reason: "startup" }, ctx(cwd));
  const toolResult = handlers.get("tool_result")![0]!;
  const list = (context: unknown) =>
    tools.get("okf_list").execute("id", {}, undefined, undefined, context);
  return { toolResult, list, appended };
}

describe("write-time check (the tool_result handler's second step)", () => {
  it("a write of docs/x.md linking a missing y.md is one warning naming the file, the broken link and its line; infos are counted, never listed", async () => {
    const dir = workspace({ "docs/x.md": X_WITH_BROKEN_LINK });
    const { toolResult, appended } = load(dir);
    const context = ctx(dir);

    await toolResult(result("write", { path: "docs/x.md", content: X_WITH_BROKEN_LINK }), context);

    expect(context.ui.notify).toHaveBeenCalledTimes(1);
    expect(context.ui.notify).toHaveBeenCalledWith(
      [
        "docs/x.md: 0 error(s), 1 warning(s), 2 info(s)",
        "- [warning] link-broken (line 4): 1 link(s) do not resolve: ./y.md.",
      ].join("\n"),
      "warning",
    );
    // Nothing reaches the model or the ledger, and no widget is touched.
    expect(appended).not.toHaveBeenCalled();
    expect(context.ui.setWidget).not.toHaveBeenCalled();
  });

  it("a write outside every root notifies nothing; so does a non-cataloged .html under a doc root, or a reserved name", async () => {
    // 99-archive is skipped by the scan, so old.html is under a doc root but not cataloged.
    const dir = workspace({
      "docs/99-archive/old.html": "<html><body>Old page.</body></html>",
      "docs/index.md": "# Index\n",
    });
    const { toolResult } = load(dir);
    const context = ctx(dir);

    for (const path of ["notes/outside.md", "docs/99-archive/old.html", "docs/index.md"]) {
      await toolResult(result("write", { path, content: "No frontmatter." }), context);
    }

    expect(context.ui.notify).not.toHaveBeenCalled();
  });

  it("a failing check is exactly one warning naming the path and the message, and the handler's promise resolves", async () => {
    const dir = workspace({ "docs/x.md": X_WITH_BROKEN_LINK });
    const { toolResult } = load(dir);
    const context = ctx(dir);
    // The scan throws, so the catalog the check asks for fails before anything is read.
    vi.spyOn(CatalogCache.prototype, "set").mockImplementation(() => {
      throw new Error("scan unavailable");
    });

    const settled = toolResult(result("write", { path: "docs/x.md" }), context);

    await expect(settled).resolves.toBeUndefined();
    expect(context.ui.notify).toHaveBeenCalledTimes(1);
    expect(context.ui.notify).toHaveBeenCalledWith(
      "okf-god: could not check docs/x.md: scan unavailable",
      "warning",
    );
  });

  it("an edit of a cataloged doc notifies once, naming the path as displayed", async () => {
    const dir = workspace();
    const { toolResult } = load(dir);
    const context = ctx(dir);

    await toolResult(result("edit", { path: join(dir, "docs", "runbook.md"), edits: [] }), context);

    expect(context.ui.notify).toHaveBeenCalledTimes(1);
    expect(context.ui.notify).toHaveBeenCalledWith("OK: no findings for docs/runbook.md.", "info");
  });

  it("nothing is rescanned: a doc written after the catalog was built is checked from disk, stays out of okf_list, and a link to it is an info", async () => {
    const dir = workspace();
    const { toolResult, list } = load(dir);
    const context = ctx(dir);
    expect((await list(context)).details.count).toBe(3);

    put(
      dir,
      "docs/new.md",
      "---\ntype: Guide\ndescription: New.\ngenerated: { by: pi/test, at: 2026-11-01T00:00:00Z }\n---\nSee [runbook](./runbook.md).\n",
    );
    await toolResult(result("write", { path: "docs/new.md" }), context);
    expect(context.ui.notify).toHaveBeenLastCalledWith("OK: no findings for docs/new.md.", "info");

    // new.md exists but is not a concept yet: a link to it is an info, not a warning.
    put(dir, "docs/x.md", "---\ntype: Guide\n---\nSee [new](./new.md).\n");
    await toolResult(result("write", { path: "docs/x.md" }), context);
    expect(context.ui.notify).toHaveBeenLastCalledWith(
      "docs/x.md: 0 error(s), 0 warning(s), 3 info(s)",
      "info",
    );

    const after = await list(context);
    expect(after.details.count).toBe(3);
    expect(after.details.entries.map((entry: any) => entry.name)).not.toContain("new");
  });

  it("a write of a doc path that failed (isError: true) notifies nothing and requests nothing", async () => {
    const dir = workspace();
    const { toolResult } = load(dir);
    const context = ctx(dir);
    const scanned = vi.spyOn(CatalogCache.prototype, "set");

    await toolResult(result("write", { path: "docs/x.md" }, true), context);

    expect(context.ui.notify).not.toHaveBeenCalled();
    expect(scanned).not.toHaveBeenCalled();
  });

  it("an edit of a cataloged skill and a bash call naming a cataloged doc notify nothing", async () => {
    const dir = workspace();
    const { toolResult } = load(dir);
    const context = ctx(dir);

    await toolResult(result("edit", { path: join(dir, "skills", "deploy", "SKILL.md") }), context);
    const scanned = vi.spyOn(CatalogCache.prototype, "set");
    await toolResult(
      result("bash", { command: `cat ${join(dir, "docs", "runbook.md")}` }),
      context,
    );

    expect(context.ui.notify).not.toHaveBeenCalled();
    // bash is not one of the writers: the catalog is not even requested.
    expect(scanned).not.toHaveBeenCalled();
  });

  it("a clean doc notifies OK at info; a doc with only infos notifies its header line alone, at info", async () => {
    const dir = workspace({
      "docs/fine.md":
        "---\ntype: Guide\ndescription: Fine.\ngenerated: { by: pi/test, at: 2026-11-01T00:00:00Z }\n---\nBody.\n",
      "docs/advice.md": "---\ntype: Guide\ndescription: Advice.\n---\nBody.\n",
    });
    const { toolResult } = load(dir);
    const context = ctx(dir);

    await toolResult(result("write", { path: "docs/fine.md" }), context);
    expect(context.ui.notify).toHaveBeenLastCalledWith("OK: no findings for docs/fine.md.", "info");

    // No `generated`: one info, so the header counts it and nothing follows.
    await toolResult(result("edit", { path: "docs/advice.md" }), context);
    expect(context.ui.notify).toHaveBeenLastCalledWith(
      "docs/advice.md: 0 error(s), 0 warning(s), 1 info(s)",
      "info",
    );
    expect(context.ui.notify).toHaveBeenCalledTimes(2);
  });

  it("an event that is not a successful write or edit with a path notifies nothing and requests nothing", async () => {
    const dir = workspace({ "docs/x.md": X_WITH_BROKEN_LINK });
    const { toolResult } = load(dir);
    const context = ctx(dir);
    const scanned = vi.spyOn(CatalogCache.prototype, "set");

    for (const event of [
      { type: "tool_result" },
      result("write", {}),
      result("edit", { path: "   " }),
      result("read", { path: "docs/x.md" }),
    ]) {
      await expect(toolResult(event, context)).resolves.toBeUndefined();
    }

    expect(context.ui.notify).not.toHaveBeenCalled();
    expect(scanned).not.toHaveBeenCalled();
  });

  it("nothing is requested at load or on session_start; the first successful write with a path requests the catalog", async () => {
    const dir = workspace();
    const scanned = vi.spyOn(CatalogCache.prototype, "set");
    const { toolResult } = load(dir);
    expect(scanned).not.toHaveBeenCalled();

    const context = ctx(dir);
    await toolResult(result("write", { path: "docs/runbook.md" }), context);

    expect(scanned).toHaveBeenCalled();
    expect(context.ui.notify).toHaveBeenCalledTimes(1);
  });
});
