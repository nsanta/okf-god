import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MAX_DOC_BYTES, readTextBounded } from "../src/limits.ts";

const DIR = mkdtempSync(join(tmpdir(), "okf-limits-"));
afterAll(() => {
  rmSync(DIR, { recursive: true, force: true });
});

describe("readTextBounded", () => {
  it("reads a small file whole, and exactly at the cap without truncation", async () => {
    const path = join(DIR, "small.md");
    writeFileSync(path, "0123456789", "utf8");
    expect(await readTextBounded(path, 10)).toEqual({ text: "0123456789", truncated: false });
    expect(await readTextBounded(path, 4)).toEqual({ text: "0123", truncated: true });
  });

  it("stops at MAX_DOC_BYTES for a file larger than the cap", async () => {
    const path = join(DIR, "big.md");
    writeFileSync(path, "a".repeat(MAX_DOC_BYTES + 100), "utf8");
    const result = await readTextBounded(path);
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBe(MAX_DOC_BYTES);
  });
});
