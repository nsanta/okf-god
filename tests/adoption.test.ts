/**
 * The adoption layer: the two hints that make a session call `okf` at all.
 *
 * Measured on the realistic benchmark fixture: 0 of 51 runs of the okf-god arm
 * called `okf` — the model greps and reads, paying the declarations and getting
 * nothing — so the hints exist to be tested as behaviour, not as prose.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

import okfGodExtension from "../src/index.ts";
import { CatalogCache } from "../src/catalog.ts";

const FIXTURES = mkdtempSync(join(tmpdir(), "okf-adoption-"));
afterAll(() => {
  rmSync(FIXTURES, { recursive: true, force: true });
});

type Handler = (event: any, ctx: any) => unknown;

let counter = 0;

/** A fresh workspace with the given files, and the extension loaded on it. */
function workspace(files: Record<string, string>) {
  counter += 1;
  const cwd = join(FIXTURES, `ws-${counter}`);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(cwd, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(
    join(cwd, ".pi/okf.json"),
    JSON.stringify({ docs: ["docs"], skills: ["skills"], agents: ["agents"] }),
    "utf8",
  );

  const handlers = new Map<string, Handler[]>();
  const pi = {
    registerTool: () => {},
    registerCommand: () => {},
    registerProvider: () => {},
    registerShortcut: () => {},
    registerRenderer: () => {},
    on: (event: string, handler: Handler) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    appendEntry: () => {},
  };
  okfGodExtension(pi as any);
  const ctx = {
    hasUI: false,
    mode: "tui",
    cwd,
    ui: { notify: vi.fn(), setWidget: vi.fn() },
    sessionManager: { getBranch: () => [] },
  };
  handlers.get("session_start")![0]!({ type: "session_start", reason: "startup" }, ctx);
  return {
    cwd,
    ctx,
    handlers,
    /** Fire `before_agent_start` and return what the handler answered. */
    agentStart: async (): Promise<any> =>
      handlers.get("before_agent_start")![0]!({ type: "before_agent_start" }, ctx),
    toolResult: async (event: any): Promise<any> => handlers.get("tool_result")![0]!(event, ctx),
  };
}

const DOC = (
  type = "Service",
  body = "Body text.\n\n## Architecture\n\nDesign.\n\n## SLOs\n\nLatency.\n",
) =>
  `---\ntype: ${type}\ntitle: Ledger\ndescription: The ledger.\ntags: [ledger]\nstatus: stable\n---\n\n# Ledger\n\n${body}`;

const readEvent = (path: string, text: string) => ({
  type: "tool_result",
  toolName: "read",
  isError: false,
  input: { path },
  content: [{ type: "text", text }],
});

describe("the adoption hint at agent start", () => {
  it("names the one-call route once a doc exists, and stays quiet after okf was used", async () => {
    const ws = workspace({ "docs/ledger.md": DOC() });
    const first = await ws.agentStart();
    expect(first.message.customType).toBe("okf-god:hint");
    expect(first.message.display).toBe(false);
    expect(first.message.content).toContain("OKF documentation bundle (docs)");
    expect(first.message.content).toContain('okf { operation: "find"');
    expect(first.message.content).toContain("Prefer these to grep and whole-file reads");

    // A session that used okf is not told to use it.
    const { tools } = { tools: new Map<string, any>() };
    expect(tools.size).toBe(0);
    await ws.toolResult({
      type: "tool_result",
      toolName: "okf",
      isError: false,
      input: {},
      content: [],
    });
    expect(await ws.agentStart()).toBeUndefined();
  });

  it("stays quiet when the workspace has no documentation concept, and never scans the catalog", async () => {
    const ws = workspace({
      "skills/deploy/SKILL.md": "---\nname: deploy\ndescription: Deploys.\n---\nBody.\n",
    });
    const scanned = vi.spyOn(CatalogCache.prototype, "set");
    try {
      expect(await ws.agentStart()).toBeUndefined();
      expect(scanned).not.toHaveBeenCalled();
    } finally {
      scanned.mockRestore();
    }
  });
});

describe("the adoption hint after a native read", () => {
  it("names the section route once, with the document's own headings, without scanning", async () => {
    const ws = workspace({ "docs/ledger.md": DOC() });
    const scanned = vi.spyOn(CatalogCache.prototype, "set");
    try {
      const answer = await ws.toolResult(readEvent("docs/ledger.md", DOC()));
      expect(scanned).not.toHaveBeenCalled();
      const note = answer.content.at(-1).text as string;
      expect(note).toContain("docs/ledger.md is a cataloged Service concept");
      expect(note).toContain('Its sections: "Architecture", "SLOs".');
      expect(note).toContain(
        'okf { operation: "read", path: "docs/ledger.md", section: "<heading>" }',
      );
      expect(note).toContain('okf { operation: "find"');
      // The original result is kept: the note is appended, never a replacement.
      expect(answer.content[0].text).toBe(DOC());

      // Once per session.
      expect(await ws.toolResult(readEvent("docs/ledger.md", DOC()))).toBeUndefined();
    } finally {
      scanned.mockRestore();
    }
  });

  it("says nothing for a file outside every doc root, for a file with no type, or when the result already names okf", async () => {
    const ws = workspace({
      "docs/ledger.md": DOC(),
      "notes/scratch.md": "# Scratch\n\nNo frontmatter.\n",
      "docs/plain.md": "# Plain\n\nNo frontmatter either.\n",
    });
    expect(
      await ws.toolResult(readEvent("notes/scratch.md", "# Scratch\n\nNo frontmatter.\n")),
    ).toBeUndefined();
    expect(
      await ws.toolResult(readEvent("docs/plain.md", "# Plain\n\nNothing.\n")),
    ).toBeUndefined();
    const already = await ws.toolResult(
      readEvent(
        "docs/ledger.md",
        `${DOC()}\n\nAsk for it with okf { operation: "read", section: "SLOs" }.`,
      ),
    );
    expect(already).toBeUndefined();
    // None of those consumed the one-shot note.
    expect((await ws.toolResult(readEvent("docs/ledger.md", DOC()))).content.at(-1).text).toContain(
      "is a cataloged Service concept",
    );
  });

  it("does not fire on a failed read", async () => {
    const ws = workspace({ "docs/ledger.md": DOC() });
    const failed = { ...readEvent("docs/ledger.md", DOC()), isError: true };
    expect(await ws.toolResult(failed)).toBeUndefined();
  });
});

describe("the adoption hint after a grep-style bash call", () => {
  it("names the one-call route when the output touches a doc root, and not for other commands", async () => {
    const ws = workspace({ "docs/ledger.md": DOC() });
    const grep = await ws.toolResult({
      type: "tool_result",
      toolName: "bash",
      isError: false,
      input: { command: 'grep -rn "retry window" docs/' },
      content: [{ type: "text", text: "docs/ledger.md:12: retry window is 24 hours" }],
    });
    const note = grep.content.at(-1).text as string;
    expect(note).toContain('okf { operation: "find", query: "retry window" }');
    expect(note).toContain("instead of the matching lines");

    const other = workspace({ "docs/ledger.md": DOC() });
    expect(
      await other.toolResult({
        type: "tool_result",
        toolName: "bash",
        isError: false,
        input: { command: "ls -la" },
        content: [{ type: "text", text: "docs/ledger.md" }],
      }),
    ).toBeUndefined();
  });
});
