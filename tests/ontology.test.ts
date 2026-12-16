import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readBundleMeta } from "../src/bundle.ts";
import { scanCatalog, type CatalogKind } from "../src/catalog.ts";
import { buildLinkGraph, type LinkGraph } from "../src/graph.ts";
import { describeOntology, discoverOntology, type Ontology } from "../src/ontology.ts";
import { defaultVocabulary } from "../src/vocabulary.ts";

const FIXTURES = mkdtempSync(join(tmpdir(), "okf-ontology-"));
afterAll(() => {
  rmSync(FIXTURES, { recursive: true, force: true });
});

function write(relPath: string, content: string): void {
  const full = join(FIXTURES, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
}

async function buildFixture(): Promise<{ root: string; graph: LinkGraph; ontology: Ontology }> {
  const root = join(FIXTURES, "docs");
  write("docs/index.md", '---\nokf_version: "0.3"\ntitle: Acme analytics\n---\n# Index\n');
  write("docs/tables/orders.md", "---\ntype: BigQuery Table\n---\n");
  write(
    "docs/tables/customers.md",
    [
      "---",
      "type: BigQuery Table",
      "relations:",
      "  - { type: references, target: /policies/margin.md }",
      "---",
      'Joined by [orders](/tables/orders.md "joins-with: on customer_id").',
      "",
    ].join("\n"),
  );
  write("docs/tables/raw.md", "---\ntype: BigQuery Table\n---\n");
  // orders depends_on raw (typed title) and links customers (untyped).
  write(
    "docs/tables/orders.md",
    '---\ntype: BigQuery Table\n---\nFrom [raw](/tables/raw.md "{type: depends_on}"). See [customers](/tables/customers.md).\n',
  );
  write(
    "docs/metrics/old.md",
    "---\ntype: Metric\nstatus: deprecated\nsuperseded_by: /metrics/new.md\n---\nOld.\n",
  );
  write("docs/metrics/new.md", "---\ntype: Metric\n---\nNew.\n");
  write("docs/policies/margin.md", "---\ntype: Policy\n---\nPolicy.\n");
  write("docs/lonely.md", "No type, no links.\n");

  const roots: Record<CatalogKind, string[]> = { skill: [], doc: [root], agent: [] };
  const entries = await scanCatalog(roots);
  const bundles = [await readBundleMeta(root)].filter((b) => b !== undefined);
  const graph = await buildLinkGraph(entries, { roots, bundles });
  const ontology = discoverOntology(entries, graph, { bundles });
  return { root, graph, ontology };
}

describe("discoverOntology (emergent ontology)", () => {
  it("counts classes from OKF types, with (unknown) for type-less concepts", async () => {
    const { ontology } = await buildFixture();
    const classes = [...ontology.classes.values()].map((c) => [c.name, c.count]);
    expect(classes).toEqual(
      expect.arrayContaining([
        ["BigQuery Table", 3],
        ["Metric", 2],
        ["Policy", 1],
        ["(unknown)", 1],
      ]),
    );
    expect(ontology.classes.get("BigQuery Table")?.declared).toBe(false);
  });

  it("counts predicates with their carriers and observed from/to types", async () => {
    const { ontology } = await buildFixture();
    const depends = ontology.edgeTypes.get("depends_on")!;
    expect(depends.count).toBe(1);
    expect(depends.carriers).toEqual(["link"]);
    expect(depends.fromTypes).toEqual({ "BigQuery Table": 1 });
    expect(depends.toTypes).toEqual({ "BigQuery Table": 1 });
    expect(depends.description).toContain("needs the target");

    expect(ontology.edgeTypes.get("joins_with")).toMatchObject({
      count: 1,
      carriers: ["link"],
      fromTypes: { "BigQuery Table": 1 },
    });
    expect(ontology.edgeTypes.get("references")).toMatchObject({
      count: 1,
      carriers: ["frontmatter"],
    });
    expect(ontology.edgeTypes.get("superseded_by")).toMatchObject({
      count: 1,
      carriers: ["path-field"],
      fromTypes: { Metric: 1 },
      toTypes: { Metric: 1 },
      declared: false,
    });
    // The one plain link is untyped.
    expect(ontology.untyped).toBe(1);
    // Vocabulary predicates nobody used yet are listed with a zero count.
    expect(ontology.edgeTypes.get("related_to")?.count).toBe(0);
  });

  it("ranks hubs by degree and lists concepts without any edge as orphans", async () => {
    const { ontology } = await buildFixture();
    const hubNames = ontology.hubs.map((hub) => hub.entry.name);
    expect(hubNames.slice(0, 2).sort()).toEqual(["customers", "orders"]);
    // customers: orders → customers (untyped, in) plus references and joins_with (out).
    expect(ontology.hubs.find((hub) => hub.entry.name === "customers")).toMatchObject({
      inDegree: 1,
      outDegree: 2,
    });
    expect(ontology.orphans.map((entry) => entry.name)).toEqual(["lonely"]);
  });

  it("builds the section tree from the directory layout (the only hierarchy, §2)", async () => {
    const { ontology } = await buildFixture();
    const byPath = new Map(ontology.sections.map((section) => [section.path, section]));
    expect(byPath.get("")).toMatchObject({
      concepts: 1,
      subsections: ["metrics", "policies", "tables"],
    });
    expect(byPath.get("tables")?.concepts).toBe(3);
    expect(byPath.get("metrics")?.concepts).toBe(2);
    expect(byPath.get("policies")).toMatchObject({ concepts: 1, subsections: [] });
  });

  it("keeps bundle metadata, stats, and the vocabulary it was discovered against", async () => {
    const { ontology, graph } = await buildFixture();
    expect(ontology.bundles.map((bundle) => bundle.title)).toEqual(["Acme analytics"]);
    expect(ontology.stats).toEqual(graph.graphStats());
    expect(ontology.vocabulary.predicates.get("related_to")?.symmetric).toBe(true);
    expect(ontology.vocabulary.predicates.has("depends_on")).toBe(true);
  });

  it("marks predicates a declared vocabulary contributes", async () => {
    const vocabulary = defaultVocabulary();
    vocabulary.predicates.set("feeds_into", {
      name: "feeds_into",
      description: "Output of this concept flows into the target.",
      source: "declared",
    });
    const { root } = await buildFixture();
    const roots: Record<CatalogKind, string[]> = { skill: [], doc: [root], agent: [] };
    const entries = await scanCatalog(roots);
    const graph = await buildLinkGraph(entries, { roots, vocabulary });
    const ontology = discoverOntology(entries, graph, { vocabulary });
    expect(ontology.edgeTypes.get("feeds_into")).toMatchObject({ declared: true, count: 0 });
    expect(ontology.edgeTypes.get("depends_on")?.declared).toBe(false);
  });

  it("never throws on an empty graph", async () => {
    const graph = await buildLinkGraph([]);
    const ontology = discoverOntology([], graph);
    expect(ontology.classes.size).toBe(0);
    expect(ontology.hubs).toEqual([]);
    expect(describeOntology(ontology)).toContain("0 concepts");
  });
});

describe("describeOntology", () => {
  it("renders a compact overview a model can read before searching", async () => {
    const { ontology } = await buildFixture();
    const text = describeOntology(ontology);
    expect(text).toContain("7 concepts");
    expect(text).toContain('bundle "Acme analytics"');
    expect(text).toContain("Types:");
    expect(text).toMatch(/BigQuery Table \(3\)/);
    expect(text).toContain("Predicates:");
    expect(text).toMatch(/depends_on \(1\).*link.*BigQuery Table → BigQuery Table/);
    expect(text).toMatch(/superseded_by \(1\).*path-field/);
    expect(text).toContain("1 untyped link");
    expect(text).toContain("Hubs:");
    expect(text).toContain("customers");
    expect(text).toContain("Orphans:");
    expect(text).toContain("lonely");
    expect(text).toContain("Sections:");
  });

  it("describes one class or one predicate on request", async () => {
    const { ontology } = await buildFixture();
    const predicate = describeOntology(ontology, { type: "depends_on" });
    expect(predicate).toContain("depends_on");
    expect(predicate).toContain("needs the target");
    expect(predicate).toContain("uri: http://purl.org/dc/terms/requires");
    const klass = describeOntology(ontology, { type: "Metric" });
    expect(klass).toContain("Metric (2)");
    expect(klass).toContain("new");
    const missing = describeOntology(ontology, { type: "nope" });
    expect(missing).toMatch(/Unknown type or predicate "nope"/);
  });
});
