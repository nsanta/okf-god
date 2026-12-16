// The deterministic gate: does the job's branch pass the repo's checks?
//
// Usage:
//   gate <job-id>            write round-N/checks.md; exit 0 on PASS, 1 on FAIL
//   gate <job-id> --merge    same, as round-N/merge-checks.md (job merge runs it)
//   gate --hook <job-id>     builder nudge: run the checks once and print
//                            {"exit": <code>, "seconds": <n>, "tail": "<last lines>"}
//                            as JSON; exit 0 whenever the checks ran. The
//                            factory-gate extension (pi-factory-os) calls this
//                            when the builder is about to finish and feeds a
//                            failure back.
//
// The gate runs the main checkout's factory/checks.sh inside the job's worktree,
// so a branch can't change the checks it is judged by. It also fails when the
// branch modifies or deletes a file matching config.json `protected_paths`
// (fnmatch patterns, where `*` also matches `/`). Adding new files is fine.
//
// Run by Node directly (type stripping); `gate` beside this file is the launcher.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fail, fnmatch, runCapture, scrubEnv, SENSITIVE_ENV, splitlines } from "./lib.ts";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FACTORY = join(REPO, "factory");
const CONFIG = JSON.parse(readFileSync(join(FACTORY, "config.json"), "utf8"));
const CHECKS = join(FACTORY, "checks.sh");
const TAIL = 80;
const HOOK_TAIL = 40;
/** The gate runs a job branch's code; it never passes the operator's credentials or agent socket. */
const CHILD_ENV = scrubEnv(process.env, SENSITIVE_ENV);

function die(msg: string): never {
  return fail("gate", msg, 2);
}

function git(worktree: string, args: string[]): string {
  const res = runCapture(["git", ...args], { cwd: worktree, env: CHILD_ENV });
  if (res.status !== 0) die(`\`git ${args.join(" ")}\` failed: ${res.stderr.trim()}`);
  return res.stdout;
}

/** Existing files under protected_paths that the branch modified or deleted. */
function protectedChanges(worktree: string): string[] {
  const diff = git(worktree, ["diff", "--name-status", `origin/${CONFIG.base_branch}...HEAD`]);
  const hits: string[] = [];
  for (const line of splitlines(diff)) {
    const [status, ...paths] = line.split("\t");
    if (status === undefined || status.startsWith("A")) continue;
    const old = paths[0]; // for renames and copies, the original path
    if (old === undefined) continue;
    if ((CONFIG.protected_paths as string[]).some((pattern) => fnmatch(old, pattern)))
      hits.push(`${status[0]!} ${old}`);
  }
  return hits;
}

function runChecks(worktree: string): { code: number; log: string; seconds: number } {
  const start = Date.now();
  const res = runCapture(["bash", CHECKS], {
    cwd: worktree,
    timeoutMs: 60 * 60 * 1000,
    env: CHILD_ENV,
  });
  return {
    code: res.status ?? 1,
    log: res.stdout + res.stderr,
    seconds: Math.trunc((Date.now() - start) / 1000),
  };
}

const JOB_ID = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;

function loadJob(jobId: string): { round: number; worktree: string } {
  if (!JOB_ID.test(jobId) || jobId.includes("..")) die(`invalid job id: ${JSON.stringify(jobId)}`);
  const path = join(FACTORY, "jobs", jobId, "job.json");
  if (!existsSync(path)) die(`no job ${jobId}`);
  const job = JSON.parse(readFileSync(path, "utf8"));
  if (job.round < 1 || !existsSync(job.worktree)) die(`${jobId} has no worktree yet`);
  return job;
}

function gate(jobId: string, merge: boolean): never {
  const job = loadJob(jobId);
  const worktree = job.worktree;
  const roundDir = join(FACTORY, "jobs", jobId, `round-${job.round}`);
  const commit = git(worktree, ["rev-parse", "HEAD"]).trim();
  const protectedPaths = protectedChanges(worktree);
  const { code, log, seconds } = runChecks(worktree);
  const verdict = code === 0 && protectedPaths.length === 0 ? "PASS" : "FAIL";
  const name = merge ? "merge-checks" : "checks";
  writeFileSync(join(roundDir, `${name}.log`), log);
  const tail = splitlines(log.trimEnd()).slice(-TAIL).join("\n");
  const summary = [
    `checks.sh ${code === 0 ? "passed" : `failed with exit ${code}`} in ${seconds}s`,
    `Protected paths: ${protectedPaths.length ? "changed: " + protectedPaths.join(", ") : "none changed"}`,
    `Commit ${commit.slice(0, 7)}${merge ? `, synced with the latest ${CONFIG.base_branch} before merging` : ""}`,
  ];
  writeFileSync(
    join(roundDir, `${name}.md`),
    `GATE: ${verdict}\nCOMMIT: ${commit}\n\n## Summary\n${summary.map((s) => `- ${s}`).join("\n")}\n\n` +
      `## Protected paths\n${protectedPaths.length ? protectedPaths.map((p) => `- ${p}`).join("\n") : "None changed."}` +
      `\n\n## checks.sh\nExit ${code} in ${seconds}s. Last ${TAIL} lines of ${name}.log:\n\n\`\`\`\n${tail}\n\`\`\`\n`,
  );
  console.log(
    `GATE: ${verdict} (${jobId} round ${job.round}, checks.sh exit ${code} in ${seconds}s` +
      `${protectedPaths.length ? `, protected paths changed: ${protectedPaths.join(", ")}` : ""})`,
  );
  process.exit(verdict === "PASS" ? 0 : 1);
}

function hook(jobId: string): void {
  const job = loadJob(jobId);
  const { code, log, seconds } = runChecks(job.worktree);
  const tail = splitlines(log.trimEnd()).slice(-HOOK_TAIL).join("\n");
  console.log(JSON.stringify({ job: jobId, exit: code, seconds, tail }));
}

const USAGE = `Usage:
  gate <job-id>            write round-N/checks.md; exit 0 on PASS, 1 on FAIL
  gate <job-id> --merge    same, as round-N/merge-checks.md (job merge runs it)
  gate --hook <job-id>     builder nudge: run the checks once and print
                           {"exit": <code>, "seconds": <n>, "tail": "<last lines>"}
                           as JSON; exit 0 whenever the checks ran. The
                           factory-gate extension (pi-factory-os) calls this
                           when the builder is about to finish and feeds a
                           failure back.

The gate runs the main checkout's factory/checks.sh inside the job's worktree,
so a branch can't change the checks it is judged by. It also fails when the
branch modifies or deletes a file matching config.json \`protected_paths\`
(fnmatch patterns, where \`*\` also matches \`/\`). Adding new files is fine.`;

function main(argv: string[]): void {
  const first = argv[0];
  const second = argv[1];
  if (argv.length === 2 && first === "--hook" && second !== undefined) hook(second);
  else if (argv.length === 1 && first !== undefined && !first.startsWith("-")) gate(first, false);
  else if (argv.length === 2 && first !== undefined && second === "--merge") gate(first, true);
  else die(USAGE);
}

main(process.argv.slice(2));
