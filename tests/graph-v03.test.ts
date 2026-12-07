import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { readBundleMeta, type BundleMeta } from "../src/bundle.ts";
import { scanCatalog, type CatalogKind } from "../src/catalog.ts";
import {
  buildLinkGraph,
  type BuildGraphOptions,
  extractHtmlLinkOccurrences,
  extractHtmlLinks,
  extractLinkOccurrences,
  extractLinks,
  extractPathFields,
} from "../src/graph.ts";

const FIXTURES = mkdtempSync(join(tmpdir(), "okf-graph-v03-"));
afterAll(() => {
  rmSync(FIXTURES, { recursive: true, force: true });
});

function write(relPath: string, content: string): void {
  const full = join(FIXTURES, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
}

/** `read` is the graph's body reader (`BuildGraphOptions.read`): a test passes a recording one. */
async function buildBundle(relRoot: string, read?: BuildGraphOptions["read"]) {
  const root = join(FIXTURES, relRoot);
  const roots: Record<CatalogKind, string[]> = { skill: [], doc: [root], agent: [] };
  const entries = await scanCatalog(roots);
  const bundles = [await readBundleMeta(root)].filter((b): b is BundleMeta => b !== undefined);
  const graph = await buildLinkGraph(entries, { roots, bundles, read });
  return { root, graph };
}

describe("extractLinkOccurrences (CommonMark-shaped links, OKF v0.3 §6.1)", () => {
  it("keeps every occurrence in document order with its title and 1-based line", () => {
    const body = [
      "First [a](./a.md).",
      'Typed [b](./b.md "{type: depends_on, since: 2024}") and [b again](./b.md).',
      "Angle [h](<./h.md>) and single-quoted [s](./s.md 'see also').",
    ].join("\n");
    expect(extractLinkOccurrences(body)).toEqual([
      { target: "./a.md", title: undefined, line: 1 },
      { target: "./b.md", title: "{type: depends_on, since: 2024}", line: 2 },
      { target: "./b.md", title: undefined, line: 2 },
      { target: "./h.md", title: undefined, line: 3 },
      { target: "./s.md", title: "see also", line: 3 },
    ]);
  });

  it("resolves full, collapsed, and shortcut reference links through their definitions", () => {
    const body = [
      "Full [d][dref], collapsed [e][], shortcut [f].",
      "Undefined [nope] is prose, and so is [[wikilink]].",
      "",
      '[dref]: ./d.md "the title"',
      "[E]: <./e.md>",
      "[f]: ./f.md",
    ].join("\n");
    expect(extractLinkOccurrences(body).map((o) => [o.target, o.title, o.line])).toEqual([
      ["./d.md", "the title", 1],
      ["./e.md", undefined, 1], // labels match case-insensitively
      ["./f.md", undefined, 1],
    ]);
  });

  it("ignores links inside fenced code blocks and inline code: they are not links", () => {
    const body = [
      "Real [a](./a.md).",
      "",
      "```md",
      "[fenced](./fenced.md)",
      "```",
      "",
      "~~~",
      "[tilded](./tilded.md)",
      "~~~",
      "",
      "Inline `[coded](./coded.md)` stays out, [real](./real.md) stays in.",
      "",
      "```js",
      "const unclosed = true;",
      "[after](./after.md) is still inside the unclosed fence",
    ].join("\n");
    expect(extractLinks(body)).toEqual(["./a.md", "./real.md"]);
    expect(extractLinkOccurrences(body).map((o) => o.line)).toEqual([1, 11]);
  });

  it("does not treat images as links", () => {
    expect(extractLinks("![pic](./pic.md) and [link](./link.md)")).toEqual(["./link.md"]);
  });

  it("keeps the legacy view: deduped targets in first-seen order, .md concept links only", () => {
    const body =
      '[b](./b.md) [a](/a.md) [b](./b.md "x") [p](img.png) [u](https://x/y.md) [m](#anchor)';
    expect(extractLinks(body)).toEqual(["./b.md", "/a.md"]);
    expect(extractLinks("")).toEqual([]);
  });

  it("handles balanced parentheses in a destination and escapes in link text", () => {
    expect(extractLinks("See [a \\] b](./a(1).md) and [c](<./c d.md>).")).toEqual([
      "./a(1).md",
      "./c d.md",
    ]);
  });

  it("treats .html targets as concept links: in a mixed bundle, Markdown may link HTML concepts (OKF-HTML v0.1 rule 6)", () => {
    const body =
      'See [pi](./pi.html) and [report](/reports/q3.html "references: last quarter") and [asset](./download.zip).';
    expect(extractLinkOccurrences(body)).toEqual([
      { target: "./pi.html", title: undefined, line: 1 },
      { target: "/reports/q3.html", title: "references: last quarter", line: 1 },
    ]);
    expect(extractLinks(body)).toEqual(["./pi.html", "/reports/q3.html"]);
    // Reference-style links to .html count as well.
    expect(extractLinks("[p][pi]\n\n[pi]: ./pi.html")).toEqual(["./pi.html"]);
  });
});

describe("extractHtmlLinkOccurrences (OKF-HTML v0.1)", () => {
  it("captures href, rel tokens, and line for every anchor; legacy view stays deduped", () => {
    const body = [
      '<p><a href="/x.html" rel="depends_on nofollow">X</a></p>',
      "<p><a data-type=\"owns\" href='./y.html'>Y</a> <a href=\"/x.html\">again</a></p>",
      '<a href="https://e.example/x.html">ext</a> <a href="#top">top</a> <a href="plain">plain</a>',
    ].join("\n");
    expect(extractHtmlLinkOccurrences(body)).toEqual([
      { target: "/x.html", rel: "depends_on nofollow", line: 1 },
      { target: "./y.html", rel: undefined, line: 2 },
      { target: "/x.html", rel: undefined, line: 2 },
    ]);
    expect(extractHtmlLinks(body)).toEqual(["/x.html", "./y.html"]);
  });
});

describe("extractPathFields (OKF v0.3 §6.2, §6.4)", () => {
  it("collects every spec-defined path field with its field name", () => {
    const data = {
      superseded_by: "/metrics/gross-margin.md",
      resource: "/tables/orders.html",
      computation: "../computations/revenue.md",
      executor: { resource: "/references/exec.py", language: "python" },
      attester: { resource: "https://example.com/attester.py" },
      sources: [
        { id: "policy", resource: "/policies/margin.md" },
        { id: "scope", resource: "all queries in project X" },
        { id: "web", resource: "https://d.example/schema" },
      ],
    };
    expect(extractPathFields(data)).toEqual([
      { field: "superseded_by", value: "/metrics/gross-margin.md" },
      { field: "resource", value: "/tables/orders.html" },
      { field: "computation", value: "../computations/revenue.md" },
      { field: "executor.resource", value: "/references/exec.py" },
      { field: "sources.resource", value: "/policies/margin.md" },
    ]);
  });

  it("skips URLs, scope descriptors, and empty or non-string values", () => {
    const data = {
      superseded_by: "  ",
      resource: "https://console.example.com/table",
      computation: 42,
      executor: "no-slash-scope-descriptor",
      sources: { resource: "BigQuery project X" },
    };
    expect(extractPathFields(data)).toEqual([]);
  });

  it("accepts a bare string for executor/attester and a single mapping for sources (§11.2 rule 2)", () => {
    const data = {
      executor: "/references/exec.py",
      attester: "/references/attest.py",
      sources: { id: "policy", resource: "/policies/margin.md" },
    };
    expect(extractPathFields(data)).toEqual([
      { field: "executor.resource", value: "/references/exec.py" },
      { field: "attester.resource", value: "/references/attest.py" },
      { field: "sources.resource", value: "/policies/margin.md" },
    ]);
  });
});

describe("graph resolution (OKF v0.3 §6)", () => {
  it("percent-decodes link targets while rawTarget keeps what was written", async () => {
    write("pct/my g.md", "---\ntype: Reference\n---\n");
    write("pct/linker.md", "---\ntype: Reference\n---\nSee [g](my%20g.md).\n");
    const { root, graph } = await buildBundle("pct");
    const [edge] = graph.outgoing(join(root, "linker.md"));
    expect(edge).toMatchObject({
      rawTarget: "my%20g.md",
      targetPath: join(root, "my g.md"),
      targetState: "resolved",
      broken: false,
      carrier: "link",
      line: 4,
    });
  });

  it("tells a missing target from an existing file that is not a concept (§6.1)", async () => {
    // ../README.md exists above the bundle root; ./index.md is reserved (§3.1) and never indexed.
    write("states/README.md", "# readme outside the bundle root\n");
    write("states/docs/index.md", "# reserved listing\n");
    write(
      "states/docs/a.md",
      "---\ntype: Reference\n---\n[readme](../README.md) [index](./index.md) [ghost](./ghost.md)\n",
    );
    // The graph reads bodies through the injected reader only; a target outside
    // the bundle root is classified by a stat, never read (§6, §11.2).
    const read = vi.fn((path: string) => readFile(path, "utf8"));
    const { root, graph } = await buildBundle("states/docs", read);
    const out = graph.outgoing(join(root, "a.md"));
    expect(out.map((e) => [e.rawTarget, e.targetState, e.broken])).toEqual([
      ["../README.md", "non-concept", true],
      ["./index.md", "non-concept", true],
      ["./ghost.md", "missing", true],
    ]);
    expect(read.mock.calls.map(([path]) => path)).toEqual([join(root, "a.md")]);
  });
});

describe("graph path-field edges (OKF v0.3 §6.4)", () => {
  it("turns resolved path fields into carrier-tagged edges listed before body links", async () => {
    write(
      "fields/metrics/gross-margin-legacy.md",
      "---\ntype: Metric\nstatus: deprecated\nsuperseded_by: /metrics/gross-margin.md\n---\nReplaced by [the current one](./gross-margin.md).\n",
    );
    write(
      "fields/metrics/gross-margin.md",
      "---\ntype: Metric\nresource: https://console.example.com/metric\nsources:\n  - id: policy\n    resource: /policies/margin.md\n---\nBody.\n",
    );
    write("fields/policies/margin.md", "---\ntype: Policy\n---\nBody.\n");

    const { root, graph } = await buildBundle("fields");
    const legacy = graph.outgoing(join(root, "metrics/gross-margin-legacy.md"));
    expect(
      legacy.map((e) => [e.carrier, e.field, e.kind, e.entry?.name, e.broken, e.line]),
    ).toEqual([
      ["path-field", "superseded_by", "superseded_by", "gross-margin", false, undefined],
      ["link", undefined, undefined, "gross-margin", false, 6],
    ]);

    const current = graph.outgoing(join(root, "metrics/gross-margin.md"));
    expect(current.map((e) => [e.field, e.kind, e.entry?.path, e.targetState])).toEqual([
      ["sources.resource", "source", join(root, "policies/margin.md"), "resolved"],
    ]);

    // Backlinks see path-field edges too.
    expect(graph.backlinks(join(root, "policies/margin.md")).map((e) => e.field)).toEqual([
      "sources.resource",
    ]);
    // Neighbors stay deduped: the legacy doc reaches gross-margin by two carriers.
    expect(graph.neighbors(join(root, "metrics/gross-margin-legacy.md")).map((e) => e.name)).toEqual(
      ["gross-margin"],
    );
  });

  it("creates no edge for path fields that do not resolve (only resolved path fields are edges)", async () => {
    write(
      "unresolved/tables/orders.md",
      "---\ntype: BigQuery Table\nresource: https://console.example.com/orders\nsources:\n  - id: scope\n    resource: all queries in project X\n  - id: gone\n    resource: /nowhere/gone.md\nsuperseded_by: /nowhere/ghost.md\n---\nNo body links.\n",
    );
    const { root, graph } = await buildBundle("unresolved");
    expect(graph.outgoing(join(root, "tables/orders.md"))).toEqual([]);
    expect(graph.graphStats()).toEqual({ nodes: 1, edges: 0, broken: 0 });
  });

  it("resolves relative path fields from the file's directory, with the v0.2 bundle-root fallback only for older or unversioned bundles (§6.2, §12.1)", async () => {
    const old = "---\ntype: Metric\nsuperseded_by: c.md\n---\n";
    const current = "---\ntype: Metric\n---\n";
    write("fallback/v02/docs/index.md", '---\nokf_version: "0.2"\n---\n# Index\n');
    write("fallback/v02/docs/a/old.md", old);
    write("fallback/v02/docs/c.md", current);
    write("fallback/v03/docs/index.md", '---\nokf_version: "0.3"\n---\n# Index\n');
    write("fallback/v03/docs/a/old.md", old);
    write("fallback/v03/docs/c.md", current);
    write("fallback/vnone/docs/a/old.md", old);
    write("fallback/vnone/docs/c.md", current);

    const v02 = await buildBundle("fallback/v02/docs");
    expect(v02.graph.outgoing(join(v02.root, "a/old.md"))).toHaveLength(1);
    const v03 = await buildBundle("fallback/v03/docs");
    expect(v03.graph.outgoing(join(v03.root, "a/old.md"))).toHaveLength(0);
    const none = await buildBundle("fallback/vnone/docs");
    expect(none.graph.outgoing(join(none.root, "a/old.md"))).toHaveLength(1);
  });

  it("probes .md then .html for extension-less path-field values", async () => {
    write("extless/docs/old.md", "---\ntype: Metric\nsuperseded_by: /new\n---\n");
    write("extless/docs/new.md", "---\ntype: Metric\n---\n");
    const { root, graph } = await buildBundle("extless/docs");
    const [edge] = graph.outgoing(join(root, "old.md"));
    expect(edge?.entry?.path).toBe(join(root, "new.md"));
  });

  it("reads path fields from OKF-HTML metas too (OKF-HTML v0.1 rule 1)", async () => {
    write(
      "htmlmeta-fields/old.html",
      '<html><head><meta name="okf:type" content="Metric"><meta name="okf:superseded_by" content="/new.html"></head><body>Old.</body></html>',
    );
    write("htmlmeta-fields/new.html", "<html><body><h1>New</h1></body></html>");
    const { root, graph } = await buildBundle("htmlmeta-fields");
    const [edge] = graph.outgoing(join(root, "old.html"));
    expect(edge).toMatchObject({ field: "superseded_by", kind: "superseded_by" });
    expect(edge?.entry?.path).toBe(join(root, "new.html"));
  });
});
