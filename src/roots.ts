import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { CatalogKind, CatalogRoots } from "./catalog.ts";

/**
 * Per-kind default roots, resolved against a working directory. Mirrors pi's
 * own discovery: project `.pi/` dirs first, then user-level `~/.pi/agent/`,
 * then the Agent Skills/agents spec locations pi also supports. Missing roots
 * are skipped at scan time.
 */
export function defaultRoots(cwd: string): CatalogRoots {
  const home = homedir();
  return {
    skill: [
      join(cwd, ".pi", "skills"),
      join(cwd, ".agents", "skills"),
      join(home, ".pi", "agent", "skills"),
      join(home, ".agents", "skills"),
    ],
    doc: [join(cwd, "docs")],
    agent: [
      join(cwd, ".pi", "agents"),
      join(home, ".pi", "agent", "agents"),
      join(home, ".agents"),
    ],
  };
}

export interface OkfConfig {
  skills?: string[] | undefined;
  docs?: string[] | undefined;
  agents?: string[] | undefined;
  exclude?: string[] | undefined;
  /** Optional graph backend (`backend: "arcadedb"`) for the projection sync. */
  graph?: GraphConfig | undefined;
  /** Where the config was read from: a repo's `.pi/okf.json` or the user's `~/.pi/agent/okf.json`. */
  source?: ConfigSource;
}

export type ConfigSource = "project" | "user";

/** Projection backend settings; secrets (token, password) come from the environment only. */
export interface GraphConfig {
  backend?: string | undefined;
  url?: string | undefined;
  database?: string | undefined;
  user?: string | undefined;
  /** Create the database when missing (default true). */
  create?: boolean | undefined;
}

/**
 * Resolve the effective scan roots: OKF config override
 * (`<cwd>/.pi/okf.json`, else `~/.pi/agent/okf.json`) or the defaults.
 * Config paths may be relative to `cwd` and may start with `~`.
 * Missing or malformed config files are ignored (never throws).
 *
 * A project's `.pi/okf.json` is committed input and untrusted: its root
 * overrides are confined to `cwd` (symlinks included), so a repository cannot
 * widen what `okf_read`/`okf_search` expose outside it. The user-level config
 * (`source: "user"`) may name any path, and the operator can lift the
 * confinement for project configs with `OKF_ALLOW_OUTSIDE_ROOTS=1`.
 */
export function resolveRoots(cwd: string, config?: OkfConfig): CatalogRoots {
  const roots = defaultRoots(cwd);
  if (!config) return roots;

  const confine = config.source !== "user" && process.env["OKF_ALLOW_OUTSIDE_ROOTS"] !== "1";
  const boundary = confine ? realCwd(cwd) : undefined;
  const overridden: CatalogRoots = { ...roots };
  const kinds: CatalogKind[] = ["skill", "doc", "agent"];
  for (const kind of kinds) {
    const paths = config[kind === "skill" ? "skills" : kind === "doc" ? "docs" : "agents"];
    if (Array.isArray(paths) && paths.length > 0) {
      const resolved = paths
        .map((p) => resolvePath(p, cwd))
        .filter(
          (p): p is string =>
            p !== undefined && (boundary === undefined || insideRoot(boundary, p)),
        );
      if (resolved.length > 0) overridden[kind] = resolved;
    }
  }
  return overridden;
}

/** The real path of cwd, or its resolved spelling when it cannot be read. */
function realCwd(cwd: string): string {
  try {
    return realpathSync(cwd);
  } catch {
    return resolve(cwd);
  }
}

/** Whether `target` lies inside `root`; an existing target is resolved first, so symlinks cannot escape. */
function insideRoot(root: string, target: string): boolean {
  const lexical = resolve(target);
  if (!isInside(root, lexical)) return false;
  try {
    return isInside(root, realpathSync(lexical));
  } catch {
    // Not created yet (or unreadable): the lexical check above stands and the scan skips it.
    return true;
  }
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Read the first existing okf.json; returns undefined when absent/invalid. */
export async function loadConfig(cwd: string): Promise<OkfConfig | undefined> {
  const candidates: Array<{ path: string; source: ConfigSource }> = [
    { path: join(cwd, ".pi", "okf.json"), source: "project" },
    { path: join(homedir(), ".pi", "agent", "okf.json"), source: "user" },
  ];
  for (const { path, source } of candidates) {
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
      const config = parsed as Record<string, unknown>;
      return {
        skills: readStringList(config["skills"]),
        docs: readStringList(config["docs"]),
        agents: readStringList(config["agents"]),
        exclude: readStringList(config["exclude"]),
        graph: readGraphConfig(config["graph"]),
        source,
      };
    } catch {
      continue;
    }
  }
  return undefined;
}

/** Extract the `exclude` segments from the loaded config, if any. */
export function configExclude(config: OkfConfig | undefined): string[] {
  const exclude =
    config?.exclude?.filter((segment) => typeof segment === "string" && segment.length > 0) ?? [];
  return exclude;
}

function readStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter(
    (item): item is string => typeof item === "string" && item.trim().length > 0,
  );
  return items;
}

/** Read the `graph` object of okf.json; malformed shapes yield undefined. */
function readGraphConfig(value: unknown): GraphConfig | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const read = (key: string): string | undefined =>
    typeof record[key] === "string" && (record[key] as string).trim().length > 0
      ? (record[key] as string).trim()
      : undefined;
  return {
    backend: read("backend"),
    url: read("url"),
    database: read("database"),
    user: read("user"),
    create: typeof record["create"] === "boolean" ? (record["create"] as boolean) : undefined,
  };
}

function resolvePath(path: string, cwd: string): string | undefined {
  if (typeof path !== "string" || path.trim().length === 0) return undefined;
  let expanded = path.trim();
  if (expanded === "~") return homedir();
  if (expanded.startsWith("~/") || expanded.startsWith("~\\")) {
    expanded = join(homedir(), expanded.slice(2));
  }
  return isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
}
