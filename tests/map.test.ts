import { describe, expect, it, vi } from "vitest";
import type { CatalogEntry } from "../src/catalog.ts";
import {
  capped,
  DEFAULT_MAP_MAX_TOKENS,
  describeEntry,
  mapBundle,
  mapCap,
  MAP_OUTLINE_CAP,
  rankForMap,
  sectionLine,
} from "../src/map.ts";
import type { Section } from "../src/sections.ts";
import type { UsageEvent, UsageSource } from "../src/usage.ts";

function entry(partial: Partial<CatalogEntry> & Pick<CatalogEntry, "kind" | "name">): CatalogEntry {
  return {
    description: "",
    tags: [],
    path: `/bundle/${partial.kind}/${partial.name}.md`,
    ...partial,
  };
}

/** A heading section of one line and one character, without a lead unless given. */
function section(label: string, lead = ""): Section {
  return { labelPath: [label], label, level: 1, firstLine: 1, lastLine: 1, chars: 1, lead };
}

const SOURCES: readonly UsageSource[] = [
  "okf_read",
  "skill_read",
  "agent_read",
  "agent_spawn",
  "doc_read",
  "bash_read",
];

function use(path: string, source: UsageSource, ts: number): UsageEvent {
  return { kind: "doc", name: "x", path, source, ts };
}

interface MapOptions {
  events?: UsageEvent[];
  degrees?: Record<string, number>;
  sections?: Record<string, readonly Section[]>;
  maxTokens?: unknown;
}

/** A map over `entries` with no events, degrees or sections unless given; `lookup` records the entries asked for sections. */
async function mapOf(entries: readonly CatalogEntry[], options: MapOptions = {}) {
  const lookup = vi.fn(
    async (entry: CatalogEntry): Promise<readonly Section[]> =>
      options.sections?.[entry.path] ?? [],
  );
  const result = await mapBundle({
    entries,
    events: options.events ?? [],
    degreeOf: (path) => options.degrees?.[path] ?? 0,
    maxTokens: options.maxTokens,
    sectionsOf: lookup,
  });
  return { ...result, lines: result.text.split("\n"), lookup };
}

const concepts = (count: number): CatalogEntry[] =>
  Array.from({ length: count }, (_, index) => entry({ kind: "doc", name: `concept-${index}` }));

const LINE = (kind: string, name: string, uses = 0): string =>
  `${kind}/${name} · stable · unverified${uses > 0 ? ` · used ${uses} ${uses === 1 ? "time" : "times"} this session` : ""}`;

describe("rankForMap", () => {
  const used = entry({ kind: "doc", name: "used", path: "/b/doc/used.md" });
  const gamma = entry({
    kind: "agent",
    name: "gamma",
    path: "/b/agent/gamma.md",
    trustTier: "human-reviewed",
  });
  const delta = entry({
    kind: "doc",
    name: "delta",
    path: "/b/doc/delta.md",
    trustTier: "machine-confirmed",
  });
  const beta = entry({ kind: "doc", name: "beta", path: "/b/doc/beta.md" });
  const retired = entry({
    kind: "doc",
    name: "epsilon",
    path: "/b/doc/epsilon.md",
    status: "deprecated",
  });
  const alphaHtml = entry({ kind: "agent", name: "alpha", path: "/b/agent/alpha.html" });
  const alphaMd = entry({ kind: "agent", name: "alpha", path: "/b/agent/alpha.md" });
  const zeta = entry({ kind: "doc", name: "zeta", path: "/b/doc/zeta.md" });
  const entries = [zeta, alphaMd, retired, beta, delta, gamma, alphaHtml, used];
  const degrees: Record<string, number> = {
    [beta.path]: 3,
    [gamma.path]: 3,
    [delta.path]: 3,
    [retired.path]: 3,
  };
  const degreeOf = (path: string): number => degrees[path] ?? 0;

  it("ranks by the session's events, then link degree, then trust tier, then kind, name and path", () => {
    const ranked = rankForMap(entries, [use(used.path, "okf_read", 1)], degreeOf);
    expect(ranked.map((candidate) => candidate.path)).toEqual([
      "/b/doc/used.md", // one event outranks any degree
      "/b/agent/gamma.md", // degree 3: human-reviewed first
      "/b/doc/delta.md", // then machine-confirmed
      "/b/doc/beta.md", // then unverified, by name
      "/b/doc/epsilon.md", // status is no key: the deprecated concept keeps its place
      "/b/agent/alpha.html", // degree 0: kind agent before doc, then the same name by path
      "/b/agent/alpha.md",
      "/b/doc/zeta.md",
    ]);
    expect(entries[0]).toBe(zeta); // the input is not reordered
  });

  it("counts more events higher, whatever their source", () => {
    const events = [
      use(zeta.path, "doc_read", 1),
      use(zeta.path, "bash_read", 2),
      use(used.path, "okf_read", 3),
    ];
    expect(
      rankForMap(entries, events, degreeOf)
        .slice(0, 2)
        .map((candidate) => candidate.path),
    ).toEqual([zeta.path, used.path]);
  });
});

