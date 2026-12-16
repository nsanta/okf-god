// Shared helpers for the factory CLI scripts (job, gate, route, dashboard).
// Run by Node directly (type stripping), so the imports carry their .ts extensions.

import { spawnSync, type SpawnSyncReturns } from "node:child_process";

/** Default capture limits: 64 MiB of output and a 30-minute wall clock per child. */
export const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

/** Python's str.splitlines(): \n, \r, \r\n, \v, \f, \x1c-\x1e, \x85, \u2028, \u2029. */
export function splitlines(text: string): string[] {
  // oxlint-disable-next-line eslint/no-control-regex -- Python str.splitlines
  return text.split(/\r\n|\n|\r|\v|\f|\x1c|\x1d|\x1e|\x85|\u2028|\u2029/);
}

/** Python's fnmatch.fnmatch: `*` matches anything including `/`, `?` one character, `[seq]`/`[!seq]` classes. */
export function fnmatch(path: string, pattern: string): boolean {
  let source = "^";
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]!;
    if (char === "*") {
      source += ".*";
    } else if (char === "?") {
      source += ".";
    } else if (char === "[") {
      let end = index + 1;
      if (pattern[end] === "!") end++;
      if (pattern[end] === "]") end++;
      while (end < pattern.length && pattern[end] !== "]") end++;
      if (end >= pattern.length) {
        source += "\\[";
      } else {
        let body = pattern.slice(index + 1, end);
        if (body.startsWith("!")) body = `^${body.slice(1)}`;
        source += `[${body.replace(/\\/g, "\\\\")}]`;
        index = end;
      }
    } else {
      source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`${source}$`).test(path);
}

/** Print `<scope>: <message>` to stderr and exit with `code`. */
export function fail(scope: string, msg: string, code = 1): never {
  console.error(`${scope}: ${msg}`);
  process.exit(code);
}

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  /** The spawn error, when the command could not run or timed out. */
  error: NodeJS.ErrnoException | undefined;
}

export interface RunOptions {
  cwd?: string | undefined;
  input?: string | undefined;
  timeoutMs?: number | undefined;
  maxBuffer?: number | undefined;
  /** Normalize CRLF and lone CR to \n, as a Python text-mode subprocess does. */
  text?: boolean | undefined;
}

/** Run a command to completion, capturing its output under bounded time and memory. */
export function runCapture(cmd: readonly string[], opts: RunOptions = {}): RunResult {
  const [file, ...args] = cmd;
  if (file === undefined) throw new Error("runCapture: empty command");
  let res: SpawnSyncReturns<string>;
  try {
    res = spawnSync(file, args, {
      cwd: opts.cwd,
      encoding: "utf8",
      maxBuffer: opts.maxBuffer ?? DEFAULT_MAX_BUFFER,
      timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      input: opts.input ?? "",
    });
  } catch (error) {
    return {
      status: null,
      stdout: "",
      stderr: "",
      error: error as NodeJS.ErrnoException,
    };
  }
  const norm = (text: string | null | undefined): string => {
    const value = text ?? "";
    return opts.text === false ? value : value.replace(/\r\n?/g, "\n");
  };
  return {
    status: res.status,
    stdout: norm(res.stdout),
    stderr: norm(res.stderr),
    error: res.error as NodeJS.ErrnoException | undefined,
  };
}
