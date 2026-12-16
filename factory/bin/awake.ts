// Hold a logind sleep lock while a factory run is active.
//
// Usage:
//   awake <job-id>...   hold a block-mode `sleep` lock for these jobs and return at once with
//                       one line: `awake: sleep inhibited for <id> <id>… (pid N)` when holding,
//                       `awake: not holding sleep: <reason>` when not; exit 0 either way
//   awake stop          end every holder this checkout's helper started: `awake: stopped <n>`,
//                       `awake: none running`, or `awake: could not stop <pid>` (exit 1)
//
// The lock belongs to the session that runs /factory, not to a job: the orchestrator starts
// the helper before its first spawn, restarts it as the set of running jobs changes and
// stops it when the run ends; `job` and job.json know nothing of it. A start call is one
// process, the starter: it spawns the holder (this script as `awake --hold <ids>`) detached,
// in its own session with its output ignored but for one pipe back, and returns once the
// holder has said what became of the lock. The holder runs
// `systemd-inhibit --what=sleep --who=pi-factory --why=<ids> sleep infinity`; still running
// after a short grace period means holding, since a refusal is an immediate exit. N, the
// holder, is what a human at the keyboard signals (`kill N`) and what `awake stop` finds, by
// a command line that names this script's absolute path, so another checkout's holder is
// never signalled. SIGTERM or SIGINT ends the holder with exit 0 and leaves neither
// systemd-inhibit nor its sleep behind; when systemd-inhibit ends on its own, so does the
// holder (exit 1). With no systemd-inhibit on the PATH (macOS, a container) or a lock logind
// refuses, the run goes on without one. Reads nothing but its arguments and PATH; writes
// no file.
//
// Run by Node directly (type stripping); `awake` beside this file is the launcher.

import { spawn } from "node:child_process";
import { closeSync, readdirSync, readFileSync, writeSync } from "node:fs";
import { constants } from "node:os";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
/** The holder's form on its command line: this script, then `--hold`, then the ids. */
const HOLD = "--hold";
const USAGE = "usage: awake <job-id>... | awake stop";
/** systemd-inhibit still running this long after it started holds the lock: a refusal exits at once. */
const GRACE = 500;
/** A SIGTERM systemd-inhibit hasn't answered this long later: the holder kills its whole process group. */
const FORCE = 2_000;
/** The start call's ceiling, whatever the holder did. */
const BOUND = 5_000;
/** How long `awake stop` waits for a signalled holder before it says it couldn't. */
const STOP_WAIT = 5_000;

function die(msg: string): never {
  console.error(`awake: ${msg}`);
  process.exit(2);
}

/** A job id as `job` builds it (`slugify`: `[a-z0-9-]` only, after the issue's number). */
const isJobId = (word: string): boolean => /^[a-z0-9][a-z0-9-]*$/.test(word);

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Whether `pid` has ended. A zombie has (it holds no lock): a holder the starter left behind
 * is reaped by init, or by whatever subreaper runs above it. */
function gone(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const state = stat[stat.lastIndexOf(")") + 2];
    return state === "Z" || state === "X";
  } catch {
    /* ended already, or no /proc: the kernel is asked below */
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (e: any) {
    return e.code === "ESRCH";
  }
}

/** Every holder this checkout's helper started: a `node <this script> --hold …` process. */
function holders(): number[] {
  let entries: string[];
  try {
    entries = readdirSync("/proc");
  } catch {
    return []; // no /proc (macOS): nothing to find
  }
  const pids: number[] = [];
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let argv: string[];
    try {
      argv = readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0").filter(Boolean);
    } catch {
      continue; // it ended since the listing
    }
    if (argv[1] === SELF && argv[2] === HOLD) pids.push(Number(entry));
  }
  return pids;
}

/** What systemd-inhibit did when it ended: `exited <code>` or `was killed by signal <n>`,
 * then the first line of its stderr. */
function ended(code: number | null, signal: NodeJS.Signals | null, stderr: string): string {
  const what =
    signal !== null ? `was killed by signal ${constants.signals[signal]}` : `exited ${code}`;
  const first = stderr.split("\n")[0]?.trim();
  return `systemd-inhibit ${what}${first ? `: ${first}` : ""}`;
}

/** `awake stop`: SIGTERM every holder, wait a few seconds, say what became of them. */
function stop(): void {
  const pids = holders();
  if (pids.length === 0) {
    console.log("awake: none running");
    return;
  }
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* it ended since the listing */
    }
  }
  const deadline = Date.now() + STOP_WAIT;
  let left = pids;
  while (left.length > 0 && Date.now() < deadline) {
    sleep(50);
    left = left.filter((pid) => !gone(pid));
  }
  if (left.length > 0) {
    for (const pid of left) console.log(`awake: could not stop ${pid}`);
    process.exitCode = 1;
    return;
  }
  console.log(`awake: stopped ${pids.length}`);
}

