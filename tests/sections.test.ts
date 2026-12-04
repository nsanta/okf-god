import { describe, expect, it } from "vitest";
import {
  findSection,
  htmlSections,
  parseSections,
  sectionLabel,
  sliceSection,
  truncate,
  type Section,
} from "../src/sections.ts";

const labels = (sections: Section[]): string[] => sections.map((section) => section.label);
const byLabel = (sections: Section[], label: string): Section => {
  const section = sections.find((candidate) => candidate.label === label);
  if (!section) throw new Error(`no section labelled ${label}`);
  return section;
};

describe("parseSections: nesting and ranges", () => {
  const NESTED = [
    "# Guide",
    "Guide intro.",
    "",
    "## Usage",
    "Use it gently.",
    "",
    "### Options",
    "- a",
    "- b",
    "",
    "## Usage",
    "Second usage.",
    "",
    "# Notes",
    "Fin.",
    "",
  ].join("\n");

  it("nests an H3 under its H2 with a stack walk and ends ranges at the last non-blank line", () => {
    const sections = parseSections(NESTED);
    expect(labels(sections)).toEqual([
      "Guide",
      "Guide > Usage",
      "Guide > Usage > Options",
      "Guide > Usage#2",
      "Notes",
    ]);
    const usage = byLabel(sections, "Guide > Usage");
    const options = byLabel(sections, "Guide > Usage > Options");
    // Both end at `- b` (line 9), the last non-blank line before the second `## Usage`.
    expect(usage.lastLine).toBe(9);
    expect(options.lastLine).toBe(9);
    expect(options.firstLine).toBe(7);
    // Usage's range contains Options' range; Guide covers everything down to Notes.
    expect(usage.firstLine).toBeLessThan(options.firstLine);
    expect(usage.lastLine).toBeGreaterThanOrEqual(options.lastLine);
    const guide = byLabel(sections, "Guide");
    expect([guide.firstLine, guide.lastLine, guide.level]).toEqual([1, 12, 1]);
    expect([usage.level, options.level]).toEqual([2, 3]);
    // Notes ends at `Fin.`, not at the blank line after it.
    const notes = byLabel(sections, "Notes");
    expect([notes.firstLine, notes.lastLine]).toEqual([14, 15]);
    expect(notes.lead).toBe("Fin.");
    expect(usage.lead).toBe("Use it gently.");
  });

  it("counts the characters of the section's lines joined with newlines", () => {
    const sections = parseSections(NESTED);
    for (const section of sections) {
      const slice = NESTED.split("\n").slice(section.firstLine - 1, section.lastLine).join("\n");
      expect(section.chars).toBe(slice.length);
    }
    expect(byLabel(sections, "Guide > Usage > Options").chars).toBe("### Options\n- a\n- b".length);
  });
});

describe("parseSections: preamble and heading-less text", () => {
  it("makes the non-blank lines before the first heading a level-0 preamble with an empty path", () => {
    const sections = parseSections(["Intro line one.", "Intro line two.", "", "# Heading", "Body."].join("\n"));
    expect(sections).toHaveLength(2);
    const preamble = sections[0]!;
    expect(preamble.labelPath).toEqual([]);
    expect(preamble.label).toBe("(preamble)");
    expect([preamble.level, preamble.firstLine, preamble.lastLine]).toEqual([0, 1, 2]);
    expect(preamble.lead).toBe("Intro line one.");
    expect(sections[1]!.label).toBe("Heading");
  });

  it("makes a text without a heading exactly one preamble, to its last non-blank line", () => {
    const sections = parseSections("Only prose.\nMore prose.\n\n\n");
    expect(sections).toHaveLength(1);
    const [preamble] = sections;
    expect(preamble!.labelPath).toEqual([]);
    expect([preamble!.level, preamble!.firstLine, preamble!.lastLine]).toEqual([0, 1, 2]);
    expect(preamble!.chars).toBe("Only prose.\nMore prose.".length);
  });

  it("yields no section for a heading-only or an empty text, and no sections for a non-string", () => {
    expect(parseSections("# Only a heading\n")).toHaveLength(1);
    expect(parseSections("")).toEqual([]);
    expect(parseSections("  \n\n")).toEqual([]);
    expect(parseSections(undefined)).toEqual([]);
    expect(parseSections(42, 3)).toEqual([]);
  });
});

