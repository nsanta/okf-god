import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { scanCatalog, type CatalogEntry, type CatalogKind } from "../src/catalog.ts";
import { buildLinkGraph, type LinkGraph } from "../src/graph.ts";
import { impact, neighborhood, shortestPaths, treeAround } from "../src/traverse.ts";

const FIXTURES = mkdtempSync(join(tmpdir(), "okf-traverse-"));
afterAll(() => {
  rmSync(FIXTURES, { recursive: true, force: true });
});

function write(relPath: string, content: string): void {
  const full = join(FIXTURES, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
}

let built:
  | Promise<{ root: string; graph: LinkGraph; byName: Map<string, CatalogEntry> }>
  | undefined;

async function fixture() {
  if (!built) {
    const root = join(FIXTURES, "docs");
    // a depends_on b and links c (untyped); b depends_on d; d supersedes e;
    // e is deprecated and superseded_by d; f depends_on b.
    write(
      "docs/a.md",
      '---\ntype: Service\n---\n[b](/b.md "{type: depends_on}") and [c](/c.md).\n',
    );
    write("docs/b.md", '---\ntype: Service\n---\n[d](/d.md "{type: depends_on}")\n');
    write("docs/c.md", "---\ntype: Reference\n---\n");
    write(
      "docs/d.md",
      "---\ntype: Table\nrelations:\n  - { type: supersedes, target: /e.md }\n---\n",
    );
    write("docs/e.md", "---\ntype: Table\nstatus: deprecated\nsuperseded_by: /d.md\n---\n");
    write("docs/f.md", '---\ntype: Service\n---\n[b](/b.md "{type: depends_on}")\n');
    write("docs/sub/x.md", "---\ntype: Reference\n---\n[a](../a.md)\n");
    write("docs/island.md", "---\ntype: Reference\n---\nNo links at all.\n");
    const roots: Record<CatalogKind, string[]> = { skill: [], doc: [root], agent: [] };
    const entries = await scanCatalog(roots);
    const graph = await buildLinkGraph(entries, { roots });
    built = Promise.resolve({ root, graph, byName: new Map(entries.map((e) => [e.name, e])) });
  }
  return built;
}

const names = (reached: { entry: CatalogEntry }[]): string[] => reached.map((r) => r.entry.name);

describe("neighborhood", () => {
  it("one hop in both directions over every edge by default", async () => {
    const { graph, byName } = await fixture();
    expect(names(neighborhood(graph, byName.get("b")!)).sort()).toEqual(["a", "d", "f"]);
  });

  it("follows one predicate to the requested depth", async () => {
    const { graph, byName } = await fixture();
    const a = byName.get("a")!;
    expect(names(neighborhood(graph, a, { via: "depends_on", direction: "out" }))).toEqual(["b"]);
    const two = neighborhood(graph, a, { via: "depends_on", direction: "out", depth: 2 });
    expect(two.map((r) => [r.entry.name, r.depth])).toEqual([
      ["b", 1],
      ["d", 2],
    ]);
    expect(two[1]?.edge.kind).toBe("depends_on");
  });

  it("'link' means untyped links only", async () => {
    const { graph, byName } = await fixture();
    expect(names(neighborhood(graph, byName.get("a")!, { via: "link", direction: "out" }))).toEqual(
      ["c"],
    );
  });

  it("direction in answers 'who points at me with this predicate'", async () => {
    const { graph, byName } = await fixture();
    expect(
      names(neighborhood(graph, byName.get("b")!, { via: "depends_on", direction: "in" })).sort(),
    ).toEqual(["a", "f"]);
    // An inverse predicate is the same fact seen from the other end:
    // d supersedes e means e is superseded_by d. (e is deprecated, so ask for it.)
    expect(
      names(
        neighborhood(graph, byName.get("d")!, {
          via: "superseded_by",
          direction: "in",
          current: false,
        }),
      ),
    ).toEqual(["e"]);
    expect(
      names(
        neighborhood(graph, byName.get("e")!, {
          via: "superseded_by",
          direction: "out",
          current: false,
        }),
      ),
    ).toEqual(["d"]);
    // And the declared inverse works the other way round too.
    expect(
      names(
        neighborhood(graph, byName.get("e")!, {
          via: "supersedes",
          direction: "in",
          current: false,
        }),
      ),
    ).toEqual(["d"]);
  });

  it("keeps deprecated concepts out of the results unless asked, but traverses through them", async () => {
    const { graph, byName } = await fixture();
    const d = byName.get("d")!;
    // d is reached by b (depends_on); e is deprecated and drops out of the results.
    expect(names(neighborhood(graph, d))).toEqual(["b"]);
    expect(names(neighborhood(graph, d, { current: false }))).toEqual(["e", "b"]);
  });

  it("filters results by OKF type", async () => {
    const { graph, byName } = await fixture();
    const reached = neighborhood(graph, byName.get("a")!, { depth: 2, types: ["Table"] });
    expect(names(reached)).toEqual(["d"]);
  });

  it("caps the result size after breadth-first ordering", async () => {
    const { graph, byName } = await fixture();
    expect(neighborhood(graph, byName.get("b")!, { max: 2 })).toHaveLength(2);
    expect(neighborhood(graph, byName.get("b")!, { max: 0 })).toEqual([]);
  });

  it("never throws on an empty graph or an unknown concept", async () => {
    const graph = await buildLinkGraph([]);
    const ghost = {
      kind: "doc",
      name: "ghost",
      description: "",
      tags: [],
      path: "/nowhere.md",
    } as CatalogEntry;
    const other = { ...ghost, name: "other", path: "/other.md" } as CatalogEntry;
    expect(neighborhood(graph, ghost)).toEqual([]);
    expect(shortestPaths(graph, ghost, other)).toEqual([]);
    // A concept is trivially reachable from itself.
    expect(shortestPaths(graph, ghost, ghost)).toEqual([{ nodes: [ghost], edges: [] }]);
    expect(impact(graph, ghost)).toEqual([]);
  });
});

describe("shortestPaths", () => {
  it("finds the minimal hop chain with the edges that compose it", async () => {
    const { graph, byName } = await fixture();
    const [path] = shortestPaths(graph, byName.get("a")!, byName.get("d")!);
    expect(path?.nodes.map((n) => n.name)).toEqual(["a", "b", "d"]);
    expect(path?.edges.map((e) => e.kind)).toEqual(["depends_on", "depends_on"]);
  });

  it("walks edges in either direction and honors a predicate filter", async () => {
    const { graph, byName } = await fixture();
    const [path] = shortestPaths(graph, byName.get("a")!, byName.get("e")!);
    expect(path?.nodes.map((n) => n.name)).toEqual(["a", "b", "d", "e"]);
    // a → e only through depends_on edges: no route (the last hop is supersedes).
    expect(shortestPaths(graph, byName.get("a")!, byName.get("e")!, { via: "depends_on" })).toEqual(
      [],
    );
    // e → a exists going backwards along the links.
    expect(shortestPaths(graph, byName.get("e")!, byName.get("a")!)[0]?.nodes).toHaveLength(4);
  });

  it("returns nothing when the concepts are disconnected", async () => {
    const { graph, byName } = await fixture();
    const island = byName.get("island")!;
    expect(island).toBeDefined();
    expect(shortestPaths(graph, byName.get("c")!, island)).toEqual([]);
    expect(shortestPaths(graph, island, byName.get("a")!)).toEqual([]);
  });
});

describe("impact", () => {
  it("lists what points at a concept, transitively, nearest first", async () => {
    const { graph, byName } = await fixture();
    expect(names(impact(graph, byName.get("b")!)).sort()).toEqual(["a", "f", "x"]);
    const ofD = impact(graph, byName.get("d")!);
    expect(ofD.map((r) => [r.entry.name, r.depth])).toEqual([
      ["b", 1],
      ["a", 2],
      ["f", 2],
      ["x", 3],
    ]);
  });

  it("can be limited to one predicate", async () => {
    const { graph, byName } = await fixture();
    expect(names(impact(graph, byName.get("b")!, { via: "link" }))).toEqual([]);
  });
});

describe("treeAround", () => {
  it("describes the directory hierarchy around a concept: siblings, parent, subsections", async () => {
    const { graph, byName } = await fixture();
    const root = treeAround(graph, byName.get("b")!);
    expect(root.section).toBe("");
    expect(root.parentSection).toBeUndefined();
    expect(root.subsections).toEqual(["sub"]);
    expect(root.siblings.map((s) => s.name).sort()).toEqual(["a", "c", "d", "e", "f", "island"]);

    const nested = treeAround(graph, byName.get("x")!);
    expect(nested.section).toBe("sub");
    expect(nested.parentSection).toBe("");
    expect(nested.subsections).toEqual([]);
    expect(nested.siblings).toEqual([]);
  });
});
