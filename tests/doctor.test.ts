import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readBundleMetaAll } from "../src/bundle.ts";
import { scanCatalog, type CatalogEntry, type CatalogKind } from "../src/catalog.ts";
import {
  describeDoctor,
  doctorBundle,
  DOCTOR_ITEM_CAP,
  DOCTOR_SECTIONS,
  type DoctorReport,
  type DoctorSection,
} from "../src/doctor.ts";
import { buildLinkGraph, LinkGraph } from "../src/graph.ts";
import {
  describeDiagnostics,
  diagnose,
  discoverOntology,
  type Diagnostic,
} from "../src/ontology.ts";
import { defaultVocabulary, loadVocabulary, type Vocabulary } from "../src/vocabulary.ts";

const FIXTURES = mkdtempSync(join(tmpdir(), "okf-doctor-"));
afterAll(() => {
  rmSync(FIXTURES, { recursive: true, force: true });
});

function write(relPath: string, content: string): void {
  const full = join(FIXTURES, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
}

/** A hand-built vocabulary holding only the named starter predicates (none: an empty vocabulary). */
function vocabularyOf(...names: string[]): Vocabulary {
  const starter = defaultVocabulary();
  return {
    predicates: new Map(names.map((name) => [name, starter.predicates.get(name)!])),
    prefixes: new Map(),
    classes: new Map(),
    diagnostics: [],
  };
}

/** A bundle under `name`, built the way a session builds it: the vocabulary from its schema concepts unless one is given. */
async function build(
  name: string,
  opts: { roots?: CatalogKind[]; vocabulary?: Vocabulary; now?: Date } = {},
) {
  const base = join(FIXTURES, name);
  const roots: Record<CatalogKind, string[]> = {
    skill: opts.roots?.includes("skill") ? [join(base, "skills")] : [],
    doc: [join(base, "docs")],
    agent: opts.roots?.includes("agent") ? [join(base, "agents")] : [],
  };
  const entries = await scanCatalog(roots);
  const bundles = await readBundleMetaAll([...roots.skill, ...roots.doc, ...roots.agent]);
  const vocabulary = opts.vocabulary ?? (await loadVocabulary(entries, bundles));
  const graph = await buildLinkGraph(entries, { roots, bundles, vocabulary });
  const ontology = discoverOntology(entries, graph, { bundles, vocabulary });
  const report = doctorBundle(graph, ontology, { now: opts.now });
  return { entries, graph, ontology, vocabulary, report };
}

const display = (entries: readonly CatalogEntry[]): string[] =>
  entries.map((entry) => `${entry.kind}/${entry.name}`);

/** The count line of each section as the whole view and the section view print it. */
const TITLE: Record<DoctorSection, string> = {
  "untyped-pairs": "Untyped pairs",
  "missing-types": "Missing types",
  undescribed: "Undescribed schema concepts",
  "unused-predicates": "Unused predicates",
  "undeclared-observed": "Undeclared predicates in use",
  "direction-violations": "Direction violations",
  "declaration-problems": "Declaration problems",
  orphans: "Orphans",
  "broken-links": "Broken links",
  stale: "Stale concepts",
};

const HINT = "declare an Edge Type for this pair, or type the links";

describe("doctorBundle (what the bundle asserts but does not declare)", () => {
  it("groups untyped links by source type → target type with example edges, and the counts sum to the ontology's untyped count", async () => {
    write("pairs/docs/a.md", "---\ntype: Service\n---\nSee [t](/t.md).\n");
    write("pairs/docs/b.md", "---\ntype: Service\n---\nSee [t](/t.md) and [n](./n.md).\n");
    write("pairs/docs/t.md", "---\ntype: Table\n---\n");
    write("pairs/docs/n.md", "---\ntitle: No type\n---\n");
    write("pairs/docs/c.md", "---\ntype: Service\n---\nSee [ghost](./ghost.md).\n");
    write(
      "pairs/docs/d.md",
      "---\ntype: Job\n---\nSee [t](/t.md), [t](/t.md), [t](/t.md) and [t](/t.md).\n",
    );
    const { report, ontology } = await build("pairs");
    expect(report["untyped-pairs"]).toEqual([
      // Four edges keep the first three as examples.
      {
        from: "Job",
        to: "Table",
        count: 4,
        examples: ["doc/d → doc/t", "doc/d → doc/t", "doc/d → doc/t"],
      },
      // A type-less target and a broken one share the (unknown) side; a broken example names the raw target and its state.
      {
        from: "Service",
        to: "(unknown)",
        count: 2,
        examples: ["doc/b → doc/n", "doc/c → ./ghost.md (missing)"],
      },
      // Two concepts linking the same target with plain links: one pair, both examples (the tie on count breaks on `to`).
      { from: "Service", to: "Table", count: 2, examples: ["doc/a → doc/t", "doc/b → doc/t"] },
    ]);
    expect(ontology.untyped).toBe(8);
    expect(report["untyped-pairs"].reduce((sum, pair) => sum + pair.count, 0)).toBe(
      ontology.untyped,
    );
  });

  it("lists every predicate no edge carries, starter or bundle-declared, and marks a declared one", async () => {
    write(
      "unused/docs/ontology/owns.md",
      "---\ntype: Edge Type\ndescription: Owns the target.\n---\n",
    );
    write("unused/docs/a.md", '---\ntype: Service\n---\nSee [b](/b.md "{type: depends_on}").\n');
    write("unused/docs/b.md", "---\ntype: Table\n---\n");
    const { report, vocabulary } = await build("unused");
    const unused = report["unused-predicates"].map((predicate) => predicate.name);
    expect(unused).toEqual(expect.arrayContaining(["owns", "references", "related_to"]));
    expect(unused).not.toContain("depends_on"); // in use
    // Vocabulary order: every definition the vocabulary holds, less the one an edge carries.
    expect(report["unused-predicates"]).toEqual(
      [...vocabulary.predicates.values()].filter((predicate) => predicate.name !== "depends_on"),
    );
    const lines = describeDoctor(report, "unused-predicates").split("\n");
    expect(lines[0]).toBe("Unused predicates (17)"); // 16 starter + the declared one
    expect(lines.at(-1)).toBe("- owns [declared]"); // vocabulary order: the declared predicate comes last
    expect(lines).toContain("- references"); // no marker for a starter predicate
  });

  it("lists the schema concepts without a description of their own, and only those", async () => {
    write("bare/docs/ontology/table.md", "---\ntype: Class\n---\n");
    // The vocabulary fills in a fallback description; the doctor reads the concept's own.
    write("bare/docs/ontology/owns.md", "---\ntype: Edge Type\nfrom: [Job]\n---\n");
    write(
      "bare/docs/ontology/described.md",
      "---\ntype: Edge Type\ndescription: Owns the target.\n---\n",
    );
    write("bare/docs/plain.md", "---\ntype: Reference\n---\n"); // not a schema concept
    write("bare/docs/blank.md", '---\ntype: Class\ndescription: "   "\n---\n'); // blank
    const { report, vocabulary } = await build("bare");
    expect(display(report.undescribed).sort()).toEqual(["doc/blank", "doc/owns", "doc/table"]);
    expect(vocabulary.predicates.get("owns")?.description).toBe("Declared by doc/owns.");
    const lines = describeDoctor(report, "undescribed").split("\n");
    expect(lines[0]).toBe("Undescribed schema concepts (3)");
    expect(lines.slice(1).sort()).toEqual([
      "- doc/blank (Class)",
      "- doc/owns (Edge Type)",
      "- doc/table (Class)",
    ]);
  });

  it("keeps missing types and orphans to documentation concepts: a type-less skill or agent is neither", async () => {
    write("kinds/docs/typed.md", "---\ntype: Guide\n---\n");
    write("kinds/docs/untyped.md", "---\ntitle: No type\n---\n");
    write("kinds/skills/deploy/SKILL.md", "---\nname: deploy\ndescription: Deploys.\n---\n");
    write("kinds/agents/reviewer.md", "---\nname: reviewer\ndescription: Reviews.\n---\n");
    const { report, ontology, entries } = await build("kinds", { roots: ["skill", "agent"] });
    expect(display(report["missing-types"])).toEqual(["doc/untyped"]);
    expect(report["missing-types"]).toEqual(
      entries.filter((entry) => entry.kind === "doc" && !entry.okfType),
    );
    expect(display(report.orphans).sort()).toEqual(["doc/typed", "doc/untyped"]);
    expect(report.orphans).toEqual(ontology.orphans.filter((entry) => entry.kind === "doc"));
    expect(display(ontology.orphans).sort()).toEqual([
      "agent/reviewer",
      "doc/typed",
      "doc/untyped",
      "skill/deploy",
    ]);
    expect(describeDoctor(report, "missing-types")).toBe(
      "Missing types (1, docs only)\n- doc/untyped",
    );
    expect(describeDoctor(report, "orphans").split("\n")[0]).toBe("Orphans (2, docs only)");
  });

  it("lists a concept as stale at or after its stale_after, and a malformed one whatever now is", async () => {
    write("stale/docs/passed.md", "---\ntype: Reference\nstale_after: 2026-01-01T00:00:00Z\n---\n");
    write("stale/docs/future.md", "---\ntype: Reference\nstale_after: 2999-01-01T00:00:00Z\n---\n");
    write("stale/docs/broken.md", "---\ntype: Reference\nstale_after: next quarter\n---\n");
    write("stale/docs/none.md", "---\ntype: Reference\n---\n");
    const staleAt = async (now: Date): Promise<string[]> =>
      (await build("stale", { now })).report.stale
        .map(({ entry, state }) => `${entry.name}:${state}`)
        .sort();
    expect(await staleAt(new Date("2025-06-01T00:00:00Z"))).toEqual(["broken:malformed"]);
    expect(await staleAt(new Date("2026-01-01T00:00:00Z"))).toEqual([
      "broken:malformed",
      "passed:stale",
    ]);
    expect(await staleAt(new Date("2027-06-01T00:00:00Z"))).toEqual([
      "broken:malformed",
      "passed:stale",
    ]);
    const { report } = await build("stale", { now: new Date("2027-06-01T00:00:00Z") });
    // A passed value is a timestamp; a malformed one is arbitrary text and needs a delimiter.
    expect(describeDoctor(report, "stale")).toBe(
      [
        "Stale concepts (2)",
        '- doc/broken · stale_after "next quarter" is malformed',
        "- doc/passed · stale_after 2026-01-01T00:00:00Z has passed",
      ].join("\n"),
    );
  });

  it("splits broken links into missing targets and files that are not concepts, each as source → raw target", async () => {
    write("broken/docs/index.md", '---\nokf_version: "0.3"\n---\n# Index\n'); // reserved: never a concept
    write("broken/README.md", "# outside every scan root\n");
    write(
      "broken/docs/a.md",
      "---\ntype: Reference\n---\nSee [ghost](./ghost.md), [home](./index.md) and [readme](../README.md).\n",
    );
    const { report, graph } = await build("broken");
    expect(report["broken-links"]).toEqual([
      { source: "doc/a", rawTarget: "./ghost.md", state: "missing" },
      { source: "doc/a", rawTarget: "./index.md", state: "non-concept" },
      { source: "doc/a", rawTarget: "../README.md", state: "non-concept" },
    ]);
    expect(report["broken-links"].map((link) => link.rawTarget)).toEqual(
      graph
        .edges()
        .filter((edge) => edge.broken)
        .map((edge) => edge.rawTarget),
    );
    expect(report.stats.broken).toBe(3);
    expect(describeDoctor(report, "broken-links")).toBe(
      [
        "Broken links (3: 1 missing, 2 not a concept)",
        "- doc/a → ./ghost.md (missing)",
        "- doc/a → ./index.md (non-concept)",
        "- doc/a → ../README.md (non-concept)",
      ].join("\n"),
    );
  });

  it("splits diagnose's list by code into three sections, each in diagnose's order, and together the whole list", async () => {
    write(
      "diag/docs/ontology/owns.md",
      "---\ntype: Edge Type\ndescription: Owns the target.\nfrom: [Job]\nto: [Table]\ninverse_of: ghost\n---\n",
    );
    write("diag/docs/ontology/twin.md", "---\ntype: Edge Type\npredicate: owns\n---\n"); // declared twice
    // feeds_into: carried by an edge, declared by nothing. owns: declared, but a Service is no Job.
    write(
      "diag/docs/a.md",
      '---\ntype: Service\n---\nSee [b](/b.md "{type: feeds_into}") and [c](/c.md "owns: nightly").\n',
    );
    write("diag/docs/b.md", "---\ntype: Table\n---\n");
    write("diag/docs/c.md", "---\ntype: Table\n---\n");
    const { report, ontology, vocabulary } = await build("diag");
    const diagnostics = diagnose({ vocabulary, ontology });
    expect([...new Set(diagnostics.map((diagnostic) => diagnostic.code))].sort()).toEqual([
      "direction-violation",
      "duplicate-declaration",
      "inverse-unknown",
      "unknown-predicate",
    ]);
    expect(report["undeclared-observed"]).toEqual(
      diagnostics.filter((d) => d.code === "unknown-predicate"),
    );
    expect(report["direction-violations"]).toEqual(
      diagnostics.filter((d) => d.code === "direction-violation"),
    );
    expect(report["declaration-problems"]).toEqual(
      diagnostics.filter((d) => d.code === "duplicate-declaration" || d.code === "inverse-unknown"),
    );
    const keyed = (items: Diagnostic[]): string[] =>
      items.map((d) => `${d.code}: ${d.message}`).sort();
    expect(
      keyed([
        ...report["undeclared-observed"],
        ...report["direction-violations"],
        ...report["declaration-problems"],
      ]),
    ).toEqual(keyed(diagnostics)); // nothing dropped, added or reworded
    // Each section prints its own count and the same lines /okf-types --check shows.
    expect(describeDoctor(report, "direction-violations")).toBe(
      [
        "Direction violations (1)",
        `- [direction-violation] ${diagnostics.find((d) => d.code === "direction-violation")!.message}`,
      ].join("\n"),
    );
    expect(describeDoctor(report, "declaration-problems").split("\n")[0]).toBe(
      "Declaration problems (2)",
    );
    expect(describeDoctor(report, "undeclared-observed").split("\n")[0]).toBe(
      "Undeclared predicates in use (1)",
    );
    const whole = describeDoctor(report);
    for (const line of describeDiagnostics(diagnostics).split("\n").slice(1))
      expect(whole).toContain(line);
  });

  it("prints nothing to report on a clean bundle, and an empty section is its count line alone", async () => {
    write("clean/docs/a.md", '---\ntype: Service\n---\nSee [b](/b.md "{type: depends_on}").\n');
    write("clean/docs/b.md", "---\ntype: Table\n---\n");
    // A clean bundle needs a vocabulary whose every predicate an edge carries: the starter
    // set always has unused ones, and an empty vocabulary cannot be clean (the typed edge
    // becomes an undeclared predicate).
    const { report } = await build("clean", { vocabulary: vocabularyOf("depends_on") });
    expect(DOCTOR_SECTIONS.filter((section) => report[section].length > 0)).toEqual([]);
    expect(describeDoctor(report)).toBe("OKF doctor: nothing to report (2 concepts, 1 edge).");
    expect(describeDoctor(report, "stale")).toBe("Stale concepts (0)");
    // A section that is not one of DOCTOR_SECTIONS renders the whole view.
    expect(describeDoctor(report, "nope" as DoctorSection)).toBe(describeDoctor(report));
    const empty = await build("clean", { vocabulary: vocabularyOf() });
    expect(describeDoctor(empty.report)).toContain("Undeclared predicates in use (1)");
    expect(describeDoctor(empty.report)).not.toContain("nothing to report");
  });

  it("prints one section alone, its count line and every item, with no other section's title", async () => {
    write("view/docs/a.md", "---\ntype: Service\n---\nSee [t](/t.md).\n");
    write("view/docs/t.md", "---\ntype: Table\n---\n");
    write("view/docs/loose.md", "---\ntitle: No type\n---\n");
    const { report } = await build("view");
    expect(describeDoctor(report, "untyped-pairs")).toBe(
      `Untyped pairs (1 pair, 1 link)\n- Service → Table (1) · doc/a → doc/t — ${HINT}`,
    );
    for (const section of DOCTOR_SECTIONS.filter((name) => name !== "untyped-pairs")) {
      expect(describeDoctor(report, "untyped-pairs")).not.toContain(TITLE[section]);
    }
    // The whole view: the header, then every section's count line, at 0 too.
    const whole = describeDoctor(report).split("\n");
    expect(whole[0]).toBe("OKF doctor — 3 concepts, 1 edge");
    expect(
      whole.filter((line) => DOCTOR_SECTIONS.some((section) => line.startsWith(TITLE[section]))),
    ).toEqual([
      "Untyped pairs (1 pair, 1 link)",
      "Missing types (1, docs only)",
      "Undescribed schema concepts (0)",
      "Unused predicates (17)",
      "Undeclared predicates in use (0)",
      "Direction violations (0)",
      "Declaration problems (0)",
      "Orphans (1, docs only)",
      "Broken links (0: 0 missing, 0 not a concept)",
      "Stale concepts (0)",
    ]);
  });

  it("caps the whole view at five items per section and names the section view that has the rest", async () => {
    for (const name of ["a", "b", "c", "d", "e", "f"])
      write(`cap/docs/${name}.md`, "---\ntitle: No type\n---\n");
    const { report } = await build("cap");
    const section = describeDoctor(report, "missing-types").split("\n");
    expect(section).toHaveLength(1 + DOCTOR_ITEM_CAP + 1); // the count line and all six items
    expect(section[0]).toBe("Missing types (6, docs only)");
    const whole = describeDoctor(report).split("\n");
    const start = whole.indexOf(section[0]!) + 1;
    expect(whole.slice(start, start + DOCTOR_ITEM_CAP)).toEqual(
      section.slice(1, 1 + DOCTOR_ITEM_CAP),
    );
    expect(whole[start + DOCTOR_ITEM_CAP]).toBe("… and 1 more (/okf-doctor missing-types)");
    expect(whole[start + DOCTOR_ITEM_CAP + 1]).toBe("Undescribed schema concepts (0)");
    expect(whole[start - 2]).toBe("Untyped pairs (0 pairs, 0 links)"); // the section before, with nothing to list
    expect(whole[0]).toBe("OKF doctor — 6 concepts, 0 edges");
  });

  it("never throws on an empty graph, an empty vocabulary or a hand-built entry", async () => {
    const vocabulary = vocabularyOf();
    const graph = await buildLinkGraph([], { vocabulary });
    const ontology = discoverOntology([], graph, { vocabulary });
    const report: DoctorReport = doctorBundle(graph, ontology);
    expect(report).toMatchObject({
      stats: { nodes: 0, edges: 0, broken: 0 },
      stale: [],
      "broken-links": [],
    });
    expect(describeDoctor(report)).toBe("OKF doctor: nothing to report (0 concepts, 0 edges).");

    // Hand-built, with no file: one without a type, one Class whose description is absent
    // at runtime, neither with a stale_after. Listed, and nothing is thrown.
    const bare: CatalogEntry = {
      kind: "doc",
      name: "bare",
      description: "",
      tags: [],
      path: join(FIXTURES, "nowhere", "bare.md"),
    };
    const klass: CatalogEntry = {
      kind: "doc",
      name: "klass",
      description: "",
      okfType: "Class",
      tags: [],
      path: join(FIXTURES, "nowhere", "klass.md"),
    };
    Reflect.deleteProperty(klass, "description");
    const handBuilt = new LinkGraph();
    await handBuilt.rebuild([bare, klass], { vocabulary });
    const handOntology = discoverOntology([bare, klass], handBuilt, { vocabulary });
    const handReport = doctorBundle(handBuilt, handOntology);
    expect(display(handReport["missing-types"])).toEqual(["doc/bare"]);
    expect(describeDoctor(handReport, "undescribed")).toBe(
      "Undescribed schema concepts (1)\n- doc/klass (Class)",
    );
    expect(handReport.stale).toEqual([]);
    expect(describeDoctor(handReport, "missing-types")).toBe(
      "Missing types (1, docs only)\n- doc/bare",
    );
  });
});
