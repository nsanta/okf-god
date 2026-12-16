import { describe, expect, it } from "vitest";
import type { CatalogEntry } from "../src/catalog.ts";
import {
  boundText,
  countByKind,
  displayPath,
  outlineHeadings,
  readSummary,
  scopeOf,
  sectionMiss,
  viewOf,
} from "../src/view.ts";

function entry(overrides: Partial<CatalogEntry> = {}): CatalogEntry {
  return {
    kind: "doc",
    name: "runbook",
    description: "A runbook.",
    tags: [],
    path: "/proj/docs/runbook.md",
    ...overrides,
  };
}

describe("view helpers", () => {
  it("resolves the read view and search scope, rejecting unknown strings", () => {
    expect(viewOf(undefined, undefined)).toBe("auto");
    expect(viewOf(undefined, "Usage")).toBe("section");
    expect(viewOf("outline", undefined)).toBe("outline");
    expect(viewOf("nope", undefined)).toBe("invalid");
    expect(scopeOf(undefined)).toBe("frontmatter");
    expect(scopeOf("body")).toBe("body");
    expect(scopeOf("everything")).toBe("invalid");
  });

  it("builds the read summary from frontmatter data and catalog state", () => {
    const summary = readSummary(
      entry({ status: "stable", trustTier: "human-reviewed", staleAfter: undefined }),
      { sources: [{ resource: "a" }, { resource: "b" }] },
      [],
    );
    expect(summary[0]).toBe("# runbook (doc)");
    expect(summary[1]).toBe("type: unknown · status: stable · trust: human-reviewed");
    expect(summary).toContain("sources: 2");
    expect(summary).toContain("stale: no");
  });

  it("marks non-current and stale concepts and names a replacement", () => {
    const summary = readSummary(
      entry({ status: "deprecated", supersededBy: "newer", staleAfter: "2020-01-01T00:00:00Z" }),
      {},
      [entry({ name: "newer", path: "/proj/docs/newer.md" })],
    );
    expect(summary[1]).toContain("(not current)");
    expect(summary).toContain("Replaced by: doc/newer");
    expect(summary.some((line) => line.startsWith("STALE:"))).toBe(true);
  });

  it("extracts up to three ATX headings and displays inside paths relative to cwd", () => {
    expect(outlineHeadings("#### ignored\n## One\n### Two\n## Three\n## Four")).toEqual([
      "One",
      "Two",
      "Three",
    ]);
    expect(displayPath("/proj/docs/a.md", "/proj")).toBe("docs/a.md");
    expect(displayPath("/other/a.md", "/proj")).toBe("/other/a.md");
  });

  it("counts catalog kinds, names missing sections and bounds long command text", () => {
    expect(countByKind([entry(), entry({ kind: "skill" }), entry({ kind: "agent" })])).toEqual({
      skill: 1,
      doc: 1,
      agent: 1,
    });
    expect(sectionMiss(entry(), undefined, { status: "unknown" })).toMatch(/No section given/);
    expect(
      sectionMiss(entry(), "Usage", {
        status: "ambiguous",
        candidates: [{ label: "Usage" } as never, { label: "Usage #2" } as never],
      }),
    ).toMatch(/ambiguous.*Usage, Usage #2/);
    expect(sectionMiss(entry(), "Missing", { status: "unknown" })).toMatch(/not found/);
    expect(boundText("short")).toBe("short");
    expect(boundText("x".repeat(2000))).toMatch(/truncated; full data available/);
  });
});