describe("parseSections: ordinals", () => {
  it("appends #2 to a same-text sibling and lets children carry the ordinal", () => {
    const sections = parseSections(
      ["# Guide", "## Usage", "### Options", "# Other", "## Usage", "## Usage", "### Options"].join("\n"),
    );
    expect(labels(sections)).toEqual([
      "Guide",
      "Guide > Usage",
      "Guide > Usage > Options",
      "Other",
      "Other > Usage",
      "Other > Usage#2",
      "Other > Usage#2 > Options",
    ]);
  });

  it("leaves the same text under different parents bare and counts third occurrences", () => {
    const sections = parseSections(
      ["# A", "## Usage", "## Usage", "## Usage", "# B", "## Usage"].join("\n"),
    );
    expect(labels(sections)).toEqual(["A", "A > Usage", "A > Usage#2", "A > Usage#3", "B", "B > Usage"]);
  });
});

describe("parseSections: ATX headings only", () => {
  it("treats setext underlines, seven hashes and an indented hash as prose", () => {
    const text = ["Title", "===", "", "Title two", "---", "", "####### Seven", "", "    # four spaces", "", "# Real"].join("\n");
    const sections = parseSections(text);
    expect(labels(sections)).toEqual(["(preamble)", "Real"]);
    expect(byLabel(sections, "Real").firstLine).toBe(11);
    expect(byLabel(sections, "(preamble)").lastLine).toBe(9);
  });

  it("drops closing hashes from the heading text", () => {
    const sections = parseSections("## Closed ##\nBody.");
    expect(sections[0]!.label).toBe("Closed");
  });

  it("ignores a hash line inside a backtick or a tilde fence, and an unclosed fence runs to the end", () => {
    const fenced = ["```", "# not a heading", "```", "~~~", "# also not a heading", "~~~", "# Real heading", "Body."].join("\n");
    const sections = parseSections(fenced);
    expect(labels(sections)).toEqual(["(preamble)", "Real heading"]);
    expect(sections[0]!.lastLine).toBe(6);
    expect(sections[1]!.firstLine).toBe(7);
    // Nothing after an unclosed fence is a heading: the whole text is one preamble.
    expect(labels(parseSections("```bash\n# not a heading\n# nor this\n"))).toEqual(["(preamble)"]);
  });

  it("accepts up to three leading spaces, a tab after the hashes, a lone ## and a trailing CR", () => {
    const sections = parseSections("   # Spaced\r\n#\tTabbed\r\n##\r\nBody.\r\n");
    expect(labels(sections)).toEqual(["Spaced", "Tabbed", "Tabbed > (untitled)"]);
    expect(sections[2]!.labelPath).toEqual(["Tabbed", "(untitled)"]);
    expect(sections[2]!.lead).toBe("Body.");
  });
});

