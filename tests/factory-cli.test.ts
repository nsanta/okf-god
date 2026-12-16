import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

function run(script: string, args: string[]) {
  return spawnSync(process.execPath, [`factory/bin/${script}.ts`, ...args], {
    encoding: "utf8",
    cwd: process.cwd(),
  });
}

describe("factory CLI job-id validation", () => {
  it("job and gate refuse a path-like job id and write nothing", () => {
    const job = run("job", ["show", "../../outside"]);
    expect(job.status).toBe(1);
    expect(job.stderr).toMatch(/invalid job id/);
    const gate = run("gate", ["../../outside"]);
    expect(gate.status).toBe(2);
    expect(gate.stderr).toMatch(/invalid job id/);
  });

  it("truthy ids still reach the normal not-found path", () => {
    const job = run("job", ["show", "999-absent"]);
    expect(job.status).toBe(1);
    expect(job.stderr).toMatch(/no job 999-absent/);
    const gate = run("gate", ["999-absent"]);
    expect(gate.status).toBe(2);
    expect(gate.stderr).toMatch(/no job 999-absent/);
  });
});
