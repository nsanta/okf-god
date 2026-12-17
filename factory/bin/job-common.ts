/**
 * Shared job-script plumbing: repo paths, config, text formatting, job ids and
 * the per-job files helpers. Imported by `job.ts` and `report.ts` so both read
 * the same definitions.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { fail, splitlines } from "./lib.ts";

export const REPO = resolvePath(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const FACTORY = join(REPO, "factory");
export const JOBS = join(FACTORY, "jobs");
export const BIN = join(FACTORY, "bin");
export const CONFIG = JSON.parse(readFileSync(join(FACTORY, "config.json"), "utf8"));

export type Job = Record<string, any>;
export type Row = string | number;

/** Python's repr() of a string as Python prints it in a message: single quotes, double quotes when it holds `'` and no `"`. */
export function repr(value: unknown): string {
  if (typeof value !== "string") return JSON.stringify(value);
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  const body = value
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")
    .replace(new RegExp(quote, "g"), `\\${quote}`);
  return quote + body + quote;
}

/** re.escape: quote every regular-expression metacharacter. */
export const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** html.escape(s, quote=True). */
export function esc(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

/** `f"{x:.2f}"`. */
export const money = (x: number) => Number(x).toFixed(2);

/** Python's round(x, 2) for the sums the scripts print (half-even on exact ties is not reachable with these floats). */
export const round2 = (x: number) => Math.round(x * 100) / 100;

export function now(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function elapsed(job: Job): string {
  const start = new Date(job.started);
  const end = job.ended ? new Date(job.ended) : new Date();
  const minutes = Math.floor((end.getTime() - start.getTime()) / 60000);
  return minutes >= 60
    ? `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`
    : `${minutes}m`;
}

export function die(msg: string): never {
  return fail("job", msg, 1);
}

/** A job id as `job create` writes it (NNN-slug) or a legacy folder name: one safe path segment. */
export const JOB_ID = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;

export function jobDir(jobId: string): string {
  if (!JOB_ID.test(jobId) || jobId.includes("..")) die(`invalid job id: ${repr(jobId)}`);
  return join(JOBS, jobId);
}

export function firstLine(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8").split("\n")[0]!.trim() : null;
}

/** KEY: value lines at the top of an agent's file, up to the first blank line. */
export function header(path: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of splitlines(readFileSync(path, "utf8"))) {
    if (!line.trim()) break;
    const at = line.indexOf(":");
    const key = at === -1 ? line : line.slice(0, at);
    const value = at === -1 ? "" : line.slice(at + 1);
    fields[key.trim().toUpperCase()] = value.trim();
  }
  return fields;
}

/** Body of a `## heading` section, or null. Python's `\Z` is `(?![\s\S])` here. */
export function section(path: string, heading: string): string | null {
  const m = new RegExp(`^## ${escapeRe(heading)}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m").exec(
    readFileSync(path, "utf8"),
  );
  return m ? m[1]!.trim() : null;
}

export function surfaceOff(surface: string): boolean {
  const row = (CONFIG.surface_reviewers ?? {})[surface];
  return (
    row === null ||
    (typeof row === "object" && !Array.isArray(row) && Object.keys(row).length === 0)
  );
}

/** A surface as intake rated it, with `(off)` when the project turned it off: no reviewer runs for it. */
export function surfaceLabel(surface: string): string {
  return surfaceOff(surface) ? `${surface} (off)` : surface;
}
