import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readArcadeConfig, syncToArcade, type ArcadeConfig } from "../src/arcadedb.ts";
import type { OkfConfig } from "../src/roots.ts";
import { exportGraph, type ExportInput } from "../src/export.ts";
import { scanCatalog, type CatalogRoots } from "../src/catalog.ts";
import { buildLinkGraph } from "../src/graph.ts";
import { discoverOntology } from "../src/ontology.ts";
import { loadVocabulary } from "../src/vocabulary.ts";

const ROOT = mkdtempSync(join(tmpdir(), "okf-arcadedb-"));
mkdirSync(join(ROOT, "b"), { recursive: true });
function write(name: string, content: string): void {
  writeFileSync(join(ROOT, "b", name), content, "utf8");
}
async function graphFrom(files: Record<string, string>) {
  for (const [name, content] of Object.entries(files)) write(name, content);
  const roots: CatalogRoots = { skill: [], doc: [join(ROOT, "b")], agent: [] };
  const entries = await scanCatalog(roots);
  const vocabulary = await loadVocabulary(entries, []);
  const graph = await buildLinkGraph(entries, { roots, vocabulary });
  return { graph, ontology: discoverOntology(entries, graph, { vocabulary }) };
}

/** A fake `fetch` that records requests and answers from a queue. */
function fakeFetch(responses: Array<{ status: number; body: unknown }>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    const next = responses.shift() ?? { status: 200, body: { result: "ok" } };
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      text: async () => JSON.stringify(next.body),
      json: async () => next.body,
    } as unknown as Response;
  };
  return { fetch, calls };
}

/** A tiny graph: a depends_on b; c has no type and no edges. */
async function input(): Promise<ExportInput> {
  return graphFrom({
    "a.md": '---\ntype: Service\n---\n[b](/b.md "{type: depends_on}")\n',
    "b.md": "---\ntype: Table\n---\n",
    "c.md": "---\nstatus: draft\n---\n",
  });
}

describe("readArcadeConfig (graph.backend in .pi/okf.json)", () => {
  it("is disabled unless graph.backend is arcadedb, and never reads secrets from the file", () => {
    expect(readArcadeConfig(undefined, {})).toBeUndefined();
    expect(readArcadeConfig({ graph: { backend: "neo4j", url: "http://x" } }, {})).toBeUndefined();
    // A token placed in the file (it must not be) is ignored on purpose.
    const config = readArcadeConfig(
      {
        graph: {
          backend: "arcadedb",
          url: "http://localhost:2480",
          database: "okf",
          user: "root",
          token: "nope",
        },
      } as unknown as OkfConfig,
      { OKF_ARCADEDB_TOKEN: "secret-token", OKF_ARCADEDB_PASSWORD: "pw" },
    );
    expect(config).toEqual({
      url: "http://localhost:2480",
      database: "okf",
      user: "root",
      password: "pw",
      token: "secret-token",
      create: true,
    });
  });

  it("requires a url and a database, and trims the url's trailing slash", () => {
    expect(
      readArcadeConfig({ graph: { backend: "arcadedb", database: "okf" } }, {}),
    ).toBeUndefined();
    expect(
      readArcadeConfig(
        { graph: { backend: "arcadedb", url: "https://arcade.example:2480/", database: "okf" } },
        {},
      )?.url,
    ).toBe("https://arcade.example:2480");
    expect(
      readArcadeConfig(
        { graph: { backend: "arcadedb", url: "https://x", database: "okf", create: false } },
        {},
      )?.create,
    ).toBe(false);
  });

  it("refuses a project file that would send credentials to an unencrypted remote host or smuggle SQL", () => {
    // Plain http is loopback only; a remote host must use https.
    expect(
      readArcadeConfig(
        { graph: { backend: "arcadedb", url: "http://arcade.example:2480", database: "okf" } },
        {},
      ),
    ).toBeUndefined();
    expect(
      readArcadeConfig(
        { graph: { backend: "arcadedb", url: "ftp://localhost:2480", database: "okf" } },
        {},
      ),
    ).toBeUndefined();
    // A database name cannot carry SQL or path tricks.
    for (const database of ["okf; drop database x", "okf/e", "okf db", "../okf"]) {
      expect(
        readArcadeConfig(
          { graph: { backend: "arcadedb", url: "http://localhost:2480", database } },
          {},
        ),
      ).toBeUndefined();
    }
    // Loopback https/http with a plain identifier is accepted.
    expect(
      readArcadeConfig(
        { graph: { backend: "arcadedb", url: "http://127.0.0.1:2480", database: "okf-1_a.b" } },
        {},
      )?.database,
    ).toBe("okf-1_a.b");
  });
});

