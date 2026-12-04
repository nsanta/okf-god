import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { CatalogEntry } from "../src/catalog.ts";
import { parseFrontmatter } from "../src/frontmatter.ts";
import { limitText, readResource, SectionIndexCache } from "../src/reader.ts";
import { sliceSection } from "../src/sections.ts";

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

describe("limitText", () => {
  it("is the one cut every okf_read view shares: a head of maxChars and the marker naming the path", () => {
    const result = limitText("abcdefghij", join(DIR, "x.md"), 4);
    expect(result.text.startsWith("abcd\n\n[... truncated 6 of 10 characters.")).toBe(true);
    expect(result.text).toContain(join(DIR, "x.md"));
    expect(result.truncated).toBe(true);
    expect(limitText("abc", "p", 4)).toEqual({ text: "abc", truncated: false, totalChars: 3 });
    expect(limitText("abc", "p", 0).text).toBe("abc"); // 0 is not a bound: the default applies
  });
});

describe("SectionIndexCache (lazy per-entry section index)", () => {
  const GUIDE = ["---", "type: Reference", "---", "Before any heading.", "", "## Usage", "Use it gently. Next.", ""].join("\n");
  const labels = (index: { sections: Array<{ label: string }> }): string[] => index.sections.map((section) => section.label);

  it("indexes a markdown file from the body after the block, with the body's first line numbered in the file", async () => {
    const entry = entryAt("guide.md");
    writeFileSync(entry.path, GUIDE, "utf8");
    const index = await new SectionIndexCache().get(entry);
    expect(index.firstLine).toBe(4);
    expect(index.text.startsWith("Before any heading.")).toBe(true);
    expect(labels(index)).toEqual(["(preamble)", "Usage"]);
    // No section touches the block's lines: the preamble is line 4, Usage runs 6–7.
    expect(index.sections.map((section) => [section.firstLine, section.lastLine])).toEqual([[4, 4], [6, 7]]);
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

    writeFileSync(entry.path, "---\ntype: Reference\n---\n## Changed\nOnly heading now, and a longer body.\n", "utf8");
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
        "<!doctype html><html><head><meta name=\"okf:type\" content=\"Reference\"></head><body>",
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
    expect(index.sections.map((section) => [section.firstLine, section.lastLine])).toEqual([[1, 3], [5, 7], [9, 11]]);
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
