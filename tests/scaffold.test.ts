import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readBundleMeta, type BundleMeta } from "../src/bundle.ts";
import { scanCatalog, type CatalogEntry, type CatalogKind, type CatalogRoots } from "../src/catalog.ts";
import {
  proposeScaffold,
  renderScaffold,
  slugify,
  type ScaffoldRequest,
} from "../src/scaffold.ts";

const FIXTURES = mkdtempSync(join(tmpdir(), "okf-scaffold-"));
afterAll(() => {
  rmSync(FIXTURES, { recursive: true, force: true });
});

function write(relPath: string, content: string): void {
  const full = join(FIXTURES, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
}

/** A Markdown-majority bundle with one HTML concept and a section of Playbooks. */
async function bundle(): Promise<{ roots: CatalogRoots; entries: CatalogEntry[]; bundles: BundleMeta[] }> {
  write("docs/index.md", '---\nokf_version: "0.3"\ntitle: Acme\n---\n# Index\n');
  write("docs/tables/orders.md", "---\ntype: BigQuery Table\ndescription: One row per order.\n---\n");
  write("docs/tables/raw.html", "<html><head><title>Raw</title><meta name=\"okf:type\" content=\"BigQuery Table\"></head><body>Raw.</body></html>");
  write("docs/runbooks/deploy.md", "---\ntype: Playbook\ntitle: Deploy\ndescription: Deploy the service.\n---\n");
  write("docs/runbooks/rollback.md", "---\ntype: Playbook\ndescription: Roll back a release.\n---\n");
  write("html-docs/guide.html", "<html><head><title>Guide</title><meta name=\"okf:type\" content=\"Guide\"></head><body>Guide.</body></html>");
  write("html-docs/other.html", "<html><head><title>Other</title></head><body>Other.</body></html>");
  const roots: CatalogRoots = { skill: [], doc: [join(FIXTURES, "docs"), join(FIXTURES, "html-docs")], agent: [] };
  const entries = await scanCatalog(roots);
  const bundles = [await readBundleMeta(join(FIXTURES, "docs"))].filter((b): b is BundleMeta => b !== undefined);
  return { roots, entries, bundles };
}

/** Narrow a proposal or fail the test with the scaffold error. */
function mustPropose(result: ReturnType<typeof proposeScaffold>) {
  if ("error" in result) throw new Error(result.error);
  return result;
}

const request = (overrides: Partial<ScaffoldRequest>): ScaffoldRequest => ({
  title: "Release checklists",
  actor: "pi/test-model",
  now: new Date("2026-11-28T15:00:00Z"),
  ...overrides,
});

describe("slugify", () => {
  it("folds case, punctuation and whitespace into a stable kebab slug", () => {
    expect(slugify("Should okf-god own documentation generation?")).toBe(
      "should-okf-god-own-documentation-generation",
    );
    expect(slugify("  Deploy   BigQuery: tables & views ")).toBe("deploy-bigquery-tables-views");
    expect(slugify("Éclair naïve")).toBe("eclair-naive");
    expect(slugify("v2.0 → stable")).toBe("v2-0-stable");
  });

  it("returns an empty slug when nothing usable remains", () => {
    expect(slugify("___")).toBe("");
    expect(slugify("???")).toBe("");
  });
});

describe("format", () => {
  it("is not inferred from the bundle: the request decides, Markdown by default", async () => {
    const { roots, entries, bundles } = await bundle();
    expect(mustPropose(proposeScaffold(entries, roots, bundles, request({ section: "runbooks" }))).format).toBe("md");
    expect(mustPropose(proposeScaffold(entries, roots, bundles, request({ section: "runbooks", format: "html" }))).format).toBe("html");
  });
});

describe("proposeScaffold", () => {
  it("places a new concept in the requested section of the root, typed like its neighbors", async () => {
    const { roots, entries, bundles } = await bundle();
    const proposal = mustPropose(proposeScaffold(entries, roots, bundles, request({ section: "runbooks" })));
    expect(proposal).toMatchObject({
      root: join(FIXTURES, "docs"),
      section: "runbooks",
      name: "release-checklists",
      path: join(FIXTURES, "docs/runbooks/release-checklists.md"),
      format: "md",
      type: "Playbook",
      typeSource: "section-majority",
    });
  });

  it("picks the root with the most concepts by default, lets an explicit root win, and scaffolds Markdown unless OKF-HTML is asked for", async () => {
    const { roots, entries, bundles } = await bundle();
    expect(mustPropose(proposeScaffold(entries, roots, bundles, request({}))).root).toBe(join(FIXTURES, "docs"));
    // Even in a bundle of OKF-HTML documents: Markdown is the canonical OKF format (v0.3),
    // OKF-HTML a per-document exception that must be requested.
    const explicit = mustPropose(proposeScaffold(entries, roots, bundles, request({ root: join(FIXTURES, "html-docs") })));
    expect(explicit).toMatchObject({ root: join(FIXTURES, "html-docs"), format: "md", path: join(FIXTURES, "html-docs/release-checklists.md") });
    const asHtml = mustPropose(proposeScaffold(entries, roots, bundles, request({ root: join(FIXTURES, "html-docs"), format: "html" })));
    expect(asHtml.path).toBe(join(FIXTURES, "html-docs/release-checklists.html"));
  });

  it("keeps an explicit type and format", async () => {
    const { roots, entries, bundles } = await bundle();
    const proposal = mustPropose(proposeScaffold(entries, roots, bundles, request({ type: "Checklist", format: "html" })));
    expect(proposal).toMatchObject({ type: "Checklist", typeSource: "explicit", format: "html", path: join(FIXTURES, "docs/release-checklists.html") });
  });

  it("refuses reserved names and names that collide with an existing concept, suggesting free alternatives", async () => {
    const { roots, entries, bundles } = await bundle();
    expect(proposeScaffold(entries, roots, bundles, request({ name: "index" }))).toMatchObject({ error: expect.stringContaining("reserved") });
    expect(proposeScaffold(entries, roots, bundles, request({ name: "log" }))).toMatchObject({ error: expect.stringContaining("reserved") });
    const clash = proposeScaffold(entries, roots, bundles, request({ title: "Deploy", section: "runbooks" }));
    expect(clash).toMatchObject({ error: expect.stringContaining("deploy") });
    for (const suggestion of (clash as { suggestions?: string[] }).suggestions ?? []) {
      expect(suggestion).not.toBe("deploy");
      expect(suggestion.length).toBeGreaterThan(0);
    }
  });

  it("needs an explicit name when the title has nothing slugifiable, and rejects path tricks in section", async () => {
    const { roots, entries, bundles } = await bundle();
    expect(proposeScaffold(entries, roots, bundles, request({ title: "???" }))).toMatchObject({ error: expect.stringMatching(/name/i) });
    expect(proposeScaffold(entries, roots, bundles, request({ section: "../elsewhere" }))).toMatchObject({ error: expect.stringMatching(/section/i) });
    expect(proposeScaffold(entries, roots, bundles, request({ section: "/abs" }))).toMatchObject({ error: expect.stringMatching(/section/i) });
  });

  it("warns about a case-only collision (OKF: paths should not differ only by case)", async () => {
    const { roots, entries, bundles } = await bundle();
    const proposal = mustPropose(proposeScaffold(entries, roots, bundles, request({ name: "DEPLOY", section: "runbooks" })));
    expect(proposal).toMatchObject({ name: "DEPLOY", warnings: [expect.stringContaining("deploy")] });
  });
});

describe("renderScaffold", () => {
  it("renders Markdown with honest provenance: status draft, generated.by/at, no verified, relative links, no invented content", async () => {
    const { roots, entries, bundles } = await bundle();
    const req = request({ section: "runbooks", description: "Checklists to run before a release.", tags: ["release", "ops"] });
    const proposal = mustPropose(proposeScaffold(entries, roots, bundles, req));
    const deploy = entries.find((e) => e.name === "deploy")!;
    const raw = entries.find((e) => e.name === "raw")!;
    const text = renderScaffold(proposal, req, [
      { entry: deploy, href: "deploy.md" },
      { entry: raw, href: "../tables/raw.html" },
    ]);
    expect(text).toBe(
      [
        "---",
        "type: Playbook",
        'title: "Release checklists"',
        'description: "Checklists to run before a release."',
        "tags: [release, ops]",
        "status: draft",
        'generated: { by: "pi/test-model", at: "2026-11-28T15:00:00Z" }',
        "---",
        "",
        "# Release checklists",
        "",
        "<!-- One to three paragraphs: what the concept is, its grain or scope, how people use it,",
        "     and its caveats. Write only what a source supports; list the sources in `sources`. -->",
        "",
        "## Related",
        "",
        "- [Deploy](deploy.md) — Deploy the service.",
        "- [Raw](../tables/raw.html)",
        "",
      ].join("\n"),
    );
    expect(text).not.toContain("verified");
  });

  it("renders OKF-HTML with okf: metas (dotted keys, repeated tags), a title, a semantic body, and no chrome", async () => {
    const { roots, entries, bundles } = await bundle();
    const req = request({ root: join(FIXTURES, "html-docs"), format: "html", description: 'A guide with "quotes" & <angles>', tags: ["guide"] });
    const proposal = mustPropose(proposeScaffold(entries, roots, bundles, req));
    const other = entries.find((e) => e.name === "other")!;
    const text = renderScaffold(proposal, req, [{ entry: other, href: "other.html" }]);
    expect(text).toContain('<meta name="okf:type" content="Guide">');
    expect(text).toContain('<meta name="okf:description" content="A guide with &quot;quotes&quot; &amp; &lt;angles&gt;">');
    expect(text).toContain('<meta name="okf:tags" content="guide">');
    expect(text).toContain('<meta name="okf:status" content="draft">');
    expect(text).toContain('<meta name="okf:generated.by" content="pi/test-model">');
    expect(text).toContain('<meta name="okf:generated.at" content="2026-11-28T15:00:00Z">');
    expect(text).toContain("<title>Release checklists</title>");
    expect(text).toContain('<a href="other.html">Other</a>');
    expect(text).not.toMatch(/<script|<style|<button|<select|<nav/i);
    expect(text.trimEnd().endsWith("</html>")).toBe(true);
  });

  it("leaves out what was not provided and says so in a comment instead of inventing it", async () => {
    const { roots, entries, bundles } = await bundle();
    const proposal = mustPropose(proposeScaffold(entries, roots, bundles, request({})));
    const text = renderScaffold(proposal, request({}), []);
    expect(text).not.toContain("description:");
    expect(text).not.toContain("tags:");
    expect(text).toContain("## Related");
  });
});
