// Map intake's risk and surfaces to the job's reviewer set and models.
//
// Usage:
//   route <job-id>
//
// Reads `risk` and `surfaces` from intake.md (through job.json), looks them up in
// config.json's `routing` and `surface_reviewers` tables, and records the result
// in job.json under `agents.reviewers` with `job agents`. When config.json's
// `egm.code_review` names personas for the risk, it also adds the `goldfish`
// reviewer and records the personas under `egm.review_personas`: the orchestrator
// serves that reviewer with egm_goldfish, not with an agent. Every model is `inherit`
// (the orchestrator's own model at spawn time), `provider/id` or `provider/id:level`;
// `job check` validates them and `job models` shows and changes them. `job sync`
// keeps the recorded values current with config.json. Prints the set.
//
// Run by Node directly (type stripping); `route` beside this file is the launcher.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fail, runCapture } from "./lib.ts";

const FACTORY = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = JSON.parse(readFileSync(join(FACTORY, "config.json"), "utf8"));

function die(msg: string): never {
  return fail("route", msg, 1);
}

function job(args: string[]): string {
  const res = runCapture([join(FACTORY, "bin", "job"), ...args]);
  if (res.status !== 0) die((res.stderr || res.stdout || String(res.error?.message ?? "")).trim());
  return res.stdout;
}

function main(argv: string[]): void {
  if (argv.length !== 1) die("usage: route <job-id>");
  const jobId = argv[0];
  if (jobId === undefined) die("usage: route <job-id>");
  job(["sync", jobId]);
  const jobJson = JSON.parse(readFileSync(join(FACTORY, "jobs", jobId, "job.json"), "utf8"));
  const intake = jobJson.intake ?? die(`${jobId} has no intake.md`);
  const risk =
    CONFIG.routing[intake.risk] ??
    die(
      `risk '${intake.risk}' isn't in config.json routing (${Object.keys(CONFIG.routing).join(", ")})`,
    );
  const reviewers: Record<string, string> = { ...risk };
  for (const surface of intake.surfaces as string[]) {
    const extra = CONFIG.surface_reviewers[surface];
    if (extra === undefined) {
      die(
        `surface '${surface}' isn't in config.json surface_reviewers (${Object.keys(CONFIG.surface_reviewers).join(", ")})`,
      );
    }
    Object.assign(reviewers, extra);
  }
  const spec: { reviewers: Record<string, string>; egm?: { review_personas: string[] } } = {
    reviewers,
  };
  const lens: string[] = (JSON.parse(job(["egm-config"])).code_review ?? {})[intake.risk] ?? [];
  if (lens.length) {
    reviewers.goldfish = "egm";
    spec.egm = { review_personas: [...lens] };
  }
  job(["agents", jobId, JSON.stringify(spec)]);
  console.log(
    `${jobId}: reviewers ${Object.entries(reviewers)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ")}`,
  );
}

main(process.argv.slice(2));
