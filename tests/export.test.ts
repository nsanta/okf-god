import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readBundleMeta } from "../src/bundle.ts";
import { scanCatalog, type CatalogKind } from "../src/catalog.ts";
import { EXPORT_FILE_NAMES, exportGraph, type ExportInput } from "../src/export.ts";
import { buildLinkGraph } from "../src/graph.ts";
import { discoverOntology } from "../src/ontology.ts";
import { loadVocabulary } from "../src/vocabulary.ts";

const FIXTURES = mkdtempSync(join(tmpdir(), "okf-export-"));
afterAll(() => {
  rmSync(FIXTURES, { recursive: true, force: true });
});

function write(relPath: string, content: string): void {
  const full = join(FIXTURES, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
}

async function fixture(): Promise<ExportInput & { root: string }> {
  const root = join(FIXTURES, "docs");
  write(
    "docs/index.md",
    '---\nokf_version: "0.3"\nx-okf-god-base: "https://acme.example/kb/"\n---\n# Index\n',
  );
  write(
    "docs/tables/orders.md",
    '---\ntype: BigQuery Table\ntitle: Orders\nstatus: stable\nsuperseded_by: /tables/orders-v2.md\n---\nFrom [raw](/tables/raw.md "{type: depends_on}").\nSee [notes](./notes.md) and [ghost](./ghost.md).\n',
  );
  write("docs/tables/raw.md", "---\ntype: BigQuery Table\n---\n");
  write("docs/tables/orders-v2.md", "---\ntype: BigQuery Table\ntags: [current]\n---\n");
  write("docs/tables/notes.md", "No type here.\n");
  const roots: Record<CatalogKind, string[]> = { skill: [], doc: [root], agent: [] };
  const entries = await scanCatalog(roots);
  const bundles = [await readBundleMeta(root)].filter((b) => b !== undefined);
  const vocabulary = await loadVocabulary(entries, bundles);
  const graph = await buildLinkGraph(entries, { roots, bundles, vocabulary });
  const ontology = discoverOntology(entries, graph, { bundles, vocabulary });
  return { root, graph, ontology };
}

describe("exportGraph", () => {
  it("names files per format", () => {
    expect(EXPORT_FILE_NAMES["arcadedb"]).toBe("okf-graph.sql");
    expect(EXPORT_FILE_NAMES.jsonld).toBe("okf-graph.jsonld");
  });

  it("json: nodes keyed by OKF Concept ID, edges with carrier and predicate, the ontology alongside", async () => {
    const input = await fixture();
    const json = JSON.parse(exportGraph(input, "json"));
    expect(json.bundles[0]).toMatchObject({ okfVersion: "0.3" });
    const orders = json.nodes.find((n: any) => n.id === "tables/orders");
    expect(orders).toMatchObject({
      kind: "doc",
      name: "orders",
      type: "BigQuery Table",
      title: "Orders",
      status: "stable",
    });
    const depends = json.edges.find((e: any) => e.kind === "depends_on");
    expect(depends).toMatchObject({
      from: "tables/orders",
      to: "tables/raw",
      carrier: "link",
      kindSource: "title",
    });
    const superseded = json.edges.find((e: any) => e.kind === "superseded_by");
    expect(superseded).toMatchObject({
      from: "tables/orders",
      to: "tables/orders-v2",
      carrier: "path-field",
    });
    const broken = json.edges.find((e: any) => e.rawTarget === "./ghost.md");
    expect(broken).toMatchObject({ to: null, broken: true, targetState: "missing" });
    expect(json.ontology.predicates.map((p: any) => p.name)).toContain("depends_on");
    // Deterministic: the same input exports the same text.
    expect(exportGraph(input, "json")).toBe(exportGraph(input, "json"));
  });

  it("mermaid: every node and typed edge, no bounding", async () => {
    const input = await fixture();
    const mermaid = exportGraph(input, "mermaid");
    expect(mermaid).toContain("flowchart LR");
    expect(mermaid).toContain("-- depends_on -->");
    expect(mermaid).toContain("-- superseded_by -->");
    expect(mermaid).toMatch(/n\d+\["orders"\]/);
  });

  it("json-ld: a context with the bundle base and prefixes, nodes with @id and @type, edges as IRIs", async () => {
    const input = await fixture();
    const doc = JSON.parse(exportGraph(input, "jsonld"));
    expect(doc["@context"]["@base"]).toBe("https://acme.example/kb/");
    expect(doc["@context"]["dcterms"]).toBe("http://purl.org/dc/terms/");
    expect(doc["@context"]["depends_on"]).toBe("http://purl.org/dc/terms/requires");
    const orders = doc["@graph"].find(
      (n: any) => n["@id"] === "https://acme.example/kb/tables/orders",
    );
    expect(orders["@type"]).toBe("https://open-knowledge-format.github.io/okf/BigQuery_Table");
    expect(orders["depends_on"]).toEqual({ "@id": "https://acme.example/kb/tables/raw" });
    expect(orders["superseded_by"]).toEqual({ "@id": "https://acme.example/kb/tables/orders-v2" });
    expect(orders["title"]).toBe("Orders");
    const notes = doc["@graph"].find(
      (n: any) => n["@id"] === "https://acme.example/kb/tables/notes",
    );
    expect(notes["@type"]).toBe("https://open-knowledge-format.github.io/okf/Concept");
  });

  it("n-triples: one triple per line, IRIs in angle brackets, literals escaped", async () => {
    const input = await fixture();
    const lines = exportGraph(input, "ntriples")
      .split("\n")
      .filter((line) => line.length > 0);
    expect(lines.length).toBeGreaterThan(5);
    for (const line of lines)
      expect(line).toMatch(/^<[^>]+> <[^>]+> (<[^>]+>|"(.|\\"|\\\\|\\n)*") \.$/);
    expect(lines).toContain(
      "<https://acme.example/kb/tables/orders> <http://purl.org/dc/terms/requires> <https://acme.example/kb/tables/raw> .",
    );
    expect(lines).toContain(
      '<https://acme.example/kb/tables/orders> <https://schema.org/name> "Orders" .',
    );
    expect(
      lines.some((line) =>
        line.includes(
          "<http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://open-knowledge-format.github.io/okf/BigQuery_Table> .",
        ),
      ),
    ).toBe(true);
  });

  it("arcadedb: a deterministic SQL script that builds the projection from scratch", async () => {
    const input = await fixture();
    const sql = exportGraph(input, "arcadedb");
    expect(sql).toContain("CREATE VERTEX TYPE `Concept` IF NOT EXISTS;");
    expect(sql).toContain("CREATE VERTEX TYPE `BigQuery_Table` IF NOT EXISTS EXTENDS `Concept`;");
    expect(sql).toContain("CREATE EDGE TYPE `depends_on` IF NOT EXISTS;");
    // Re-runnable on a fresh or populated database: TRUNCATE every vertex type.
    expect(sql).toContain("TRUNCATE TYPE `Concept` UNSAFE;");
    expect(sql).toContain("TRUNCATE TYPE `BigQuery_Table` UNSAFE;");
    expect(sql).not.toContain("DELETE FROM");
    expect(sql).toContain(
      "CREATE VERTEX `BigQuery_Table` SET id = 'tables/orders', kind = 'doc', name = 'orders'",
    );
    expect(sql).toContain(
      "CREATE EDGE `depends_on` FROM (SELECT FROM `Concept` WHERE id = 'tables/orders') TO (SELECT FROM `Concept` WHERE id = 'tables/raw')",
    );
    expect(sql).toContain("CREATE EDGE `superseded_by`");
    // Broken links are not edges in the projection (they have no target concept).
    expect(sql).not.toContain("ghost.md");
    expect(exportGraph(input, "arcadedb")).toBe(sql);
  });

  it("escapes quotes in SQL literals", async () => {
    const input = await fixture();
    write("docs/quotes.md", '---\ntype: Reference\ntitle: It\'s "quoted"\n---\n');
    const roots: Record<CatalogKind, string[]> = { skill: [], doc: [input.root], agent: [] };
    const entries = await scanCatalog(roots);
    const bundles = [await readBundleMeta(input.root)].filter((b) => b !== undefined);
    const vocabulary = await loadVocabulary(entries, bundles);
    const graph = await buildLinkGraph(entries, { roots, bundles, vocabulary });
    const sql = exportGraph(
      { graph, ontology: discoverOntology(entries, graph, { bundles, vocabulary }) },
      "arcadedb",
    );
    expect(sql).toContain("title = 'It''s \"quoted\"'");
  });

  it("rejects an unknown format", async () => {
    const input = await fixture();
    expect(() => exportGraph(input, "yaml" as never)).toThrow(/Unknown export format/);
  });
});

describe("uniqueConceptIds (ids stay unique across bundle roots)", () => {
  it("keeps plain Concept IDs and prefixes only the colliding ones with their bundle name", async () => {
    const { uniqueConceptIds } = await import("../src/export.ts");
    const e = (path: string, root: string) =>
      ({
        kind: "doc",
        name: path.split("/").pop()!.replace(/\.md$/, ""),
        description: "",
        tags: [],
        path,
        root,
      }) as never;
    const entries = [
      e("/w/docs/notes.md", "/w/docs"),
      e("/w/docs/guide.md", "/w/docs"),
      e("/w/typed/notes.md", "/w/typed"),
      e("/w/typed/decoy.md", "/w/typed"),
    ];
    const ids = [...uniqueConceptIds(entries).values()];
    expect(ids).toEqual(["docs/notes", "guide", "typed/notes", "decoy"]);
    expect(new Set(ids).size).toBe(4);
  });

  it("falls back to the common ancestor when two bundles share a directory name", async () => {
    const { uniqueConceptIds } = await import("../src/export.ts");
    const e = (path: string, root: string) =>
      ({ kind: "doc", name: "x", description: "", tags: [], path, root }) as never;
    const entries = [e("/w/a/docs/x.md", "/w/a/docs"), e("/w/b/docs/x.md", "/w/b/docs")];
    const ids = [...uniqueConceptIds(entries).values()];
    expect(ids).toEqual(["a/docs/x", "b/docs/x"]);
  });
});
