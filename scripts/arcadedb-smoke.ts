/**
 * Live smoke test of the ArcadeDB projection against a running server.
 *
 * Not part of the unit suite: it needs a real ArcadeDB and a workspace. It
 * runs the extension's own pipeline (config → scan → vocabulary → graph →
 * ontology), syncs the projection over HTTP, checks it inside the server with
 * SQL and Cypher, re-syncs to prove the projection is replaced (not
 * duplicated), then loads the SQL export into a second database and compares
 * the two. Run it from the repository root:
 *
 *   docker run -t -d --name okf-arcade -p 2480:2480 \
 *     -e ARCADEDB_SETTINGS="-Darcadedb.server.rootPassword=<at least 8 chars>" \
 *     arcadedata/arcadedb:26.11.1
 *
 *   ARCADEDB_URL=http://localhost:2480 ARCADEDB_USER=root ARCADEDB_PASSWORD=… \
 *     node --experimental-strip-types scripts/arcadedb-smoke.ts [workspace-dir]
 *
 *   From an installed package, Node refuses to strip types under node_modules; use the
 *   TypeScript loader pi ships instead:
 *   ~/.pi/agent/npm/node_modules/.bin/tsx \
 *     ~/.pi/agent/npm/node_modules/pi-okf-god/scripts/arcadedb-smoke.ts [workspace-dir]
 *
 * Secrets come from the environment only; nothing here is written to disk.
 */
import { loadConfig, resolveRoots } from "../src/roots.ts";
import { scanCatalog } from "../src/catalog.ts";
import { readBundleMetaAll } from "../src/bundle.ts";
import { loadVocabulary } from "../src/vocabulary.ts";
import { buildLinkGraph } from "../src/graph.ts";
import { discoverOntology } from "../src/ontology.ts";
import { exportGraph, projection } from "../src/export.ts";
import { syncToArcade, type ArcadeConfig } from "../src/arcadedb.ts";

const workspace = process.argv[2] ?? process.cwd();
const url = process.env["ARCADEDB_URL"] ?? "http://localhost:2480";
const user = process.env["ARCADEDB_USER"] ?? "root";
const password = process.env["ARCADEDB_PASSWORD"] ?? "";
if (password.length === 0) {
  console.error("ARCADEDB_PASSWORD is required (basic auth for the smoke test)");
  process.exit(2);
}
const config: ArcadeConfig = { url, database: "okf-smoke", user, password, create: true };
const headers = {
  Authorization: `Basic ${btoa(`${user}:${password}`)}`,
  "Content-Type": "application/json",
};

async function command(database: string, language: string, command: string): Promise<unknown> {
  const response = await fetch(`${url}/api/v1/command/${database}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ language, command }),
  });
  const body = (await response.json()) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(
      `${language} ${command.slice(0, 60)} -> ${response.status} ${JSON.stringify(body)}`,
    );
  }
  return body["result"] ?? body;
}

async function server(commandText: string): Promise<void> {
  const response = await fetch(`${url}/api/v1/server`, {
    method: "POST",
    headers,
    body: JSON.stringify({ command: commandText, language: "sql" }),
  });
  if (!response.ok)
    throw new Error(`${commandText} -> ${response.status} ${await response.text()}`);
}

async function edgeCounts(database: string): Promise<string> {
  const rows = (await command(
    database,
    "cypher",
    "MATCH ()-[r]->() RETURN type(r) AS t, count(*) AS n",
  )) as Array<{
    t: string;
    n: number;
  }>;
  return JSON.stringify(rows.sort((a, b) => a.t.localeCompare(b.t)));
}

const okfConfig = await loadConfig(workspace);
const roots = resolveRoots(workspace, okfConfig);
const entries = await scanCatalog(roots);
const allRoots = [...new Set([...roots.skill, ...roots.doc, ...roots.agent])];
const bundles = await readBundleMetaAll(allRoots);
const vocabulary = await loadVocabulary(entries, bundles);
const graph = await buildLinkGraph(entries, { roots, bundles, vocabulary });
const input = { graph, ontology: discoverOntology(entries, graph, { bundles, vocabulary }) };
const proj = projection(input);
console.log(
  `workspace ${workspace}: ${entries.length} concepts, ${proj.edges.length} projection edges, types: ${proj.types.join(", ") || "(none)"}`,
);

await server("drop database okf-smoke").catch(() => undefined);
const first = await syncToArcade(input, config);
const summary = first.summary as Record<string, unknown> | undefined;
console.log(
  `sync #1: ${first.vertices} vertices, ${first.edges} edges, created=${first.created}, linesSkipped=${summary?.["linesSkipped"] ?? "?"}`,
);
const second = await syncToArcade(input, config);
console.log(
  `sync #2 (replace): ${second.vertices} vertices, ${second.edges} edges, created=${second.created}`,
);
const verticesInServer = (
  (await command("okf-smoke", "sql", "SELECT count() as n FROM `Concept`")) as Array<{ n: number }>
)[0]!.n;
const edgesInServer = await edgeCounts("okf-smoke");
console.log(`server: ${verticesInServer} vertices in Concept, edges ${edgesInServer}`);

await server("drop database okf-sql").catch(() => undefined);
await server("create database okf-sql");
const script = exportGraph(input, "arcadedb");
await command("okf-sql", "sqlscript", script.replace(/^--.*$/gm, "").replace(/\n{2,}/g, "\n"));
const verticesInSql = (
  (await command("okf-sql", "sql", "SELECT count() as n FROM `Concept`")) as Array<{ n: number }>
)[0]!.n;
const edgesInSql = await edgeCounts("okf-sql");
console.log(`sql export: ${verticesInSql} vertices, edges ${edgesInSql}`);

const ok =
  verticesInServer === first.vertices &&
  verticesInSql === first.vertices &&
  edgesInServer === edgesInSql;
console.log(
  ok
    ? "OK: the live projection and the SQL export match the source graph"
    : "MISMATCH between the projections and the source graph",
);
process.exit(ok ? 0 : 1);