describe("parseSections: heading text and lead", () => {
  it("keeps a link's text and drops emphasis marks, backticks and HTML tags", () => {
    const sections = parseSections("## See [the guide](x.md) and `code`\nBody.");
    expect(sections[0]!.label).toBe("See the guide and code");
    const rich = parseSections("## **Bold** _it_ <em>now</em> snake_case ![pic](a.png)\nBody.");
    expect(rich[0]!.label).toBe("Bold it now snake_case pic");
  });

  it("names an empty heading (untitled)", () => {
    expect(parseSections("##\nBody.")[0]!.label).toBe("(untitled)");
    expect(parseSections("##   \nBody.")[0]!.label).toBe("(untitled)");
    expect(sectionLabel([])).toBe("(preamble)");
    expect(sectionLabel(["A", "B#2"])).toBe("A > B#2");
  });

  it("collapses and trims heading text, so trailing whitespace cannot change a label or its ordinal", () => {
    const spaced = parseSections("## See  the   guide \t\n## See <b>the</b>  guide\n## ** **\n");
    expect(spaced.map((section) => section.label)).toEqual(["See the guide", "See the guide#2", "(untitled)"]);
    // Two `## Usage ` lines that differ only by invisible whitespace are one text: same ordinal, both reachable.
    const usage = parseSections("## Usage \nFirst.\n## Usage \t\nSecond.\n");
    expect(usage.map((section) => section.label)).toEqual(["Usage", "Usage#2"]);
    expect(findSection(usage, "Usage")).toMatchObject({ status: "found", section: { firstLine: 1 } });
    expect(findSection(usage, "Usage#2")).toMatchObject({ status: "found", section: { firstLine: 3 } });
  });

  it("takes the lead from the first prose line of the section's own text, cut after the first sentence", () => {
    const sections = parseSections(
      "## Usage\nUse it *gently*. See [runbook](./runbook.md) and run `npm ci`. Next sentence.\n",
    );
    expect(sections[0]!.lead).toBe("Use it gently.");
  });

  it("drops list and blockquote markers, skips table rows and reads the lead from the original line", () => {
    const sections = parseSections(
      ["## A", "| col | col |", "|---|---|", "> - Quoted `item` here. More.", "## B", "1. Step one. Step two.", "## C", "| only a table |"].join("\n"),
    );
    expect(byLabel(sections, "A").lead).toBe("Quoted item here.");
    expect(byLabel(sections, "B").lead).toBe("Step one.");
    expect(byLabel(sections, "C").lead).toBe("");
  });

  it("caps a long lead at 120 characters with an ellipsis and leaves a code-only section empty", () => {
    const long = "Word".repeat(60); // 240 chars, no sentence end
    const sections = parseSections(`## Long\n${long}\n## Code\n\`\`\`bash\nls -la\n\`\`\`\n`);
    const lead = byLabel(sections, "Long").lead;
    expect(lead).toHaveLength(120);
    expect(lead.endsWith("…")).toBe(true);
    expect(lead.startsWith("WordWord")).toBe(true);
    expect(byLabel(sections, "Code").lead).toBe("");
  });

  it("does not borrow a child's line as a lead when its own text is blank", () => {
    const sections = parseSections(["## Parent", "", "### Child", "- first option"].join("\n"));
    expect(byLabel(sections, "Parent").lead).toBe("");
    expect(byLabel(sections, "Parent > Child").lead).toBe("first option");
  });
});

describe("parseSections: line offsets", () => {
  it("numbers the first line of the text `firstLine` and the next one after it", () => {
    const text = "# Heading\nBody.\n";
    const sections = parseSections(text, 8);
    expect(sections[0]!.firstLine).toBe(8);
    expect(sections[0]!.lastLine).toBe(9);
    // The slice is cut from the text the index carries, whatever its first line.
    expect(sliceSection({ text, firstLine: 8, sections }, sections[0]!)).toBe("# Heading\nBody.");
    const shifted = "x\n" + text;
    expect(sliceSection({ text: shifted, firstLine: 1, sections: parseSections(shifted) }, parseSections(shifted)[1]!)).toBe("# Heading\nBody.");
  });
});

