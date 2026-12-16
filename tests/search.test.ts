import { describe, expect, it } from "vitest";
import type { CatalogEntry } from "../src/catalog.ts";
import { searchEntries, type SectionMap } from "../src/search.ts";
import { htmlSections, parseSections, type Section } from "../src/sections.ts";

function entry(partial: Partial<CatalogEntry> & Pick<CatalogEntry, "kind" | "name">): CatalogEntry {
  return {
    description: "",
    tags: [],
    path: `/tmp/${partial.kind}/${partial.name}.md`,
    ...partial,
  };
}

describe("searchEntries", () => {
  const entries: CatalogEntry[] = [
    entry({
      kind: "skill",
      name: "build-runner",
      title: "Build Runner",
      description: "Runs builds.",
      tags: ["ci", "alpha"],
    }),
    entry({
      kind: "doc",
      name: "alpha-guide",
      title: "Guide",
      description: "Documents alpha usage.",
      tags: [],
    }),
    entry({
      kind: "agent",
      name: "reviewer",
      title: "Reviewer",
      description: "Reviews code.",
      tags: ["quality"],
    }),
    entry({
      kind: "skill",
      name: "test-helper",
      title: "Test Helper",
      description: "Helps with tests.",
      tags: ["vitest"],
    }),
  ];

  it("ranks tag matches (x3) above name matches (x2.5)", () => {
    const matches = searchEntries(entries, "alpha");
    expect(matches.length).toBe(2);
    expect(matches[0]?.entry.name).toBe("build-runner");
    expect(matches[0]!.score).toBeGreaterThan(matches[1]!.score);
  });

  it("sums per-token and per-field scores", () => {
    const matches = searchEntries(entries, "test");
    const helper = matches.find((match) => match.entry.name === "test-helper");
    const vitest = matches.find((match) => match.entry.name === "test-helper");
    expect(helper).toBeDefined();
    // "test" hits name (2.5) and description (1); "vitest" token would hit tag only.
    expect(helper!.score).toBeCloseTo(3.5, 5);
    void vitest;
  });

  it("filters by kind", () => {
    const matches = searchEntries(entries, "alpha", { kind: "doc" });
    expect(matches).toHaveLength(1);
    expect(matches[0]?.entry.kind).toBe("doc");
  });

  it("caps results at 8 by default", () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      entry({ kind: "doc", name: `wide-${index}`, description: "shared needle here", tags: [] }),
    );
    expect(searchEntries(many, "shared needle")).toHaveLength(8);
  });

  it("returns nothing for a zero-token query", () => {
    expect(searchEntries(entries, "")).toEqual([]);
    expect(searchEntries(entries, "   ")).toEqual([]);
    expect(searchEntries(entries, "!!!...---")).toEqual([]);
  });
});

// --- the body scope: an entry's sections as data, the way okf_search's `scope: "body"` passes them ---

