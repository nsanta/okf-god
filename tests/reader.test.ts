import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { MAX_DOC_BYTES } from "../src/limits.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { CatalogEntry } from "../src/catalog.ts";
import { parseFrontmatter } from "../src/frontmatter.ts";
import {
  limitText,
  cutLines,
  cutSection,
  readResource,
  resolveCap,
  SectionIndexCache,
  VIEW_MAX_CHARS,
} from "../src/reader.ts";
import { parseSections, sliceSection } from "../src/sections.ts";

const DIR = mkdtempSync(join(tmpdir(), "okf-reader-"));
afterAll(() => {
  rmSync(DIR, { recursive: true, force: true });
});

function entryAt(fileName: string): CatalogEntry {
  return {
    kind: "doc",
    name: fileName.replace(/\.md$/, ""),
    description: "",
    tags: [],
    path: join(DIR, fileName),
  };
}

describe("readResource", () => {
  it("bends at the read cap for an oversize file and says so", async () => {
    const path = join(DIR, "oversize.md");
    writeFileSync(path, "a".repeat(MAX_DOC_BYTES + 1), "utf8");
    const result = await readResource(entryAt("oversize.md"));
    expect(result.truncated).toBe(true);
    expect(result.rawChars).toBeLessThanOrEqual(MAX_DOC_BYTES);
    expect(result.text).toContain("read limit");
  });

  it("returns the full text without truncation under the limit", async () => {
    const path = join(DIR, "small.md");
    writeFileSync(path, "a".repeat(100), "utf8");
    const result = await readResource(entryAt("small.md"), 1000);
    expect(result.truncated).toBe(false);
    expect(result.text).toBe("a".repeat(100));
    expect(result.totalChars).toBe(100);
  });

  it("truncates at maxChars and appends a marker naming the file path", async () => {
    const path = join(DIR, "large.md");
    writeFileSync(path, "b".repeat(500), "utf8");
    const result = await readResource(entryAt("large.md"), 200);
    expect(result.truncated).toBe(true);
    expect(result.totalChars).toBe(500);
    expect(result.text.startsWith("b".repeat(200))).toBe(true);
    expect(result.text).toContain(path);
    expect(result.text).toMatch(/truncat/i);
  });

  it("falls back to the default maxChars of 20000", async () => {
    const path = join(DIR, "default.md");
    writeFileSync(path, "c".repeat(30000), "utf8");
    const result = await readResource(entryAt("default.md"));
    expect(result.truncated).toBe(true);
    expect(result.totalChars).toBe(30000);
  });

  it("strips a leading frontmatter block that parses and returns that parse as `frontmatter`", async () => {
    const raw = "---\ntype: Guide\n---\nBody line.\n";
    writeFileSync(join(DIR, "block.md"), raw, "utf8");
    const result = await readResource(entryAt("block.md"), 1000);
    expect(result.text).toBe("Body line.\n");
    expect(result.truncated).toBe(false);
    expect(result.totalChars).toBe(11);
    expect(result.frontmatter).toEqual(parseFrontmatter(raw));
  });

  it("returns the parser's body exactly: a blank line after the block stays", async () => {
    writeFileSync(join(DIR, "blank-first.md"), "---\ntype: Guide\n---\n\n# Title\n", "utf8");
    const result = await readResource(entryAt("blank-first.md"), 1000);
    expect(result.text).toBe("\n# Title\n");
    expect(result.totalChars).toBe(9);
  });

  it("applies maxChars to the stripped text, not to the raw file", async () => {
    // The raw file overflows maxChars; its body fits, so it comes back whole.
    const wideBlock = "---\ntitle: " + "t".repeat(300) + "\n---\n" + "b".repeat(100);
    writeFileSync(join(DIR, "wide-block.md"), wideBlock, "utf8");
    const whole = await readResource(entryAt("wide-block.md"), 200);
    expect(whole.truncated).toBe(false);
    expect(whole.text).toBe("b".repeat(100));
    expect(whole.totalChars).toBe(100);

    // A body longer than maxChars is cut at body characters; the marker counts the body.
    const path = join(DIR, "long-body.md");
    writeFileSync(path, "---\ntype: Guide\n---\n" + "b".repeat(500), "utf8");
    const cut = await readResource(entryAt("long-body.md"), 200);
    expect(cut.truncated).toBe(true);
    expect(cut.totalChars).toBe(500);
    expect(cut.text.startsWith("b".repeat(200))).toBe(true);
    expect(cut.text).toContain("truncated 300 of 500 characters");
    expect(cut.text).toContain(path);
    expect(cut.text).not.toContain("type: Guide");
  });

  it("returns a block that does not parse as read: none, unclosed, invalid YAML, non-map root", async () => {
    const cases: Array<[string, string]> = [
      ["no-block.md", "No frontmatter here, just a body.\n"],
      ["unclosed.md", "---\ntype: Guide\nno closing delimiter\n"],
      ["invalid.md", "---\ntype: [unclosed\n---\nBody.\n"],
      ["non-map.md", "---\n- a\n- b\n---\nBody.\n"],
    ];
    for (const [fileName, raw] of cases) {
      writeFileSync(join(DIR, fileName), raw, "utf8");
      const result = await readResource(entryAt(fileName), 1000);
      expect(result.text, fileName).toBe(raw);
      expect(result.truncated, fileName).toBe(false);
      expect(result.totalChars, fileName).toBe(raw.length);
      expect(result.frontmatter?.ok, fileName).toBe(false);
    }
  });

  it("keeps .html entries on the HTML path: no frontmatter parse, no `frontmatter` field", async () => {
    writeFileSync(join(DIR, "page.html"), "<html><body><p>Hi.</p></body></html>", "utf8");
    const result = await readResource(entryAt("page.html"), 1000);
    expect(result.text).toBe("Hi.");
    expect("frontmatter" in result).toBe(false);
  });

  it("reports the whole file's length beside the body count: the stripped body, the readable text", async () => {
    // Characters as decoded, not bytes: the block and the multi-byte characters count once each.
    const raw = "---\ntype: Guide\n---\nCafé 漢字.\n";
    writeFileSync(join(DIR, "raw-length.md"), raw, "utf8");
    const result = await readResource(entryAt("raw-length.md"), 1000);
    expect(result.text).toBe("Café 漢字.\n");
    expect(result.totalChars).toBe("Café 漢字.\n".length);
    expect(result.rawChars).toBe(raw.length);
    expect(Buffer.byteLength(raw, "utf8")).toBeGreaterThan(raw.length);

    const markup = "<html><body><p>Hi.</p></body></html>";
    writeFileSync(join(DIR, "raw-length.html"), markup, "utf8");
    const page = await readResource(entryAt("raw-length.html"), 1000);
    expect(page.totalChars).toBe(3);
    expect(page.rawChars).toBe(markup.length);
  });

  it("keeps rawChars at the whole file when the body is cut", async () => {
    const raw = "---\ntype: Guide\n---\n" + "b".repeat(500);
    writeFileSync(join(DIR, "raw-cut.md"), raw, "utf8");
    const cut = await readResource(entryAt("raw-cut.md"), 200);
    expect(cut.truncated).toBe(true);
    expect(cut.totalChars).toBe(500);
    expect(cut.rawChars).toBe(raw.length);
  });
});

