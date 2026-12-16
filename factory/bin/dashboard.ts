// The dashboard's server: the React dashboard's bundle under factory/dashboard/
// at / (with /job/* and /runs/* falling back to it), the files under factory/ over
// HTTP, and the three listings the page needs as JSON — the job folders, the run
// summaries and one job's markdown files — where `python -m http.server` used to
// serve an HTML index the page scraped.
//
// Usage:
//   dashboard [--port <n>]   serve factory/ at http://127.0.0.1:<port>/ (default 8000;
//                            0 picks a free port); prints the dashboard URL once listening
//
// Any static server can serve the bundle's files; only the listings and the SPA
// fallback need this one. The old dashboard.html is served at /dashboard.html while
// factory/ still holds it, and redirected to / once /factory-install removed it.
// Run by Node directly (type stripping); `dashboard` beside this file is the launcher.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FACTORY = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const JOBS = join(FACTORY, "jobs");
/** The React dashboard's entry, as /factory-install copies the bundle; the old page beside it. */
const BUNDLE_DIR = join(FACTORY, "dashboard");
const BUNDLE = join(BUNDLE_DIR, "index.html");
const OLD_PAGE = join(FACTORY, "dashboard.html");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".log": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

/** Hostnames the dashboard answers to; anything else is a rebinding attempt. */
const ALLOWED_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
/** Strict CSP for the dashboard bundle: its own JS/CSS/fonts, nothing inline-executed. */
const BUNDLE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
  "font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; " +
  "frame-ancestors 'none'";
/**
 * CSP for generated pages (job reports): they are projections of untrusted issue
 * text with inline styles and pinned CDN scripts, so they run sandboxed in an
 * opaque origin — scripts render the page, but cannot read the /jobs/ listings.
 */