describe("syncToArcade", () => {
  it("refuses an unsafe config before any request and bounds each request with a timeout", async () => {
    const { fetch, calls } = fakeFetch([]);
    const base = await input();
    await expect(
      syncToArcade(
        base,
        { url: "http://arcade.example:2480", database: "okf", token: "secret" },
        { fetch: fetch as never },
      ),
    ).rejects.toThrow(/https:\/\/ unless the host is loopback/);
    await expect(
      syncToArcade(
        base,
        { url: "http://localhost:2480", database: "okf; DROP DATABASE x", token: "secret" },
        { fetch: fetch as never },
      ),
    ).rejects.toThrow(/graph\.database/);
    expect(calls).toHaveLength(0);

    const ok = fakeFetch([
      { status: 200, body: { result: true } },
      { status: 200, body: { result: "ok" } },
      { status: 200, body: { result: "ok" } },
      { status: 200, body: { vertices: 3, edges: 1 } },
    ]);
    await syncToArcade(
      base,
      { url: "http://localhost:2480", database: "okf" },
      { fetch: ok.fetch as never },
    );
    for (const call of ok.calls) expect(call.init.signal).toBeInstanceOf(AbortSignal);
  });

  const config: ArcadeConfig = {
    url: "http://localhost:2480",
    database: "okf",
    token: "secret-token",
  };

  it("ensures the schema, clears the previous projection, then bulk-loads vertices before edges", async () => {
    const { fetch, calls } = fakeFetch([
      { status: 200, body: { result: true } }, // exists
      { status: 200, body: { result: "ok" } }, // schema sqlscript
      { status: 200, body: { result: "ok" } }, // clear
      { status: 200, body: { vertices: 3, edges: 1 } }, // batch
    ]);
    const result = await syncToArcade(await input(), config, { fetch: fetch as never });
    expect(result).toEqual({
      database: "okf",
      vertices: 3,
      edges: 1,
      created: false,
      summary: { vertices: 3, edges: 1 },
    });

    expect(calls.map((c) => `${c.init.method} ${c.url}`)).toEqual([
      "GET http://localhost:2480/api/v1/exists/okf",
      "POST http://localhost:2480/api/v1/command/okf",
      "POST http://localhost:2480/api/v1/command/okf",
      "POST http://localhost:2480/api/v1/batch/okf",
    ]);
    for (const call of calls) {
      expect((call.init.headers as Record<string, string>)["Authorization"]).toBe(
        "Bearer secret-token",
      );
    }

    const schema = JSON.parse(String(calls[1]!.init.body));
    expect(schema.language).toBe("sqlscript");
    // ArcadeDB 26.x grammar: IF NOT EXISTS follows the type name.
    expect(schema.command).toContain("CREATE VERTEX TYPE `Concept` IF NOT EXISTS");
    expect(schema.command).toContain(
      "CREATE VERTEX TYPE `Service` IF NOT EXISTS EXTENDS `Concept`",
    );
    expect(schema.command).toContain("CREATE VERTEX TYPE `Table` IF NOT EXISTS EXTENDS `Concept`");
    expect(schema.command).toContain("CREATE EDGE TYPE `depends_on` IF NOT EXISTS");

    const clear = JSON.parse(String(calls[2]!.init.body));
    expect(clear.language).toBe("sql");
    expect(clear.command).toContain("DELETE FROM `Concept`");

    const batch = calls[3]!;
    expect((batch.init.headers as Record<string, string>)["Content-Type"]).toBe(
      "application/x-ndjson",
    );
    const lines = String(batch.init.body)
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line));
    expect(lines.map((l: any) => l["@type"])).toEqual(["vertex", "vertex", "vertex", "edge"]);
    expect(lines[0]).toMatchObject({
      "@class": "Service",
      "@id": "a",
      id: "a",
      name: "a",
      okf_type: "Service",
    });
    expect(lines[2]).toMatchObject({ "@class": "Concept", "@id": "c", okf_type: null });
    expect(lines[3]).toMatchObject({
      "@class": "depends_on",
      "@from": "a",
      "@to": "b",
      carrier: "link",
      kind_source: "title",
    });
  });

  it("creates the database when missing and asked to", async () => {
    const { fetch, calls } = fakeFetch([
      { status: 200, body: { result: false } }, // missing
      { status: 200, body: { result: "ok" } }, // created
      { status: 200, body: { result: "ok" } }, // schema
      { status: 200, body: { result: "ok" } }, // clear
      { status: 200, body: {} }, // batch
    ]);
    const result = await syncToArcade(
      await input(),
      { ...config, create: true },
      { fetch: fetch as never },
    );
    expect(result.created).toBe(true);
    expect(calls[1]!.url).toBe("http://localhost:2480/api/v1/server");
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({
      command: "create database okf",
      language: "sql",
    });
  });

  it("does not create the database when create is false, and says so", async () => {
    const { fetch } = fakeFetch([{ status: 200, body: { result: false } }]);
    await expect(
      syncToArcade(await input(), { ...config, create: false }, { fetch: fetch as never }),
    ).rejects.toThrow(/does not exist/);
  });

  it("surfaces the server's error without leaking the token", async () => {
    const { fetch } = fakeFetch([
      { status: 200, body: { result: true } },
      { status: 401, body: { error: "Unauthorized", detail: "bad token" } },
    ]);
    const failure = (await syncToArcade(await input(), config, { fetch: fetch as never }).then(
      () => {
        throw new Error("expected the sync to fail");
      },
      (error: unknown) => error,
    )) as Error;
    expect(failure).toBeInstanceOf(Error);
    expect(failure.message).toMatch(/401/);
    expect(failure.message).toMatch(/Unauthorized/);
    expect(failure.message).not.toContain("secret-token");
  });

  it("aggregates repeated edges into one projection edge with an occurrence count", async () => {
    const input = await graphFrom({
      "a.md":
        '---\ntype: Service\n---\n[b](/b.md "{type: depends_on}") [b again](/b.md "depends_on: twice")\n',
      "b.md": "---\ntype: Table\n---\n",
    });
    const { fetch, calls } = fakeFetch([
      { status: 200, body: { result: true } },
      { status: 200, body: { result: "ok" } },
      { status: 200, body: { result: "ok" } },
      { status: 200, body: {} },
    ]);
    const result = await syncToArcade(input, config, { fetch: fetch as never });
    expect(result.edges).toBe(1);
    const edge = String(calls[3]!.init.body)
      .split("\n")
      .filter((l) => l.includes("edge"))
      .map((l) => JSON.parse(l))[0];
    expect(edge).toMatchObject({ "@from": "a", "@to": "b", occurrences: 2 });
    // The SQL export aggregates the same way.
    const sql = exportGraph(input, "arcadedb");
    expect(sql.match(/CREATE EDGE `depends_on`/g)).toHaveLength(1);
    expect(sql).toContain("occurrences = 2");
  });
});