describe("limitText (the full view's cut)", () => {
  it("is a head of maxChars and the marker naming the path, the only cut that does", () => {
    const result = limitText("abcdefghij", join(DIR, "x.md"), 4);
    expect(result.text.startsWith("abcd\n\n[... truncated 6 of 10 characters.")).toBe(true);
    expect(result.text).toContain(join(DIR, "x.md"));
    expect(result.truncated).toBe(true);
    expect(limitText("abc", "p", 4)).toEqual({ text: "abc", truncated: false, totalChars: 3 });
    expect(limitText("abc", "p", 0).text).toBe("abc"); // 0 is not a bound: the default applies
  });
});

describe("resolveCap (one cap in characters per okf_read call)", () => {
  it("defaults to the view's cap: 6000 for auto, 12000 for section, 20000 for the others", () => {
    expect(VIEW_MAX_CHARS).toEqual({
      auto: 6000,
      full: 20000,
      outline: 20000,
      skeleton: 20000,
      section: 12000,
    });
    expect(resolveCap("auto", undefined, undefined)).toBe(6000);
    expect(resolveCap("section", undefined, undefined)).toBe(12000);
    for (const view of ["full", "outline", "skeleton"] as const) {
      expect(resolveCap(view, undefined, undefined), view).toBe(20000);
    }
  });

  it("takes maxChars floored, maxTokens × 4, the smaller of both, and ignores an invalid value", () => {
    expect(resolveCap("auto", 100, undefined)).toBe(100);
    expect(resolveCap("auto", 10.9, undefined)).toBe(10);
    expect(resolveCap("auto", undefined, 1500)).toBe(6000);
    expect(resolveCap("auto", undefined, 2.5)).toBe(10);
    expect(resolveCap("auto", 100, 10)).toBe(40);
    expect(resolveCap("auto", 20, 10)).toBe(20);
    expect(resolveCap("section", 5000, 3000)).toBe(5000);
    for (const invalid of [0, -1, NaN, Infinity, "10", null, undefined]) {
      expect(resolveCap("section", invalid, invalid), String(invalid)).toBe(12000);
      expect(resolveCap("auto", invalid, 10), `auto ${String(invalid)}`).toBe(40);
      expect(resolveCap("full", 50, invalid), `full ${String(invalid)}`).toBe(50);
    }
  });
});