describe("the map's lines", () => {
  it("is kind/name · status · trust, with stable and unverified for what is absent and the status as written", () => {
    expect(describeEntry(entry({ kind: "skill", name: "deploy" }))).toBe(
      "skill/deploy · stable · unverified",
    );
    expect(
      describeEntry(
        entry({ kind: "doc", name: "runbook", status: "stable", trustTier: "human-reviewed" }),
      ),
    ).toBe("doc/runbook · stable · human-reviewed");
    expect(describeEntry(entry({ kind: "doc", name: "old", status: "deprecated" }))).toBe(
      "doc/old · deprecated · unverified", // no "(not current)" here: only okf_read's summary adds it
    );
  });

  it("ends in used N time[s] this session only for a concept the session used: every source counts, and a path without events ends at the trust tier", async () => {
    const six = entry({ kind: "doc", name: "six", path: "/b/doc/six.md" });
    const once = entry({ kind: "doc", name: "once", path: "/b/doc/once.md" });
    const never = entry({ kind: "doc", name: "never", path: "/b/doc/never.md" });
    const events = SOURCES.map((source, index) => use(six.path, source, index + 1));
    events.push(use(once.path, "agent_spawn", 7));
    const { lines } = await mapOf([never, six, once], { events });
    expect(lines.slice(1)).toEqual([
      "doc/six · stable · unverified · used 6 times this session",
      "doc/once · stable · unverified · used 1 time this session",
      "doc/never · stable · unverified",
    ]);
  });

  it("prints a section's label, range and size, then its lead unless it is empty", () => {
    const bare: Section = {
      labelPath: [],
      label: "(preamble)",
      level: 0,
      firstLine: 9,
      lastLine: 9,
      chars: 13,
      lead: "",
    };
    expect(sectionLine(bare)).toBe("(preamble) · L9-9 · 13 chars");
    expect(sectionLine({ ...bare, lead: "Runbook body." })).toBe(
      "(preamble) · L9-9 · 13 chars · Runbook body.",
    );
  });

  it("caps a list at n lines, then names how many were dropped", () => {
    expect(capped(["a", "b", "c"], 5)).toEqual({ lines: ["a", "b", "c"], dropped: 0 });
    expect(capped(["a", "b", "c"], 2)).toEqual({
      lines: ["a", "b", "… and 1 more section"],
      dropped: 1,
    });
    expect(capped(["a", "b", "c"], 1)).toEqual({
      lines: ["a", "… and 2 more sections"],
      dropped: 2,
    });
  });
});

