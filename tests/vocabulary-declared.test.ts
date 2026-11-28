import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readBundleMeta } from "../src/bundle.ts";
import { scanCatalog, type CatalogKind } from "../src/catalog.ts";
import { buildLinkGraph } from "../src/graph.ts";
import { diagnose, discoverOntology } from "../src/ontology.ts";
import {
  defaultVocabulary,
  expandCurie,
  isKnownPredicate,
  loadVocabulary,
  normalizePredicate,
} from "../src/vocabulary.ts";

const FIXTURES = mkdtempSync(join(tmpdir(), "okf-declared-"));
afterAll(() => {
  rmSync(FIXTURES, { recursive: true, force: true });
});

function write(relPath: string, content: string): void {
  const full = join(FIXTURES, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
}

async function build(name: string) {
  const root = join(FIXTURES, name);
  const roots: Record<CatalogKind, string[]> = { skill: [], doc: [root], agent: [] };
  const entries = await scanCatalog(roots);
  const bundles = [await readBundleMeta(root)].filter((b) => b !== undefined);
  const vocabulary = await loadVocabulary(entries, bundles);
  const graph = await buildLinkGraph(entries, { roots, bundles, vocabulary });
  const ontology = discoverOntology(entries, graph, { bundles, vocabulary });
  return { root, entries, graph, ontology, vocabulary };
}

describe("loadVocabulary (declared vocabulary: schema concepts and bundle prefixes)", () => {
  it("reads Edge Type and Class concepts plus x- prefixes and base from the root index.md", async () => {
    write(
      "declared/docs/index.md",
      [
        "---",
        'okf_version: "0.3"',
        "x-okf-god-prefixes:",
        "  ex: \"https://example.org/ontology#\"",
        'x-okf-god-base: "https://acme.example/knowledge/"',
        "---",
        "# Index",
      ].join("\n"),
    );
    write(
      "declared/docs/ontology/feeds-into.md",
      [
        "---",
        "type: Edge Type",
        "title: Feeds into",
        "description: Output of this concept flows into the target.",
        "from: [Service, Job]",
        "to: [Table, Topic]",
        "inverse_of: fed_by",
        "uri: ex:feedsInto",
        "---",
        "Free prose for people.",
      ].join("\n"),
    );
    write(
      "declared/docs/ontology/bigquery-table.md",
      "---\ntype: Class\ntitle: BigQuery Table\ndescription: One table in BigQuery.\nuri: ex:BigQueryTable\n---\n",
    );
    // A service uses the declared predicate through a token: title and a flat key.
    write(
      "declared/docs/ingestion.md",
      "---\ntype: Service\nfeeds_into: [/tables/events.md]\n---\nWrites [events](/tables/events.md \"feeds-into: hourly\").\n",
    );
    write("declared/docs/tables/events.md", "---\ntype: BigQuery Table\n---\n");

    const { vocabulary, entries, graph } = await build("declared/docs");
    const feeds = vocabulary.predicates.get("feeds_into")!;
    expect(feeds).toMatchObject({
      name: "feeds_into",
      description: "Output of this concept flows into the target.",
      from: ["Service", "Job"],
      to: ["Table", "Topic"],
      inverseOf: "fed_by",
      source: "declared",
    });
    expect(feeds.uri).toBe("https://example.org/ontology#feedsInto"); // CURIE resolved through the bundle prefix
    expect(vocabulary.classes.get("BigQuery Table")).toMatchObject({
      name: "BigQuery Table",
      description: "One table in BigQuery.",
      uri: "https://example.org/ontology#BigQueryTable",
    });
    expect(vocabulary.prefixes.get("ex")).toBe("https://example.org/ontology#");
    expect(vocabulary.base).toBe("https://acme.example/knowledge/");
    // The starter vocabulary is still there.
    expect(vocabulary.predicates.get("depends_on")?.source).toBe("okf-god");
    // Declared predicates count as known: the token: title and the flat key become edges.
    expect(isKnownPredicate(vocabulary, "feeds-into")).toBe(true);
    const ingestion = entries.find((e) => e.name === "ingestion")!;
    const edges = graph
      .outgoing(ingestion.path)
      .filter((e) => e.kind === "feeds_into")
      .map((e) => [e.carrier, e.kindSource, e.field]);
    expect(edges).toEqual([
      ["frontmatter", "entry", "feeds_into"],
      ["link", "title", undefined],
    ]);
    expect(expandCurie(vocabulary, "ex:feedsInto")).toBe("https://example.org/ontology#feedsInto");
  });

  it("names a predicate by an explicit `predicate` key, else by the file slug, and reports duplicates", async () => {
    write("dup/docs/index.md", "---\ntitle: Dup\n---\n# Index\n");
    write("dup/docs/a.md", "---\ntype: Edge Type\npredicate: owns\n---\n");
    write("dup/docs/b.md", "---\ntype: Edge Type\n---\n"); // slug b → predicate b
    write("dup/docs/owns.md", "---\ntype: Edge Type\n---\n"); // duplicate of a
    const { vocabulary, entries, ontology } = await build("dup/docs");
    expect(vocabulary.predicates.get("owns")?.source).toBe("declared");
    expect(vocabulary.predicates.get("b")?.source).toBe("declared");
    const diagnostics = diagnose({ vocabulary, ontology });
    expect(diagnostics.map((d) => d.code)).toContain("duplicate-declaration");
    const duplicate = diagnostics.find((d) => d.code === "duplicate-declaration")!;
    expect(duplicate.message).toContain("owns");
    expect(normalizePredicate("owns")).toBe("owns");
  });

  it("leaves the default vocabulary untouched when nothing is declared", async () => {
    write("plain/docs/a.md", "---\ntype: Reference\n---\n");
    const { vocabulary } = await build("plain/docs");
    expect([...vocabulary.predicates.keys()]).toEqual([...defaultVocabulary().predicates.keys()]);
    expect(vocabulary.classes.size).toBe(0);
    expect(vocabulary.base).toBeUndefined();
  });
});

describe("diagnose (advisory diagnostics over the built graph)", () => {
  it("flags predicates in use that nothing declares", async () => {
    write("unknown/docs/index.md", "---\ntitle: U\n---\n# Index\n");
    write("unknown/docs/a.md", "---\ntype: Service\n---\n[b](/b.md \"{type: feeds_into}\")\n");
    write("unknown/docs/b.md", "---\ntype: Table\n---\n");
    const { vocabulary, ontology, entries } = await build("unknown/docs");
    const diagnostics = diagnose({ vocabulary, ontology });
    const unknown = diagnostics.find((d) => d.code === "unknown-predicate")!;
    expect(unknown.message).toMatch(/feeds_into/);
    expect(unknown.count).toBe(1);
    // Declaring it clears the diagnostic but adds a direction one (Service → Table is allowed; see below).
    write(
      "unknown/docs/ontology/feeds-into.md",
      "---\ntype: Edge Type\nfrom: [Job]\nto: [Table]\n---\n",
    );
    const second = await build("unknown/docs");
    const again = diagnose(second);
    expect(again.some((d) => d.code === "unknown-predicate")).toBe(false);
    const direction = again.find((d) => d.code === "direction-violation")!;
    expect(direction.message).toMatch(/feeds_into/);
    expect(direction.message).toMatch(/Service/);
    expect(direction.count).toBe(1);
  });

  it("reports a declared inverse that does not exist and nothing else on a clean bundle", async () => {
    write("clean/docs/a.md", "---\ntype: Service\n---\n[b](/b.md \"{type: depends_on}\")\n");
    write("clean/docs/b.md", "---\ntype: Table\n---\n");
    const { vocabulary, ontology, entries } = await build("clean/docs");
    expect(diagnose({ vocabulary, ontology })).toEqual([]);
    write("clean/docs/ontology/x.md", "---\ntype: Edge Type\ninverse_of: ghost\n---\n");
    const second = await build("clean/docs");
    expect(diagnose(second).map((d) => d.code)).toEqual(["inverse-unknown"]);
  });
});