const REPORT_CSP =
  "sandbox allow-scripts allow-popups; default-src 'none'; " +
  "script-src 'unsafe-inline' https://cdn.jsdelivr.net; " +
  "style-src 'unsafe-inline' https://cdn.jsdelivr.net; " +
  "img-src data: https: blob:; font-src data: https://cdn.jsdelivr.net; " +
  "worker-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const USAGE = `Usage:
  dashboard [--port <n>]   serve factory/ at http://127.0.0.1:<port>/ (default 8000;
                            0 picks a free port); prints the dashboard URL once listening`;

function die(msg: string): never {
  console.error(`dashboard: ${msg}`);
  process.exit(2);
}

/** Every `.md` under `dir`, as posix paths relative to it, sorted; symlinks are not followed. */
function markdownFiles(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    let info: ReturnType<typeof lstatSync>;
    try {
      info = lstatSync(path);
    } catch {
      continue;
    }
    if (info.isDirectory()) out.push(...markdownFiles(path, `${prefix}${name}/`));
    else if (info.isFile() && name.endsWith(".md")) out.push(`${prefix}${name}`);
  }
  return out;
}

/** Whether `target` resolves (symlinks included) inside `base`; false when either is unreadable. */
export function isContained(base: string, target: string): boolean {
  let realBase: string;
  let realTarget: string;
  try {
    realBase = realpathSync(base);
    realTarget = realpathSync(target);
  } catch {
    return false;
  }
  const rel = relative(realBase, realTarget);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** The security headers every response carries. */
function baseHeaders(): Record<string, string> {
  return {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
  };
}

/** Whether the request's Host (and, when sent, Origin) names this loopback dashboard. */
export function hostAllowed(req: IncomingMessage): boolean {
  const host = req.headers.host;
  if (typeof host !== "string") return false;
  const match = /^(\[[^\]]+\]|[^:]+)(?::\d+)?$/.exec(host.trim().toLowerCase());
  const hostname = match?.[1];
  if (hostname === undefined || !ALLOWED_HOSTS.has(hostname)) return false;
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      return false;
    }
    if (parsed.protocol !== "http:" || parsed.host.toLowerCase() !== host.trim().toLowerCase())
      return false;
  }
  return true;
}

/** Folders with a job.json, sorted; `_runs` and anything else without one is not a job. */
function jobIds(): string[] {
  if (!existsSync(JOBS)) return [];
  return readdirSync(JOBS)
    .sort()
    .filter((name) => !name.startsWith("_") && existsSync(join(JOBS, name, "job.json")));
}

/** The run summaries in jobs/_runs/, newest first. */
function runSummaries(): string[] {
  const dir = join(JOBS, "_runs");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^run-\d{8}T\d{6}Z\.html$/.test(name))
    .map((name) => ({ name, mtime: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime || (a.name < b.name ? 1 : -1))
    .map((r) => r.name);
}

function json(res: ServerResponse, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(200, {
    ...baseHeaders(),
    "Content-Type": TYPES[".json"],
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
  });
  res.end(text);
}

function notFound(res: ServerResponse, what: string): void {
  res.writeHead(404, { ...baseHeaders(), "Content-Type": "text/plain; charset=utf-8" });
  res.end(`no ${what} here\n`);
}

function forbidden(res: ServerResponse, what: string): void {
  res.writeHead(403, { ...baseHeaders(), "Content-Type": "text/plain; charset=utf-8" });
  res.end(`forbidden: ${what}\n`);
}

/**
 * A file's bytes, with its type; the method's HEAD leaves the body out.
 * `base` is the directory the file must resolve inside (symlinks included);
 * `csp` is the Content-Security-Policy for HTML responses.
 */
function sendFile(
  req: IncomingMessage,
  res: ServerResponse,
  target: string,
  base: string,
  csp: string = REPORT_CSP,
): void {
  if (!isContained(base, target) || !statSync(target, { throwIfNoEntry: false })?.isFile()) {
    notFound(res, "such file");
    return;
  }
  const body = readFileSync(target);
  const type = TYPES[extname(target)] ?? "application/octet-stream";
  const headers: Record<string, string> = {
    ...baseHeaders(),
    "Content-Type": type,
    "Content-Length": String(body.length),
  };
  if (type.startsWith("text/html")) headers["Content-Security-Policy"] = csp;
  res.writeHead(200, headers);
  res.end(req.method === "HEAD" ? undefined : body);
}

export function serve(req: IncomingMessage, res: ServerResponse): void {
  if (!hostAllowed(req)) return forbidden(res, "host");
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { ...baseHeaders(), Allow: "GET, HEAD" });
    res.end();
    return;
  }
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
  } catch {
    return notFound(res, "such path");
  }
  // The three listings the page reads, in place of the indexes it scraped.
  if (pathname === "/jobs/") return json(res, { jobs: jobIds() });
  if (pathname === "/jobs/_runs/") return json(res, { runs: runSummaries() });
  const job = /^\/jobs\/([^/]+)\/$/.exec(pathname);
  const jobId = job?.[1];
  if (jobId !== undefined && /^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(jobId)) {
    const dir = join(JOBS, jobId);
    if (!existsSync(dir)) return notFound(res, "such job");
    return json(res, { files: markdownFiles(dir) });
  }
  // The bundle's entry at /, and as a fixed fallback for the app's own routes (/job/<id>, and
  // /runs/<id> when phase 2 adds it): the request path is never resolved into a file.
  if (
    pathname === "/" ||
    pathname === "/job" ||
    pathname.startsWith("/job/") ||
    pathname === "/runs" ||
    pathname.startsWith("/runs/")
  ) {
    return sendFile(req, res, BUNDLE, BUNDLE_DIR, BUNDLE_CSP);
  }
  // The bundle's assets, at /assets/ as its index.html names them (root-relative on the site):
  // its own hashed files and fonts, resolved under factory/dashboard/ and nowhere else.
  if (pathname.startsWith("/assets/")) {
    const asset = resolve(BUNDLE_DIR, `.${pathname}`);
    if (!isContained(BUNDLE_DIR, asset)) return notFound(res, "such file");
    return sendFile(req, res, asset, BUNDLE_DIR, BUNDLE_CSP);
  }
  // The old page, while factory/ still holds it; else on to the board, with a redirect phase 3 can settle.
  if (pathname === "/dashboard.html") {
    if (!existsSync(OLD_PAGE)) {
      res.writeHead(302, { Location: "/" });
      res.end();
      return;
    }
    return sendFile(req, res, OLD_PAGE, FACTORY);
  }
  const target = resolve(FACTORY, `.${pathname}`);
  if (!isContained(FACTORY, target)) return notFound(res, "such file");
  sendFile(req, res, target, FACTORY);
}

function main(argv: string[]): void {
  let port = 8000;
  const first = argv[0];
  if (
    argv.length === 2 &&
    first !== undefined &&
    (first === "--port" || first.startsWith("--port="))
  ) {
    const value = first.startsWith("--port=") ? first.slice(7) : argv[1];
    if (value === undefined || !/^\d+$/.test(value)) die(USAGE);
    port = Number(value);
  } else if (argv.length !== 0) {
    die(USAGE);
  }
  const server = createServer(serve);
  server.listen(port, "127.0.0.1", () => {
    const address = server.address();
    const actual = typeof address === "object" && address ? address.port : port;
    console.log(`http://127.0.0.1:${actual}/`);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2));
}
