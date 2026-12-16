import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { scanCatalog, type CatalogKind } from "../src/catalog.ts";
import { buildLinkGraph, type LinkEdge } from "../src/graph.ts";

const FIXTURES = mkdtempSync(join(tmpdir(), "okf-graph-typed-"));
afterAll(() => {
  rmSync(FIXTURES, { recursive: true, force: true });
});

function write(relPath: string, content: string): void {
  const full = join(FIXTURES, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
}

const FM = "---\ntype: Reference\n";

async function buildBundle(name: string) {
  const root = join(FIXTURES, name);
  const roots: Record<CatalogKind, string[]> = { skill: [], doc: [root], agent: [] };
  const entries = await scanCatalog(roots);
  const graph = await buildLinkGraph(entries, { roots });
  const edgeFrom = (file: string): LinkEdge[] =>
    graph.outgoing(join(root, file)).filter((edge) => edge.carrier !== "path-field");
  return { root, graph, edgeFrom };
}

describe("typed link titles", () => {
  it("reads a PGM YAML flow mapping title as edge properties and type", async () => {
    write("pgm/raw.md", FM);
    write(
      "pgm/linker.md",
      `${FM}See [raw](/raw.md "{type: depends_on, since: 2024, note: 'x'}") and [plain](/raw.md).\n`,
    );
    const { edgeFrom } = await buildBundle("pgm");
    const [typed, plain] = edgeFrom("linker.md");
    expect(typed).toMatchObject({
      carrier: "link",
      kind: "depends_on",
      kindSource: "title",
      props: { type: "depends_on", since: 2024, note: "x" },
      broken: false,
    });
    expect(typed?.entry?.name).toBe("raw");
    expect(plain).toMatchObject({ kind: undefined, kindSource: undefined, props: undefined });
  });

  it("normalizes the type spelling through the vocabulary", async () => {
    write("norm/target.md", FM);
    write("norm/src.md", `${FM}[t](/target.md "{type: dependsOn}")\n`);
    const [edge] = (await buildBundle("norm")).edgeFrom("src.md");
    expect(edge?.kind).toBe("depends_on");
  });

  it("keeps an unknown type as written (normalized spelling), never inventing one", async () => {
    write("unknown/t.md", FM);
    write("unknown/s.md", `${FM}[t](/t.md "{type: feeds_into}") and [u](/t.md "{since: 2024}").\n`);
    const edges = (await buildBundle("unknown")).edgeFrom("s.md");
    expect(edges[0]?.kind).toBe("feeds_into");
    expect(edges[1]?.kind).toBeUndefined();
    expect(edges[1]?.props).toEqual({ since: 2024 });
  });

  it("treats a brace-leading title that does not parse as an ordinary title: baseline link, no kind", async () => {
    write("badjson/t.md", FM);
    write(
      "badjson/s.md",
      `${FM}[t](/t.md "{not: yaml: here") and [t again](/t.md "{type: 42}").\n`,
    );
    const edges = (await buildBundle("badjson")).edgeFrom("s.md");
    expect(edges).toHaveLength(2);
    expect(edges.every((edge) => edge.kind === undefined && !edge.broken)).toBe(true);
    expect(edges[0]?.title).toBe("{not: yaml: here");
  });

  it("reads a 'token: context' title only when the token is a known predicate", async () => {
    write("token/t.md", FM);
    write(
      "token/s.md",
      `${FM}[t](/t.md "joins-with: on id") then [t](/t.md "Figure: the schema") then [t](/t.md "Acme Corporation").\n`,
    );
    const edges = (await buildBundle("token")).edgeFrom("s.md");
    expect(edges[0]).toMatchObject({
      kind: "joins_with",
      kindSource: "title",
      props: { context: "on id" },
    });
    expect(edges[1]?.kind).toBeUndefined();
    expect(edges[2]?.kind).toBeUndefined();
    expect(edges[2]?.title).toBe("Acme Corporation");
  });
});

describe("HTML rel", () => {
  it("takes the first known predicate among rel tokens as the kind and keeps the tokens", async () => {
    write("rel/t.html", "<html><body><h1>T</h1></body></html>");
    write(
      "rel/s.html",
      '<html><body><a href="/t.html" rel="nofollow depends_on">T</a> <a href="t.html" rel="tag">tag</a> <a href="/t.html">bare</a></body></html>',
    );
    const edges = (await buildBundle("rel")).edgeFrom("s.html");
    expect(edges[0]).toMatchObject({
      carrier: "html",
      kind: "depends_on",
      kindSource: "rel",
      rel: "nofollow depends_on",
    });
    expect(edges[1]).toMatchObject({ kind: undefined, rel: "tag" });
    expect(edges[2]).toMatchObject({ kind: undefined, rel: undefined });
  });
});

describe("relations list in frontmatter (OKF #11 shape)", () => {
  it("turns relations entries into edges with a kind and the entry as properties", async () => {
    write("relations/policies/margin.md", FM);
    write("relations/notes.md", FM);
    write(
      "relations/metric.md",
      [
        "---",
        "type: Metric",
        "relations:",
        "  - { type: supported_by, target: /policies/margin.md, evidence: margin-policy }",
        "  - { predicate: references, target: ./notes.md }",
        "---",
        "Body with [margin](/policies/margin.md).",
        "",
      ].join("\n"),
    );
    const { edgeFrom } = await buildBundle("relations");
    const edges = edgeFrom("metric.md");
    expect(
      edges.map((edge) => [edge.carrier, edge.kind, edge.kindSource, edge.field, edge.entry?.name]),
    ).toEqual([
      ["frontmatter", "supported_by", "entry", "relations", "margin"],
      ["frontmatter", "references", "entry", "relations", "notes"],
      ["link", undefined, undefined, undefined, "margin"],
    ]);
    expect(edges[0]?.props).toEqual({ type: "supported_by", evidence: "margin-policy" });
    expect(edges[1]?.line).toBeUndefined(); // asserted in frontmatter, no body line
  });

  it("keeps unresolved relation targets as broken edges, never dropping the assertion", async () => {
    write("unresolved/a.md", `${FM}\n`);
    write(
      "unresolved/b.md",
      "---\ntype: Reference\nrelations:\n  - { type: depends_on, target: /nowhere.md }\n---\n",
    );
    const [edge] = (await buildBundle("unresolved")).edgeFrom("b.md");
    expect(edge).toMatchObject({
      carrier: "frontmatter",
      kind: "depends_on",
      broken: true,
      targetState: "missing",
    });
  });

  it("ignores entries without a usable target and tolerates garbage", async () => {
    write("garbage/t.md", FM);
    write(
      "garbage/s.md",
      "---\ntype: Reference\nrelations:\n  - { type: depends_on }\n  - just a string\n  - 42\n  - { type: depends_on, target: 7 }\n---\n",
    );
    expect((await buildBundle("garbage")).edgeFrom("s.md")).toEqual([]);
  });

  it("accepts the relationships spelling and a single mapping (§11.2 rule 2)", async () => {
    write("spelling/t.md", FM);
    write(
      "spelling/s.md",
      "---\ntype: Reference\nrelationships: { predicate: derived_from, target: /t.md }\n---\n",
    );
    const [edge] = (await buildBundle("spelling")).edgeFrom("s.md");
    expect(edge).toMatchObject({
      carrier: "frontmatter",
      kind: "derived_from",
      field: "relationships",
      broken: false,
    });
  });

  it("reads relations from OKF-HTML metas (repeated okf:relations names accumulate)", async () => {
    write("html/t.html", "<html><body><h1>T</h1></body></html>");
    write(
      "html/s.html",
      '<html><head><meta name="okf:type" content="Reference"><meta name="okf:relations" content=\'{"type":"depends_on","target":"/t.html"}\'></head><body>S</body></html>',
    );
    const [edge] = (await buildBundle("html")).edgeFrom("s.html");
    expect(edge).toMatchObject({ carrier: "frontmatter", kind: "depends_on", broken: false });
  });
});
