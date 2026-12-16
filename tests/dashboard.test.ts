import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isContained } from "../factory/bin/dashboard.ts";

describe("dashboard containment", () => {
  it("accepts a file inside the base and rejects one outside", () => {
    const base = mkdtempSync(join(tmpdir(), "okf-dash-"));
    try {
      const inside = join(base, "index.html");
      const outside = join(base, "..", "okf-dash-outside.html");
      writeFileSync(inside, "ok");
      writeFileSync(outside, "no");
      expect(isContained(base, inside)).toBe(true);
      expect(isContained(base, outside)).toBe(false);
      rmSync(outside, { force: true });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("rejects a symlink inside the base that points outside it", () => {
    const base = mkdtempSync(join(tmpdir(), "okf-dash-"));
    try {
      const inner = join(base, "factory");
      const outside = join(base, "outside");
      mkdirSync(inner);
      mkdirSync(outside);
      writeFileSync(join(outside, "secret.md"), "secret");
      symlinkSync(join(outside, "secret.md"), join(inner, "leak.md"));
      expect(isContained(inner, join(inner, "leak.md"))).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("returns false for a missing target", () => {
    const base = mkdtempSync(join(tmpdir(), "okf-dash-"));
    try {
      expect(isContained(base, join(base, "absent"))).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function startServer(): Promise<{ child: ChildProcess; port: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["factory/bin/dashboard.ts", "--port", "0"], {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("dashboard did not print its URL"));
    }, 5000);
    child.stdout!.on("data", (chunk: Buffer) => {
      out += chunk.toString();
      const match = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(out);
      if (match) {
        clearTimeout(timer);
        resolve({ child, port: Number(match[1]) });
      }
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function get(port: number, path: string, headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "GET", headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    req.on("error", reject);
    req.end();
  });
}

describe("dashboard HTTP server", () => {
  let child: ChildProcess | undefined;

  afterEach(() => {
    child?.kill();
    child = undefined;
  });

  it("serves the bundle with CSP and hardening headers and rejects foreign hosts", async () => {
    const started = await startServer();
    child = started.child;
    const port = started.port;

    const index = await get(port, "/");
    expect(index.status).toBe(200);
    expect(String(index.headers["content-security-policy"])).toContain("default-src 'self'");
    expect(index.headers["x-content-type-options"]).toBe("nosniff");
    expect(index.headers["x-frame-options"]).toBe("DENY");
    expect(index.headers["referrer-policy"]).toBe("no-referrer");

    const jobs = await get(port, "/jobs/");
    expect(jobs.status).toBe(200);
    expect(JSON.parse(jobs.body)).toHaveProperty("jobs");

    const rebinding = await get(port, "/", { Host: "evil.example" });
    expect(rebinding.status).toBe(403);

    const crossOrigin = await get(port, "/", {
      Host: `127.0.0.1:${port}`,
      Origin: "http://evil.example",
    });
    expect(crossOrigin.status).toBe(403);

    const escape = await get(port, "/..%2f..%2fsrc%2findex.ts");
    expect(escape.status).toBe(404);

    const sameOrigin = await get(port, "/jobs/", {
      Host: `127.0.0.1:${port}`,
      Origin: `http://127.0.0.1:${port}`,
    });
    expect(sameOrigin.status).toBe(200);
  }, 10_000);
});