describe("searchEntries: body scope", () => {
  // Lines 4–14 of a file whose three frontmatter lines precede them: pi's `read` numbering.
  const OPS_GUIDE_BODY = [
    "## Setup",
    "Install the CLI first.",
    "",
    "### Rollback steps",
    "To roll back, redeploy the previous artifact tag.",
    "",
    "## Troubleshooting",
    "Rollback fails when the cache is warm.",
    "",
    "## Setup",
    "Re-run the installer to repair a broken cache.",
  ].join("\n");
  const opsGuide = entry({
    kind: "doc",
    name: "ops-guide",
    title: "Guide",
    description: "General notes.",
  });
  const sections = parseSections(OPS_GUIDE_BODY, 4);
  const [, rollback, troubleshooting, setup2] = sections;
  /** Search `entries` with `given` sections per entry (ops-guide's by default). */
  const body = (
    query: string,
    entries: CatalogEntry[] = [opsGuide],
    given: SectionMap = new Map([[opsGuide, sections]]),
    opts: { kind?: CatalogEntry["kind"] } = {},
  ) => searchEntries(entries, query, { sections: given, ...opts });

  it("finds a word that occurs only in a section's first sentence, and names that section with its lines", () => {
    expect(searchEntries([opsGuide], "artifact")).toEqual([]);
    const [match] = body("artifact");
    expect(match?.score).toBe(1);
    // The section the parser gives it: the parser's own object, with its label path and lines.
    expect(match?.section).toBe(rollback);
    expect(match?.section).toMatchObject({
      labelPath: ["Setup", "Rollback steps"],
      label: "Setup > Rollback steps",
      firstLine: 7,
      lastLine: 8,
    });
  });

  it("scores a heading word ×2 as the maximum over sections, not a sum, and a heading word repeated in the lead ×3", () => {
    // "rollback" is in the Rollback steps heading (×2) and in Troubleshooting's first
    // sentence (×1): the best section counts, so 2, not 3, and the heading is named.
    const repeated = body("rollback")[0];
    expect(repeated?.score).toBe(2);
    expect(repeated?.section).toBe(rollback);
    // "roll" prefix-matches the same heading (×2) and that section's own "roll back" (×1).
    const both = body("roll")[0];
    expect(both?.score).toBe(3);
    expect(both?.section).toBe(rollback);
  });

  it("adds the section score to the metadata score, and leaves a metadata-only match without a section", () => {
    const metadata = body("guide")[0];
    expect(metadata?.score).toBe(2.5);
    expect(metadata).not.toHaveProperty("section");
    const both = body("guide artifact")[0];
    expect(both?.score).toBe(3.5);
    expect(both?.section).toBe(rollback);
  });

  it("names the first section in document order among equal scores, keeps an ordinal it never matches, and scores an entry without sections as before", () => {
    // "cache" is in Troubleshooting's first sentence and in Setup#2's: equal scores, the first wins.
    const cache = body("cache")[0];
    expect(cache?.score).toBe(1);
    expect(cache?.section).toBe(troubleshooting);
    expect(cache?.section).toMatchObject({ firstLine: 10, lastLine: 11 });
    // The second Setup heading carries its ordinal in the label, which is matched on "setup" alone.
    const installer = body("installer")[0];
    expect(installer?.score).toBe(1);
    expect(installer?.section).toBe(setup2);
    expect(installer?.section?.label).toBe("Setup#2");
    expect(body("2")).toEqual([]);
    // An entry absent from the map, or mapped to no sections, keeps its metadata score.
    for (const none of [new Map(), new Map([[opsGuide, [] as Section[]]])]) {
      const match = body("guide", [opsGuide], none)[0];
      expect(match?.score).toBe(2.5);
      expect(match).not.toHaveProperty("section");
    }
  });

  it("keeps pool order on equal totals, filters by kind, and returns nothing for a query with no tokens", () => {
    const prose = entry({ kind: "doc", name: "prose", description: "artifact here" });
    const names = (matches: { entry: CatalogEntry }[]) => matches.map((match) => match.entry.name);
    // A description hit and a section hit both score 1: the pool order decides.
    expect(names(body("artifact", [prose, opsGuide]))).toEqual(["prose", "ops-guide"]);
    expect(names(body("artifact", [opsGuide, prose]))).toEqual(["ops-guide", "prose"]);
    expect(body("artifact", [prose, opsGuide], undefined, { kind: "skill" })).toEqual([]);
    expect(body("artifact", [prose, opsGuide], undefined, { kind: "doc" })).toHaveLength(2);
    expect(body("")).toEqual([]);
    expect(body("!!!...---")).toEqual([]);
  });

  it("scores OKF-HTML sections from the slicer: a heading ×2 beside the catalog's ×1, a lead ×1, ordinals kept", () => {
    // The reader's readable text of a page whose h1–h3 are Page title, Setup, Usage, Usage.
    const PAGE_TEXT = [
      "Page title",
      "",
      "Intro prose.",
      "",
      "Setup",
      "",
      "Setup prose.",
      "",
      "Usage",
      "",
      "Usage prose.",
      "",
      "Usage",
      "",
      "More usage.",
    ].join("\n");
    const setupPage = entry({
      kind: "doc",
      name: "setup-page",
      headings: ["Page title", "Setup", "Usage", "Usage"],
    });
    const page = (query: string) =>
      body(
        query,
        [setupPage],
        new Map([[setupPage, htmlSections(PAGE_TEXT, setupPage.headings)]]),
      )[0];

    // "title" is in a heading the catalog retains: ×1 alone, ×3 with the section's own heading.
    expect(searchEntries([setupPage], "title")[0]?.score).toBe(1);
    expect(page("title")?.score).toBe(3);
    expect(page("title")?.section).toMatchObject({
      label: "Page title",
      firstLine: 1,
      lastLine: 3,
    });
    // "setup" is in the name (×2.5, which suppresses the heading's exact word) and in the Setup section twice.
    expect(searchEntries([setupPage], "setup")[0]?.score).toBe(2.5);
    expect(page("setup")?.score).toBe(5.5);
    expect(page("setup")?.section).toMatchObject({ label: "Setup", firstLine: 5, lastLine: 7 });
    // "more" is only in the second Usage section's first sentence: invisible by default, found under its ordinal.
    expect(searchEntries([setupPage], "more")).toEqual([]);
    expect(page("more")?.score).toBe(1);
    expect(page("more")?.section).toMatchObject({
      labelPath: ["Usage#2"],
      label: "Usage#2",
      firstLine: 13,
      lastLine: 15,
    });
  });

  it("scores the preamble by its lead alone and names it `(preamble)`", () => {
    const plainNotes = entry({ kind: "doc", name: "plain-notes" });
    const sections = parseSections("Before any heading.\n\n## Usage\nUse it gently.\n", 4);
    const match = body("before", [plainNotes], new Map([[plainNotes, sections]]))[0];
    expect(match?.score).toBe(1);
    expect(match?.section).toMatchObject({
      labelPath: [],
      label: "(preamble)",
      firstLine: 4,
      lastLine: 4,
    });
  });
});