/** The holder: keep the lock until a signal, or until systemd-inhibit ends. Tells the starter
 * what became of the lock over fd 3, its one pipe, then closes it. */
function hold(ids: string[]): void {
  let confirmed = false; // ran past the grace period: the lock is held
  let stopping = false; // a signal ended it: the holder's own doing, so it exits 0
  let stderr = "";
  const inhibit = spawn(
    "systemd-inhibit",
    ["--what=sleep", "--who=pi-factory", `--why=${ids.join(" ")}`, "sleep", "infinity"],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  inhibit.stderr?.setEncoding("utf8");
  inhibit.stderr?.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(0, 4096);
  });
  const tell = (report: Record<string, number | string>): void => {
    try {
      writeSync(3, `${JSON.stringify(report)}\n`);
      closeSync(3);
    } catch {
      /* the starter is gone: nobody waits for the line */
    }
  };
  inhibit.on("error", (e: NodeJS.ErrnoException) => {
    tell({
      notHolding:
        e.code === "ENOENT"
          ? "systemd-inhibit is not on the PATH"
          : `systemd-inhibit could not start: ${e.message}`,
    });
    process.exit(1);
  });
  inhibit.on("exit", (code, signal) => {
    if (!confirmed && !stopping) tell({ notHolding: ended(code, signal, stderr) });
    // The lock went with systemd-inhibit: a holder without one never lingers.
    process.exit(stopping ? 0 : 1);
  });
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      stopping = true;
      if (inhibit.pid === undefined) return process.exit(0);
      inhibit.kill("SIGTERM"); // systemd-inhibit takes its sleep with it; `exit` above ends this holder
      setTimeout(() => {
        // It didn't: the whole process group goes, this holder with it, so the sleep is never orphaned.
        try {
          process.kill(-process.pid, "SIGKILL");
        } catch {
          process.exit(1);
        }
      }, FORCE);
    });
  }
  setTimeout(() => {
    if (inhibit.exitCode !== null || inhibit.signalCode !== null) return;
    confirmed = true;
    tell({ pid: process.pid });
  }, GRACE);
}

/** The start call: spawn the holder, repeat what it says in one line, exit 0 whatever that was. */
function start(ids: string[]): void {
  const holder = spawn(process.execPath, [SELF, HOLD, ...ids], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "pipe"],
  });
  const channel = holder.stdio[3] as Readable | null; // the pipe the holder reports on
  let text = ""; // the holder's line
  let notHolding: string | null = null; // a reason of the starter's own
  let done = false;
  const bound = setTimeout(() => {
    notHolding = `the holder didn't answer within ${BOUND / 1000} s`;
    finish();
  }, BOUND);
  function finish(): void {
    if (done) return;
    done = true;
    clearTimeout(bound);
    holder.unref();
    channel?.destroy();
    const line = text.split("\n")[0];
    let report: { pid?: number; notHolding?: string } | null = null;
    if (line) {
      try {
        report = JSON.parse(line);
      } catch {
        /* not the holder's line */
      }
    }
    if (report?.pid !== undefined) {
      console.log(`awake: sleep inhibited for ${ids.join(" ")} (pid ${report.pid})`);
      return;
    }
    // Not holding: the holder is gone or going, and its process group with it, so nothing
    // lingers without a confirmed lock.
    if (holder.pid !== undefined) {
      try {
        process.kill(-holder.pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
    console.log(
      `awake: not holding sleep: ${notHolding ?? report?.notHolding ?? "the holder ended before it could confirm the lock"}`,
    );
  }
  holder.on("error", (e) => {
    notHolding = `the holder could not start: ${e.message}`;
    finish();
  });
  channel?.setEncoding("utf8");
  channel?.on("data", (chunk: string) => {
    text += chunk;
    finish();
  });
  channel?.on("end", finish);
}

function main(argv: string[]): void {
  const [first, ...rest] = argv;
  if (first === "stop") {
    if (rest.length > 0) die(USAGE);
    return stop();
  }
  if (first === HOLD) {
    if (rest.length === 0 || !rest.every(isJobId)) die(USAGE);
    return hold(rest);
  }
  if (argv.length === 0 || !argv.every(isJobId)) die(USAGE);
  return start(argv);
}

main(process.argv.slice(2));
