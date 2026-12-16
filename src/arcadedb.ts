/**
 * Project the knowledge graph into an ArcadeDB server (opt-in).
 *
 * ArcadeDB is a separate process: the engine embeds on the JVM or in Python,
 * never in Node, so okf-god talks to it over HTTP/JSON as a client. The
 * projection is a derived view, never the source of truth: `/okf-sync`
 * replaces it wholesale so it always converges to the files, and nothing
 * flows back from the server into the bundle.
 *
 * Wire contract, verified against the official `@arcadedb/driver` 0.4.0:
 *
 * - `GET /api/v1/exists/{database}` → `{ result: boolean }`;
 * - `POST /api/v1/server` with `{ command: "create database <name>", language: "sql" }`;
 * - `POST /api/v1/command/{database}` with `{ language, command, params? }`
 *   (`sqlscript` runs several statements as one script);
 * - `POST /api/v1/batch/{database}`, `Content-Type: application/x-ndjson`, one
 *   JSON object per line: `{"@type":"vertex","@class":…,"@id":…, …props}` for
 *   every vertex first, then `{"@type":"edge","@class":…,"@from":…,"@to":…, …props}`
 *   whose `@from`/`@to` are the temporary ids of the same payload.
 *
 * Authentication: an API token (`Authorization: Bearer`) read from the
 * environment, or basic user/password from the environment. Secrets never
 * come from the config file. Errors carry the server's status and message,
 * never the token.
 */
import type { ExportInput, Projection } from "./export.ts";
import { EXPORT_FILE_NAMES, arcadeEdgeTypeName, arcadeTypeName, projection } from "./export.ts";
import type { OkfConfig } from "./roots.ts";

export interface ArcadeConfig {
  /** Server base URL, without a trailing slash. */
  url: string;
  database: string;
  user?: string;
  password?: string;
  /** API token; from the environment only. */
  token?: string;
  /** Create the database when it does not exist (default true). */
  create?: boolean;
}

export const ARCADEDB_TOKEN_ENV = "OKF_ARCADEDB_TOKEN";
export const ARCADEDB_PASSWORD_ENV = "OKF_ARCADEDB_PASSWORD";

/** A database name that is safe inside the `create database <name>` statement and a URL path. */
export const ARCADEDB_DATABASE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/** Per-request timeout for every HTTP call to the server. */
export const ARCADEDB_TIMEOUT_MS = 10_000;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * Validate a server URL: `https://` anywhere, plain `http://` only on a
 * loopback host (a remote server must be encrypted, since a bearer or basic
 * credential travels on every call). Returns undefined when unusable.
 */
export function arcadeUrlProblem(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "is not a valid URL";
  }
  if (parsed.protocol === "https:") return undefined;
  if (parsed.protocol !== "http:") return `must be http:// or https://, not ${parsed.protocol}`;
  if (LOOPBACK_HOSTS.has(parsed.hostname)) return undefined;
  return "must use https:// unless the host is loopback (localhost, 127.0.0.1 or ::1)";
}

/** Why a config cannot be synced, or undefined when it is safe to send credentials to. */
export function arcadeConfigProblem(config: ArcadeConfig): string | undefined {
  const urlProblem = arcadeUrlProblem(config.url);
  if (urlProblem) return `graph.url ${urlProblem}`;
  if (!ARCADEDB_DATABASE_NAME.test(config.database)) {
    return `graph.database "${config.database}" must match ${ARCADEDB_DATABASE_NAME.source}`;
  }
  return undefined;
}

/**
 * Read `graph.backend = "arcadedb"` out of `.pi/okf.json`. Returns undefined
 * when no ArcadeDB backend is configured, the url/database are missing, or
 * either fails validation (`arcadeConfigProblem`): the project file is
 * untrusted input, so it can never point a credentialed sync at an arbitrary
 * host or smuggle SQL through the database name. `token` and `password` are
 * ignored in the file: they come from the environment (`OKF_ARCADEDB_TOKEN`,
 * `OKF_ARCADEDB_PASSWORD`).
 */
export function readArcadeConfig(
  config: OkfConfig | undefined,
  env: Record<string, string | undefined> = process.env,
): ArcadeConfig | undefined {
  const graph = config?.graph;
  if (!graph || graph.backend !== "arcadedb") return undefined;
  const url = typeof graph.url === "string" ? graph.url.trim().replace(/\/+$/, "") : "";
  const database = typeof graph.database === "string" ? graph.database.trim() : "";
  if (url.length === 0 || database.length === 0) return undefined;
  const result: ArcadeConfig = { url, database, create: graph.create !== false };
  const user = typeof graph.user === "string" ? graph.user.trim() : "";
  if (user.length > 0) result.user = user;
  if (arcadeConfigProblem(result)) return undefined;
  const password = env[ARCADEDB_PASSWORD_ENV];
  if (password) result.password = password;
  const token = env[ARCADEDB_TOKEN_ENV];
  if (token) result.token = token;
  return result;
}

export interface SyncResult {
  database: string;
  vertices: number;
  edges: number;
  /** True when the database was created by this sync. */
  created: boolean;
  /** The server's batch summary, as returned. */
  summary: unknown;
}

export interface SyncDeps {
  /** `fetch` override (defaults to the global); useful for tests. */
  fetch?: typeof fetch;
}

type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

