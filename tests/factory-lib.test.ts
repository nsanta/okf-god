import { describe, expect, it } from "vitest";
import { fnmatch, runCapture, scrubEnv, splitlines } from "../factory/bin/lib.ts";

describe("factory CLI lib", () => {
  it("splitlines matches Python's line boundaries", () => {
    expect(splitlines("a\nb\r\nc\rd\u2028e")).toEqual(["a", "b", "c", "d", "e"]);
    expect(splitlines("")).toEqual([""]);
  });

  it("fnmatch lets * cross / and supports ? and classes", () => {
    expect(fnmatch("factory/checks.sh", "factory/*")).toBe(true);
    expect(fnmatch("factory/jobs/x.md", "factory/*.md")).toBe(true);
    expect(fnmatch("a/b", "a?b")).toBe(true);
    expect(fnmatch("ab", "a[!x]b")).toBe(false);
    expect(fnmatch("acb", "a[!x]b")).toBe(true);
    expect(fnmatch("src/index.ts", "factory/*")).toBe(false);
  });

  it("runCapture returns stdout/stderr and normalizes newlines", () => {
    const res = runCapture([
      process.execPath,
      "-e",
      "process.stdout.write('a\\r\\nb'); process.stderr.write('err')",
    ]);
    expect(res.status).toBe(0);
    expect(res.stdout).toBe("a\nb");
    expect(res.stderr).toBe("err");
    expect(res.error).toBeUndefined();
  });

  it("runCapture reports a missing command as an error", () => {
    const res = runCapture(["okf-definitely-not-a-command-xyz"]);
    expect(res.status).toBeNull();
    expect(res.error?.code).toBe("ENOENT");
  });

  it("runCapture kills a child that exceeds its timeout", () => {
    const res = runCapture([process.execPath, "-e", "setTimeout(() => {}, 5000)"], {
      timeoutMs: 100,
    });
    expect(res.status).toBeNull();
    expect(res.error?.code).toBe("ETIMEDOUT");
  });
});

describe("scrubEnv", () => {
  it("drops credentials, agent sockets and any OKF_ARCADEDB_* variable", () => {
    const env = {
      PATH: "/usr/bin",
      HOME: "/home/op",
      GH_TOKEN: "ghp_secret",
      GITHUB_TOKEN: "ghp_secret2",
      SSH_AUTH_SOCK: "/tmp/ssh.sock",
      OKF_ARCADEDB_TOKEN: "tok",
      OKF_ARCADEDB_USER: "admin",
      CI: "true",
    };
    expect(scrubEnv(env)).toEqual({ PATH: "/usr/bin", HOME: "/home/op", CI: "true" });
  });

  it("runCapture passes the given environment to the child instead of the parent's", () => {
    const res = runCapture(
      [
        process.execPath,
        "-e",
        "process.stdout.write(`${process.env.GH_TOKEN ?? 'absent'}:${process.env.KEEP ?? ''}`)",
      ],
      { env: scrubEnv({ GH_TOKEN: "secret", KEEP: "yes" }, ["GH_TOKEN"]) },
    );
    expect(res.status).toBe(0);
    expect(res.stdout).toBe("absent:yes");
  });
});