describe("htmlSections", () => {
  const TEXT = [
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
  const HEADINGS = ["Page title", "Setup", "Usage", "Usage"];

  it("opens a flat level-1 section at each heading line, down to the last non-blank line before the next", () => {
    const sections = htmlSections(TEXT, HEADINGS);
    expect(sections.map((section) => [section.label, section.level, section.firstLine, section.lastLine, section.lead])).toEqual([
      ["Page title", 1, 1, 3, "Intro prose."],
      ["Setup", 1, 5, 7, "Setup prose."],
      ["Usage", 1, 9, 11, "Usage prose."],
      ["Usage#2", 1, 13, 15, "More usage."],
    ]);
    expect(sections[0]!.labelPath).toEqual(["Page title"]);
    expect(sections[3]!.labelPath).toEqual(["Usage#2"]);
    expect(sections[0]!.chars).toBe("Page title\n\nIntro prose.".length);
  });

  it("skips a heading that is no line and never throws", () => {
    // `Missing` is no line: skipped. The lines before `Setup` are a preamble.
    const sections = htmlSections(TEXT, ["Missing", "Setup"]);
    expect(labels(sections)).toEqual(["(preamble)", "Setup"]);
    expect(sections[1]!.firstLine).toBe(5);
    // A third `Usage` finds no later line: skipped too (the text before line 9 is a preamble).
    expect(htmlSections(TEXT, ["Usage", "Usage", "Usage"]).map((section) => section.label)).toEqual(["(preamble)", "Usage", "Usage#2"]);
    expect(htmlSections("", [])).toEqual([]);
    expect(htmlSections(TEXT.replace("Setup\n", "  Setup  \n"), HEADINGS).map((section) => section.firstLine)).toEqual([1, 5, 9, 13]);
  });

  it("makes the lines before the first heading line a preamble", () => {
    const sections = htmlSections(TEXT, ["Setup", "Usage"]);
    expect(labels(sections)).toEqual(["(preamble)", "Setup", "Usage"]);
    expect([sections[0]!.firstLine, sections[0]!.lastLine, sections[0]!.lead]).toEqual([1, 3, "Page title"]);
  });
});

describe("findSection", () => {
  const FLAT = htmlSections(
    "Page title\n\nIntro prose.\n\nSetup\n\nSetup prose.\n\nUsage\n\nUsage prose.\n\nUsage\n\nMore usage.",
    ["Page title", "Setup", "Usage", "Usage"],
  );
  const NESTED = parseSections(["## Usage", "### Options", "- a", "## Usage", "### Options", "- b", "## Install"].join("\n"));

  it("finds a label first, so the first of two same-text headings stays reachable", () => {
    expect(findSection(FLAT, "Usage")).toMatchObject({ status: "found", section: { label: "Usage", firstLine: 9 } });
    expect(findSection(FLAT, "Usage#2")).toMatchObject({ status: "found", section: { label: "Usage#2", firstLine: 13 } });
    expect(findSection(FLAT, " Page title ")).toMatchObject({ status: "found", section: { label: "Page title" } });
    expect(findSection(NESTED, "(preamble)")).toEqual({ status: "unknown" });
  });

  it("reports a text that is no label and matches several sections as ambiguous, naming the candidates", () => {
    expect(findSection(NESTED, "Options")).toEqual({
      status: "ambiguous",
      candidates: [expect.objectContaining({ label: "Usage > Options" }), expect.objectContaining({ label: "Usage#2 > Options" })],
    });
    expect(findSection(NESTED, "Usage#2 > Options")).toMatchObject({ status: "found", section: { label: "Usage#2 > Options" } });
    expect(findSection(NESTED, "Install")).toMatchObject({ status: "found", section: { label: "Install" } });
  });

  it("is exact and case-sensitive, and unknown for a miss or a non-string query", () => {
    expect(findSection(NESTED, "install")).toEqual({ status: "unknown" });
    expect(findSection(NESTED, "Usage ")).toMatchObject({ status: "found", section: { label: "Usage" } });
    expect(findSection(NESTED, "")).toEqual({ status: "unknown" });
    expect(findSection(NESTED, undefined)).toEqual({ status: "unknown" });
  });
});

describe("truncate", () => {
  it("collapses whitespace and cuts to width - 1 characters plus an ellipsis", () => {
    expect(truncate(" a  b\n c ", 10)).toBe("a b c");
    expect(truncate("abcdef", 4)).toBe("abc…");
    expect(truncate("abcdef", 6)).toBe("abcdef");
  });
});
