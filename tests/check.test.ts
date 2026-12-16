import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readBundleMeta } from "../src/bundle.ts";
import { scanCatalog, type CatalogRoots } from "../src/catalog.ts";
import { checkDocument, describeFindings, type Finding } from "../src/check.ts";
import { MAX_DOC_BYTES } from "../src/limits.ts";

const FIXTURES = mkdtempSync(join(tmpdir(), "okf-check-"));
afterAll(() => {
  rmSync(FIXTURES, { recursive: true, force: true });
});

function write(relPath: string, content: string): void {
  const full = join(FIXTURES, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
}

const ROOT = join(FIXTURES, "docs");
const NOW = new Date("2026-11-28T15:00:00Z");

async function check(relPath: string): Promise<Finding[]> {
  write("docs/tables/orders.md", "---\ntype: BigQuery Table\n---\n");
  write("docs/deploy.md", "---\ntype: Playbook\n---\n");
  const roots: CatalogRoots = { skill: [], doc: [ROOT], agent: [] };
  const entries = await scanCatalog(roots);
  const bundles = [await readBundleMeta(ROOT)].filter((b) => b !== undefined);
  return checkDocument(join(FIXTURES, relPath), { entries, roots, bundles, now: NOW });
}

const codes = (findings: Finding[], severity?: Finding["severity"]) =>
  findings.filter((f) => !severity || f.severity === severity).map((f) => f.code);

describe("checkDocument (gate before a draft enters the bundle)", () => {
  it("passes a conformant concept with nothing to say", async () => {
    write(
      "docs/good.md",
      "---\ntype: Playbook\ntitle: Deploy\ndescription: Deploy the service.\ngenerated: { by: pi/test, at: 2026-11-01T00:00:00Z }\n---\nSee [orders](./tables/orders.md).\n",
    );
    const findings = await check("docs/good.md");
    expect(codes(findings, "error")).toEqual([]);
    expect(codes(findings, "warning")).toEqual([]);
  });

  it("requires a type and a parseable frontmatter block", async () => {
    write("docs/notype.md", "---\ntitle: No type\n---\nBody.\n");
    expect(codes(await check("docs/notype.md"), "error")).toEqual(["type-required"]);
    write("docs/bare.md", "No frontmatter at all.\n");
    expect(codes(await check("docs/bare.md"), "error")).toEqual([
      "frontmatter-missing",
      "type-required",
    ]);
  });

  it("reads provenance the way v0.3 does: by without at, self-verification, invalid verified entries", async () => {
    write(
      "docs/prov.md",
      "---\ntype: Reference\ngenerated: { at: 2026-11-01T00:00:00Z }\nverified: { by: human:amy }\n---\n",
    );
    expect(codes(await check("docs/prov.md"), "warning")).toEqual([
      "generated-by-missing",
      "verified-entry-invalid",
    ]);
    write(
      "docs/self.md",
      "---\ntype: Reference\ngenerated: { by: agent/x, at: 2026-11-01T00:00:00Z }\nverified: { by: agent/x, at: 2026-11-02T00:00:00Z }\n---\n",
    );
    expect(codes(await check("docs/self.md"), "warning")).toEqual(["self-verification"]);
  });

  it("flags lifecycle values it cannot trust: unknown status, malformed or past stale_after, superseded_by misuse", async () => {
    write(
      "docs/life.md",
      "---\ntype: Reference\nstatus: beta\nstale_after: soon\nsuperseded_by: /nowhere.md\n---\n",
    );
    expect(codes(await check("docs/life.md"), "warning")).toEqual([
      "status-unknown",
      "stale-after-malformed",
      "superseded-by-unresolved",
      "superseded-by-without-deprecated",
    ]);
    write(
      "docs/old.md",
      "---\ntype: Reference\nstatus: deprecated\nsuperseded_by: /deploy.md\nstale_after: 2020-01-01T00:00:00Z\n---\n",
    );
    const findings = await check("docs/old.md");
    expect(codes(findings, "warning")).toEqual([]);
    expect(codes(findings, "info")).toEqual(["description-missing", "generated-absent", "stale"]);
  });

  it("checks links: broken ones warn, existing non-concepts inform, typed titles are read against the vocabulary", async () => {
    write(
      "docs/links.md",
      '---\ntype: Reference\n---\nSee [ghost](./nowhere.md), [readme](../README.md) and [orders](./tables/orders.md "feeds_into: x").\n',
    );
    write("README.md", "# readme outside the bundle root\n");
    const findings = await check("docs/links.md");
    expect(codes(findings, "warning")).toEqual(["link-broken", "predicate-unknown"]);
    expect(codes(findings, "info")).toEqual([
      "description-missing",
      "generated-absent",
      "link-non-concept",
    ]);
    const broken = findings.find((f) => f.code === "link-broken")!;
    expect(broken).toMatchObject({ line: 4 });
    expect(broken.message).toContain("./nowhere.md");
  });

  it("checks relations and flat keys the same way", async () => {
    write(
      "docs/rel.md",
      "---\ntype: Reference\nrelations:\n  - { type: depends_on, target: /nowhere.md }\nfeeds_into: [/deploy.md]\n---\n",
    );
    const findings = await check("docs/rel.md");
    expect(codes(findings, "warning")).toEqual(["relation-target-unresolved", "predicate-unknown"]);
  });

  it("refuses reserved filenames, warns when another concept would shadow the name, and about case-only twins", async () => {
    mkdirSync(join(FIXTURES, "docs/sub"), { recursive: true });
    write("docs/sub/index.md", "---\ntype: Listing\n---\n");
    expect(codes(await check("docs/sub/index.md"), "error")).toEqual(["reserved-filename"]);
    // Same name and format in another section: the catalog keeps the first (docs/deploy.md) and
    // never lists this one, so the draft would be invisible to name-based lookup.
    write("docs/runbooks/deploy.md", "---\ntype: Playbook\n---\n");
    const shadowed = await check("docs/runbooks/deploy.md");
    expect(codes(shadowed, "warning")).toContain("name-shadowed");
    expect(shadowed.find((f) => f.code === "name-shadowed")!.message).toContain("docs/deploy.md");
    // Paths that differ only in case are discouraged (v0.3 §6).
    write("docs/DEPLOY.md", "---\ntype: Reference\n---\n");
    const twin = await check("docs/DEPLOY.md");
    expect(codes(twin, "warning")).toContain("name-case-collision");
  });

  it("reads OKF-HTML documents by their metas and anchors", async () => {
    write(
      "docs/page.html",
      '<html><head><title>Page</title><meta name="okf:type" content="Guide"><meta name="okf:generated.at" content="2026-11-01T00:00:00Z"></head><body><a href="./nowhere.html">ghost</a> <a href="tables/orders.md">orders</a></body></html>',
    );
    const findings = await check("docs/page.html");
    expect(codes(findings, "warning")).toEqual(["generated-by-missing", "link-broken"]);
    expect(codes(findings, "error")).toEqual([]);
  });

  it("warns when the draft is larger than the read cap instead of reading it all", async () => {
    write("docs/oversize.md", "---\ntype: Playbook\n---\n" + "a".repeat(MAX_DOC_BYTES));
    const findings = await check("docs/oversize.md");
    expect(codes(findings)).toContain("oversize-file");
  });

  it("never throws on an unreadable file", async () => {
    const findings = await checkDocument(join(FIXTURES, "does-not-exist.md"), {
      entries: [],
      now: NOW,
    });
    expect(findings).toEqual([
      {
        severity: "error",
        code: "unreadable",
        message: expect.stringContaining("does-not-exist.md"),
      },
    ]);
  });
});

describe("describeFindings", () => {
  it("says OK when there is nothing to report and groups findings by severity otherwise", async () => {
    write(
      "docs/good.md",
      "---\ntype: Playbook\ndescription: Deploy the service.\ngenerated: { by: pi/test, at: 2026-11-01T00:00:00Z }\n---\n",
    );
    const clean = await check("docs/good.md");
    expect(describeFindings("good.md", clean)).toMatch(/^OK: no findings/);
    const findings: Finding[] = [
      { severity: "info", code: "description-missing", message: "No description." },
      { severity: "error", code: "type-required", message: "type is required.", line: 2 },
    ];
    const text = describeFindings("x.md", findings);
    expect(text).toContain("1 error");
    expect(text).toContain("line 2");
    expect(text.indexOf("type-required")).toBeLessThan(text.indexOf("description-missing"));
  });
});