describe("cutLines (the line cut of outline, skeleton and auto)", () => {
  it("keeps the longest prefix of lines whose join with newlines fits the cap, and drops the rest", () => {
    expect(cutLines(["ab", "cd", "ef"], 5)).toEqual(["ab", "cd"]); // "ab\ncd" is 5 characters
    expect(cutLines(["ab", "cd", "ef"], 4)).toEqual(["ab"]);
    expect(cutLines(["ab", "cd", "ef"], 8)).toEqual(["ab", "cd", "ef"]);
    expect(cutLines(["ab", "cd", "ef"], 5000)).toEqual(["ab", "cd", "ef"]);
    // A blank line costs its newline only: "ab\n\ncd" is 6 characters.
    expect(cutLines(["ab", "", "cd"], 6)).toEqual(["ab", "", "cd"]);
    expect(cutLines(["ab", "", "cd"], 5)).toEqual(["ab", ""]);
    expect(cutLines(["ab", "", "cd"], 2)).toEqual(["ab"]);
  });

  it("keeps nothing when the first line is longer than the cap, and nothing from no lines", () => {
    expect(cutLines(["abcdef"], 5)).toEqual([]);
    expect(cutLines(["abcdef", "a"], 5)).toEqual([]);
    expect(cutLines([], 5)).toEqual([]);
  });
});

describe("cutSection (the section view's cut)", () => {
  const SLICE = "### Options\n- first option\n- second option";
  const sectionAt = (firstLine: number) =>
    parseSections(`## Usage\nUse it.\n${SLICE}`, firstLine - 2)[1]!;

  it("returns a slice that fits the cap whole, uncut", () => {
    expect(cutSection(SLICE, sectionAt(9), 42)).toEqual({
      text: SLICE,
      truncated: false,
      totalChars: 42,
    });
    expect(cutSection(SLICE, sectionAt(9), 12000)).toEqual({
      text: SLICE,
      truncated: false,
      totalChars: 42,
    });
  });

  it("cuts a head of the cap and ends with a tail naming what is left, after the section's last line the head reaches", () => {
    const cut = cutSection(SLICE, sectionAt(9), 10);
    expect(cut.text).toBe(
      `### Option\n\n[... 32 of 42 characters of this section are left after L9. ` +
        `Call again with a larger maxTokens or maxChars, or with view: "full".]\n`,
    );
    expect(cut.truncated).toBe(true);
    expect(cut.totalChars).toBe(42);
    // The line the head reaches, wholly or partly: 11 characters end inside L9's heading
    // text, 12 on its newline; 26 are exactly L9 and L10, 27 reach L11's newline.
    expect(cutSection(SLICE, sectionAt(9), 11).text).toContain("are left after L9. ");
    expect(cutSection(SLICE, sectionAt(9), 12).text).toContain("are left after L10. ");
    expect(cutSection(SLICE, sectionAt(9), 26).text).toContain("are left after L10. ");
    expect(cutSection(SLICE, sectionAt(9), 27).text).toContain("are left after L11. ");
    expect(cutSection(SLICE, sectionAt(9), 41).text).toMatch(
      /^### Options\n- first option\n- second optio\n\n\[\.\.\. 1 of 42 characters of this section are left after L11\. /,
    );
  });
});