describe("mapBundle", () => {
  it("is bounded by 1,500 tokens (6,000 characters) and outlines at most 5 section lines per entry by default", () => {
    expect(DEFAULT_MAP_MAX_TOKENS).toBe(1500);
    expect(MAP_OUTLINE_CAP).toBe(5);
  });

  it("names every concept of a 128-concept bundle under the default cap: no line is cut, so the walk reads every shown entry's index", async () => {
    const { text, lines, details, lookup } = await mapOf(concepts(128));
    expect(lines[0]).toBe("OKF map — 128 concepts, 128 shown (budget 1500 tokens):");
    // Equal on every signal, so in code-unit order by name: concept-1 before concept-10 before concept-2.
    const ranked = concepts(128)
      .map((candidate) => candidate.name)
      .sort();
    expect(ranked.slice(0, 4)).toEqual(["concept-0", "concept-1", "concept-10", "concept-100"]);
    expect(lines.slice(1)).toEqual(ranked.map((name) => LINE("doc", name)));
    expect(lines.filter((line) => line.startsWith("truncated:"))).toEqual([]);
    expect(text.length).toBeLessThanOrEqual(6000);
    expect(details).toEqual({ concepts: 128, shown: 128, omitted: 0, truncated: false });
    // An empty index prints no block, so no outline line, and the walk reaches every entry.
    expect(lines.filter((line) => line.startsWith(" "))).toEqual([]);
    expect(lookup).toHaveBeenCalledTimes(128);
  });

  it("keeps whole concept lines and names what it left out at a budget that cuts one: a cut concept line means no outline and no lookup", async () => {
    const { text, lines, details, lookup } = await mapOf(concepts(128), { maxTokens: 1200 });
    expect(lines[0]).toBe("OKF map — 128 concepts, 125 shown (budget 1200 tokens):");
    // Equal on every signal, so in code-unit order by name: concept-1 before concept-10 before concept-2.
    const ranked = concepts(128)
      .map((candidate) => candidate.name)
      .sort();
    expect(lines.slice(1, -2)).toEqual(ranked.slice(0, 125).map((name) => LINE("doc", name)));
    expect(lines.at(-2)).toBe("");
    expect(lines.at(-1)).toBe(
      "truncated: 3 of 128 concepts omitted. Call okf_map with a larger maxTokens for more.",
    );
    expect(details).toEqual({ concepts: 128, shown: 125, omitted: 3, truncated: true });
    expect(details.shown + details.omitted).toBe(128);
    expect(lines.filter((line) => line.startsWith(" "))).toEqual([]);
    expect(text.length).toBeLessThanOrEqual(4800);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("outlines whole blocks of the top entries in rank order, and when the report needs room drops blocks before any concept line", async () => {
    const entries = Array.from({ length: 10 }, (_, index) =>
      entry({ kind: "doc", name: `c${index}` }),
    );
    const sections = Object.fromEntries(
      entries.map((candidate) => [candidate.path, [section("S")]]),
    );
    const { text, lines, details, lookup } = await mapOf(entries, { sections, maxTokens: 150 });
    // c0–c6 are read and their blocks fit the walk; c7 is refused without a read, the rest never asked.
    expect(lookup.mock.calls.map(([candidate]) => candidate.name)).toEqual([
      "c0",
      "c1",
      "c2",
      "c3",
      "c4",
      "c5",
      "c6",
    ]);
    expect(lines.slice(0, 11)).toEqual([
      "OKF map — 10 concepts, 10 shown (budget 150 tokens):",
      ...entries.map((candidate) => LINE("doc", candidate.name)),
    ]);
    // The report does not fit after seven, six or five blocks: four stay, and every concept line with them.
    expect(lines.slice(11)).toEqual([
      "",
      "  doc/c0:",
      "    S · L1-1 · 1 chars",
      "  doc/c1:",
      "    S · L1-1 · 1 chars",
      "  doc/c2:",
      "    S · L1-1 · 1 chars",
      "  doc/c3:",
      "    S · L1-1 · 1 chars",
      "",
      "truncated: all 10 concepts shown; outlines omitted for the last 6 entries. Call okf_map with a larger maxTokens for more.",
    ]);
    expect(text.length).toBeLessThanOrEqual(600);
    expect(details).toEqual({ concepts: 10, shown: 10, omitted: 0, truncated: true });
  });

  it("stops the walk at the first block the remainder cannot hold: that one index is read, no later one, and the report counts from it", async () => {
    const a = entry({ kind: "doc", name: "a" });
    const b = entry({ kind: "doc", name: "b" });
    const c = entry({ kind: "doc", name: "c" });
    const sections = {
      [a.path]: [section("S")],
      [b.path]: ["B1", "B2", "B3", "B4", "B5"].map((label) => section(label)),
      [c.path]: [section("S")],
    };
    const { text, lines, details, lookup } = await mapOf([a, b, c], { sections, maxTokens: 76 });
    expect(lookup.mock.calls.map(([candidate]) => candidate.name)).toEqual(["a", "b"]);
    expect(lines).toEqual([
      "OKF map — 3 concepts, 3 shown (budget 76 tokens):",
      LINE("doc", "a"),
      LINE("doc", "b"),
      LINE("doc", "c"),
      "",
      "  doc/a:",
      "    S · L1-1 · 1 chars",
      "",
      "truncated: all 3 concepts shown; outlines omitted for the last 2 entries. Call okf_map with a larger maxTokens for more.",
    ]);
    expect(text.length).toBeLessThanOrEqual(304);
    expect(details).toEqual({ concepts: 3, shown: 3, omitted: 0, truncated: true });
  });

  it("prints no block for an entry whose index has no sections, and the walk goes on", async () => {
    const a = entry({ kind: "doc", name: "a" });
    const bare = entry({ kind: "doc", name: "b" });
    const c = entry({ kind: "doc", name: "c" });
    const sections = { [a.path]: [section("A")], [c.path]: [section("C")] };
    const { text, details, lookup } = await mapOf([a, bare, c], { sections });
    expect(lookup.mock.calls.map(([candidate]) => candidate.name)).toEqual(["a", "b", "c"]);
    expect(text).toBe(
      [
        "OKF map — 3 concepts, 3 shown (budget 1500 tokens):",
        LINE("doc", "a"),
        LINE("doc", "b"),
        LINE("doc", "c"),
        "",
        "  doc/a:",
        "    A · L1-1 · 1 chars",
        "  doc/c:",
        "    C · L1-1 · 1 chars",
      ].join("\n"),
    );
    expect(details).toEqual({ concepts: 3, shown: 3, omitted: 0, truncated: false });
  });

  it("caps a block at five section lines with a line naming how many more the entry has, which is no budget cut", async () => {
    const long = entry({ kind: "doc", name: "long" });
    const headings = Array.from({ length: 7 }, (_, index) => section(`H${index + 1}`));
    const { text, details } = await mapOf([long], { sections: { [long.path]: headings } });
    expect(text).toBe(
      [
        "OKF map — 1 concept, 1 shown (budget 1500 tokens):",
        LINE("doc", "long"),
        "",
        "  doc/long:",
        ...headings.slice(0, 5).map((heading) => `    ${sectionLine(heading)}`),
        "    … and 2 more sections",
      ].join("\n"),
    );
    expect(details.truncated).toBe(false);
  });

  it("spells the singular for one concept when the walk reads its index and the remainder refuses its block", async () => {
    const long = entry({ kind: "doc", name: "long" });
    const headings = Array.from({ length: 7 }, (_, index) => section(`H${index + 1}`));
    const { lines, details, lookup } = await mapOf([long], {
      sections: { [long.path]: headings },
      maxTokens: 54,
    });
    expect(lines).toEqual([
      "OKF map — 1 concept, 1 shown (budget 54 tokens):",
      "doc/long · stable · unverified",
      "",
      "truncated: all 1 concept shown; outlines omitted for the last 1 entry. Call okf_map with a larger maxTokens for more.",
    ]);
    expect(details).toEqual({ concepts: 1, shown: 1, omitted: 0, truncated: true });
    expect(lookup.mock.calls.map(([candidate]) => candidate.name)).toEqual(["long"]);
  });

  it("prints each block as the shared section-line formatter's output, indented, when everything fits", async () => {
    const a = entry({ kind: "doc", name: "a" });
    const b = entry({ kind: "doc", name: "b" });
    const preamble: Section = {
      labelPath: [],
      label: "(preamble)",
      level: 0,
      firstLine: 9,
      lastLine: 9,
      chars: 13,
      lead: "Runbook body.",
    };
    const options: Section = {
      labelPath: ["Usage", "Options"],
      label: "Usage > Options",
      level: 3,
      firstLine: 9,
      lastLine: 11,
      chars: 42,
      lead: "first option",
    };
    const tail: Section = {
      ...section("Tail"),
      firstLine: 16,
      lastLine: 17,
      chars: 26,
      lead: "third option",
    };
    const { text, lines, details } = await mapOf([a, b], {
      sections: { [a.path]: [preamble, options], [b.path]: [tail] },
    });
    expect(lines).toEqual([
      "OKF map — 2 concepts, 2 shown (budget 1500 tokens):",
      LINE("doc", "a"),
      LINE("doc", "b"),
      "",
      "  doc/a:",
      `    ${sectionLine(preamble)}`,
      `    ${sectionLine(options)}`,
      "  doc/b:",
      `    ${sectionLine(tail)}`,
    ]);
    expect(text).not.toContain("truncated");
    expect(details).toEqual({ concepts: 2, shown: 2, omitted: 0, truncated: false });
  });

  it("returns the header, a blank line and the truncated line alone when the budget holds no concept line, even below their length", async () => {
    const four = await mapOf(concepts(4), { maxTokens: 5 });
    expect(four.text).toBe(
      "OKF map — 4 concepts, 0 shown (budget 5 tokens):\n\ntruncated: 4 of 4 concepts omitted. Call okf_map with a larger maxTokens for more.",
    );
    expect(four.details).toEqual({ concepts: 4, shown: 0, omitted: 4, truncated: true });
    const one = await mapOf(concepts(1), { maxTokens: 1 });
    expect(one.text).toBe(
      "OKF map — 1 concept, 0 shown (budget 1 tokens):\n\ntruncated: 1 of 1 concept omitted. Call okf_map with a larger maxTokens for more.",
    );
    expect(one.lookup).not.toHaveBeenCalled();
  });

  it("falls back to the default for a maxTokens that is not a finite number > 0", async () => {
    for (const value of [undefined, 0, -5, Number.NaN, Number.POSITIVE_INFINITY, "100", null]) {
      expect(mapCap(value), String(value)).toBe(6000);
    }
    expect(mapCap(1500.9)).toBe(6003);
    const entries = concepts(3);
    const fallback = await mapOf(entries, { maxTokens: 0 });
    const standard = await mapOf(entries);
    expect(fallback.text).toBe(standard.text);
    expect(fallback.lines[0]).toBe("OKF map — 3 concepts, 3 shown (budget 1500 tokens):");
  });

  it("never throws on a hand-built entry, and maps an empty catalog to one line", async () => {
    const bare: CatalogEntry = {
      kind: "doc",
      name: "bare",
      description: "",
      tags: [],
      path: "/b/doc/bare.md",
    };
    const { text, details } = await mapOf([bare]); // no status, no trustTier, no degree
    expect(text).toBe(
      "OKF map — 1 concept, 1 shown (budget 1500 tokens):\ndoc/bare · stable · unverified",
    );
    expect(details).toEqual({ concepts: 1, shown: 1, omitted: 0, truncated: false });
    const empty = await mapOf([]);
    expect(empty.text).toBe("The OKF catalog is empty.");
    expect(empty.details).toEqual({ concepts: 0, shown: 0, omitted: 0, truncated: false });
    expect(empty.lookup).not.toHaveBeenCalled();
  });
});