export async function syncToArcade(
  input: ExportInput,
  config: ArcadeConfig,
  deps: SyncDeps = {},
): Promise<SyncResult> {
  const problem = arcadeConfigProblem(config);
  if (problem) throw new Error(`Refusing to sync: ${problem}.`);
  const doFetch: Fetch =
    deps.fetch ?? ((input: string | URL, init?: RequestInit) => globalThis.fetch(input, init));
  const headers: Record<string, string> = { Accept: "application/json" };
  if (config.token) headers["Authorization"] = `Bearer ${config.token}`;
  else if (config.user && config.password) {
    // Buffer, not btoa: a non-Latin-1 password must not crash the sync.
    const credentials = Buffer.from(`${config.user}:${config.password}`, "utf8").toString("base64");
    headers["Authorization"] = `Basic ${credentials}`;
  }

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    contentType?: string,
  ): Promise<unknown> => {
    const init: RequestInit = {
      method,
      headers: { ...headers },
      signal: AbortSignal.timeout(ARCADEDB_TIMEOUT_MS),
    };
    if (body !== undefined) {
      init.body = typeof body === "string" ? body : JSON.stringify(body);
      (init.headers as Record<string, string>)["Content-Type"] = contentType ?? "application/json";
    }
    const response = await doFetch(`${config.url}${path}`, init);
    const text = await response.text();
    let parsed: unknown = undefined;
    try {
      parsed = text.length > 0 ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    if (!response.ok) {
      const detail =
        typeof parsed === "object" && parsed !== null
          ? ((parsed as Record<string, unknown>)["error"] ??
            (parsed as Record<string, unknown>)["detail"])
          : undefined;
      const message = typeof detail === "string" ? detail : text.slice(0, 200);
      throw new Error(
        `ArcadeDB ${response.status} ${method} ${path}: ${message || response.statusText}`,
      );
    }
    return parsed;
  };

  // 1. Database: create it when missing and allowed.
  const existsBody = await call("GET", `/api/v1/exists/${encodeURIComponent(config.database)}`);
  const exists = Boolean(
    typeof existsBody === "object" && existsBody !== null
      ? (existsBody as Record<string, unknown>)["result"]
      : false,
  );
  let created = false;
  if (!exists) {
    if (!config.create) {
      throw new Error(
        `ArcadeDB database "${config.database}" does not exist on ${config.url} (create is false).`,
      );
    }
    await call("POST", "/api/v1/server", {
      command: `create database ${config.database}`,
      language: "sql",
    });
    created = true;
  }

  // 2. Schema, then clear the previous projection so it converges to the files.
  const proj = projection(input);
  const schema = [
    // ArcadeDB 26.x grammar: IF NOT EXISTS follows the type name (verified on a live server).
    "CREATE VERTEX TYPE `Concept` IF NOT EXISTS;",
    ...proj.types.map(
      (type) => `CREATE VERTEX TYPE \`${arcadeTypeName(type)}\` IF NOT EXISTS EXTENDS \`Concept\`;`,
    ),
    ...proj.kinds.map((kind) => `CREATE EDGE TYPE \`${arcadeEdgeTypeName(kind)}\` IF NOT EXISTS;`),
  ];
  await call("POST", `/api/v1/command/${encodeURIComponent(config.database)}`, {
    language: "sqlscript",
    command: schema.join("\n"),
  });
  await call("POST", `/api/v1/command/${encodeURIComponent(config.database)}`, {
    language: "sql",
    command: "DELETE FROM `Concept`",
  });

  // 3. Bulk load: every vertex before any edge, edges reference the same payload's ids.
  const summary = await call(
    "POST",
    `/api/v1/batch/${encodeURIComponent(config.database)}`,
    batchLines(proj),
    "application/x-ndjson",
  );
  return {
    database: config.database,
    vertices: proj.vertices.length,
    edges: proj.edges.length,
    created,
    summary,
  };
}

/** The NDJSON body of one batch load: vertices first, then edges. */
export function batchLines(proj: Projection): string {
  const lines: string[] = [];
  for (const vertex of proj.vertices) {
    const entry = vertex.entry;
    lines.push(
      JSON.stringify({
        "@type": "vertex",
        "@class": arcadeTypeName(vertex.type),
        "@id": vertex.id,
        id: vertex.id,
        kind: entry.kind,
        name: entry.name,
        okf_type: vertex.type || null,
        title: entry.title ?? null,
        description: entry.description || null,
        status: entry.status ?? null,
        trust_tier: entry.trustTier ?? null,
        stale_after: entry.staleAfter ?? null,
        section: entry.section ?? null,
        superseded_by: entry.supersededBy ?? null,
        path: entry.path,
        tags: entry.tags,
      }),
    );
  }
  for (const edge of proj.edges) {
    lines.push(
      JSON.stringify({
        "@type": "edge",
        "@class": arcadeEdgeTypeName(edge.kind),
        "@from": edge.from,
        "@to": edge.to,
        carrier: edge.first.carrier,
        carriers: edge.carriers,
        kind_source: edge.first.kindSource ?? null,
        occurrences: edge.occurrences,
        line: edge.lines[0] ?? null,
        lines: edge.lines,
        ...edgeScalarProps(edge.first),
      }),
    );
  }
  return `${lines.join("\n")}\n`;
}

function edgeScalarProps(edge: Projection["edges"][number]["first"]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(edge.props ?? {})) {
    if (["type", "predicate", "rel", "relation", "target"].includes(key)) continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      result[`p_${key.replace(/[^A-Za-z0-9_]/g, "_")}`] = value;
    }
  }
  return result;
}

export { EXPORT_FILE_NAMES };