describe("SectionIndexCache (lazy per-entry section index)", () => {
  const GUIDE = [
    "---",
    "type: Reference",
    "---",
    "Before any heading.",
    "",
    "## Usage",
    "Use it gently. Next.",
    "",
  ].join("\n");
  const labels = (index: { sections: Array<{ label: string }> }): string[] =>
    index.sections.map((section) => section.label);

  it("indexes a markdown file from the body after the block, with the body's first line numbered in the file", async () => {
    const entry = entryAt("guide.md");
    writeFileSync(entry.path, GUIDE, "utf8");
    const index = await new SectionIndexCache().get(entry);
    expect(index.firstLine).toBe(4);
    expect(index.text.startsWith("Before any heading.")).toBe(true);
    expect(labels(index)).toEqual(["(preamble)", "Usage"]);
    // No section touches the block's lines: the preamble is line 4, Usage runs 6–7.
    expect(index.sections.map((section) => [section.firstLine, section.lastLine])).toEqual([
      [4, 4],
      [6, 7],
    ]);
    expect(index.sections[0]!.lead).toBe("Before any heading.");
    expect(sliceSection(index, index.sections[1]!)).toBe("## Usage\nUse it gently. Next.");
    // The one read also supplies the frontmatter the full view summarizes, and the
    // whole file's length for the usage ledger.
    expect(index.data["type"]).toBe("Reference");
    expect(index.rawChars).toBe(GUIDE.length);
  });

  it("numbers a file without a frontmatter block from line 1 and keeps its frontmatter empty", async () => {
    const entry = entryAt("bare.md");
    writeFileSync(entry.path, "# Title\nBody.\n", "utf8");
    const index = await new SectionIndexCache().get(entry);
    expect(index.firstLine).toBe(1);
    expect(labels(index)).toEqual(["Title"]);
    expect(index.data).toEqual({});
  });

  it("returns the same index object for an unchanged file and rebuilds after a rewrite", async () => {
    const entry = entryAt("memo.md");
    writeFileSync(entry.path, GUIDE, "utf8");
    const cache = new SectionIndexCache();
    const first = await cache.get(entry);
    expect(await cache.get(entry)).toBe(first);

    writeFileSync(
      entry.path,
      "---\ntype: Reference\n---\n## Changed\nOnly heading now, and a longer body.\n",
      "utf8",
    );
    const rebuilt = await cache.get(entry);
    expect(rebuilt).not.toBe(first);
    expect(labels(rebuilt)).toEqual(["Changed"]);
    expect(await cache.get(entry)).toBe(rebuilt);
  });

  it("drops every index on clear, so the next call reads again", async () => {
    const entry = entryAt("dropped.md");
    writeFileSync(entry.path, GUIDE, "utf8");
    const cache = new SectionIndexCache();
    const first = await cache.get(entry);
    cache.clear();
    const again = await cache.get(entry);
    expect(again).not.toBe(first);
    expect(again).toEqual(first);
  });

  it("slices an .html entry at the headings of the file it just read, numbered from line 1", async () => {
    const entry = entryAt("page.html");
    writeFileSync(
      entry.path,
      [
        '<!doctype html><html><head><meta name="okf:type" content="Reference"></head><body>',
        "<h1>Page title</h1><p>Intro prose.</p>",
        "<h2>Usage</h2><p>Usage prose.</p>",
        "<h2>Usage</h2><p>More usage.</p>",
        "</body></html>",
      ].join("\n"),
      "utf8",
    );
    const cache = new SectionIndexCache();
    const index = await cache.get(entry);
    expect(index.firstLine).toBe(1);
    expect(labels(index)).toEqual(["Page title", "Usage", "Usage#2"]);
    expect(index.sections.map((section) => [section.firstLine, section.lastLine])).toEqual([
      [1, 3],
      [5, 7],
      [9, 11],
    ]);
    expect(sliceSection(index, index.sections[2]!)).toBe("Usage\n\nMore usage.");
    // No frontmatter for an .html entry, as in the full view, whose reader returns no block
    // for them; the ledger's counterfactual is the raw markup's length.
    expect(index.data).toEqual({});
    expect(index.rawChars).toBe(readFileSync(entry.path, "utf8").length);
    // An edit is seen on the next call: the headings come from the file, never from a stale list.
    writeFileSync(entry.path, "<body><h1>New title</h1><p>Text.</p></body>", "utf8");
    expect(labels(await cache.get(entry))).toEqual(["New title"]);
  });

  it("yields an empty index for a missing file without throwing and caches nothing", async () => {
    const entry = entryAt("vanishing.md");
    const cache = new SectionIndexCache();
    const empty = await cache.get(entry);
    expect(empty.sections).toEqual([]);
    expect(empty.text).toBe("");
    expect(empty.rawChars).toBeUndefined(); // unknown length: a view of it books nothing
    // Nothing was cached: once the file exists the next call reads it.
    writeFileSync(entry.path, GUIDE, "utf8");
    expect(labels(await cache.get(entry))).toEqual(["(preamble)", "Usage"]);
  });
});
