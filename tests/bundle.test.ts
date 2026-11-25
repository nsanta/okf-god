import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bundleAllowsRootFallback, readBundleMeta, versionAtLeast } from "../src/bundle.ts";

const FIXTURES = mkdtempSync(join(tmpdir(), "okf-bundle-"));
afterAll(() => {
  rmSync(FIXTURES, { recursive: true, force: true });
});

function write(relPath: string, content: string): void {
  const full = join(FIXTURES, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
}

describe("readBundleMeta (OKF v0.3 §8.1)", () => {
  it("reads okf_version, title, description, license, and extension keys from the root index.md frontmatter", async () => {
    write(
      "md/docs/index.md",
      [
        "---",
        'okf_version: "0.3"',
        "title: Acme retail analytics",
        "description: Tables and metrics for sales questions.",
        "license: CC-BY-4.0",
        "x-acme-owner: team:data",
        "---",
        "# Index",
        "",
        "* [Orders](orders.md) - one row per order",
      ].join("\n"),
    );
    const meta = await readBundleMeta(join(FIXTURES, "md/docs"));
    expect(meta).toMatchObject({
      okfVersion: "0.3",
      title: "Acme retail analytics",
      description: "Tables and metrics for sales questions.",
      license: "CC-BY-4.0",
    });
    expect(meta?.path).toBe(join(FIXTURES, "md/docs/index.md"));
    expect(meta?.root).toBe(join(FIXTURES, "md/docs"));
    // Extension keys are preserved untouched (§4.1): consumers never reject them.
    expect(meta?.data["x-acme-owner"]).toBe("team:data");
  });

  it("returns undefined when the bundle root has no index file", async () => {
    mkdirSync(join(FIXTURES, "none/docs"), { recursive: true });
    expect(await readBundleMeta(join(FIXTURES, "none/docs"))).toBeUndefined();
  });

  it("returns undefined for a root index.md without frontmatter (§8: subdirectory indexes carry none)", async () => {
    write("plain/docs/index.md", "# Listing\n\n* [A](a.md)\n");
    expect(await readBundleMeta(join(FIXTURES, "plain/docs"))).toBeUndefined();
  });

  it("tolerates a bare YAML scalar for okf_version (producers SHOULD quote, not MUST)", async () => {
    write("bare/docs/index.md", "---\nokf_version: 0.3\ntitle: Bare\n---\n# Index\n");
    const meta = await readBundleMeta(join(FIXTURES, "bare/docs"));
    expect(meta?.okfVersion).toBe("0.3");
    expect(meta?.title).toBe("Bare");
  });

  it("reads an OKF-HTML bundle root from index.html okf: metas (OKF-HTML v0.1)", async () => {
    write(
      "html/docs/index.html",
      [
        "<html><head>",
        "<title>Html bundle</title>",
        '<meta name="okf:okf_version" content="0.3">',
        '<meta name="okf:license" content="MIT">',
        "</head><body><h1>Index</h1></body></html>",
      ].join("\n"),
    );
    const meta = await readBundleMeta(join(FIXTURES, "html/docs"));
    expect(meta).toMatchObject({
      okfVersion: "0.3",
      title: "Html bundle",
      license: "MIT",
      path: join(FIXTURES, "html/docs/index.html"),
    });
  });

  it("never throws for an unreadable root", async () => {
    expect(await readBundleMeta(join(FIXTURES, "does-not-exist"))).toBeUndefined();
  });
});

describe("versionAtLeast / bundleAllowsRootFallback (OKF v0.3 §6.2, §12.1)", () => {
  it("compares major.minor versions numerically", () => {
    expect(versionAtLeast("0.3", "0.3")).toBe(true);
    expect(versionAtLeast("0.4", "0.3")).toBe(true);
    expect(versionAtLeast("0.10", "0.9")).toBe(true);
    expect(versionAtLeast("0.2", "0.3")).toBe(false);
    expect(versionAtLeast("1.0", "0.9")).toBe(true);
  });

  it("is conservative for unusable versions: not at least anything", () => {
    expect(versionAtLeast(undefined, "0.3")).toBe(false);
    expect(versionAtLeast("", "0.3")).toBe(false);
    expect(versionAtLeast("banana", "0.3")).toBe(false);
  });

  it("allows the v0.2 bundle-root path fallback only for 0.2 or earlier, or an undeclared version", () => {
    expect(bundleAllowsRootFallback(undefined)).toBe(true);
    expect(bundleAllowsRootFallback({ okfVersion: undefined })).toBe(true);
    expect(bundleAllowsRootFallback({ okfVersion: "0.2" })).toBe(true);
    expect(bundleAllowsRootFallback({ okfVersion: "0.1" })).toBe(true);
    expect(bundleAllowsRootFallback({ okfVersion: "0.3" })).toBe(false);
    expect(bundleAllowsRootFallback({ okfVersion: "garbage" })).toBe(true);
  });
});
