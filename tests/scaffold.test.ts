import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readBundleMeta, type BundleMeta } from "../src/bundle.ts";
import { scanCatalog, type CatalogEntry, type CatalogRoots } from "../src/catalog.ts";
import { buildLinkGraph } from "../src/graph.ts";
import {
  allowedPredicates,
  isSchemaConcept,
  proposeScaffold,
  renderScaffold,
  sameTypeSiblings,
  settleLinks,
  siblingEdgesOf,
  suggestLinks,
  suggestedLinkDetails,
  suggestionBlock,
  suggestionCount,
  slugify,
  type ScaffoldProposal,
  type ScaffoldRequest,
  type SiblingEdge,
} from "../src/scaffold.ts";
import { defaultVocabulary, loadVocabulary, type Vocabulary } from "../src/vocabulary.ts";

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
async function bundle(): Promise<{
  roots: CatalogRoots;
  entries: CatalogEntry[];
  bundles: BundleMeta[];
}> {
  write("docs/index.md", '---\nokf_version: "0.3"\ntitle: Acme\n---\n# Index\n');
  write(
    "docs/tables/orders.md",
    "---\ntype: BigQuery Table\ndescription: One row per order.\n---\n",
  );
  write(
    "docs/tables/raw.html",
    '<html><head><title>Raw</title><meta name="okf:type" content="BigQuery Table"></head><body>Raw.</body></html>',
  );
  write(
    "docs/runbooks/deploy.md",
    "---\ntype: Playbook\ntitle: Deploy\ndescription: Deploy the service.\n---\n",
  );
  write(
    "docs/runbooks/rollback.md",
    "---\ntype: Playbook\ndescription: Roll back a release.\n---\n",
  );
  write(
    "html-docs/guide.html",
    '<html><head><title>Guide</title><meta name="okf:type" content="Guide"></head><body>Guide.</body></html>',
  );
  write(
    "html-docs/other.html",
    "<html><head><title>Other</title></head><body>Other.</body></html>",
  );
  const roots: CatalogRoots = {
    skill: [],
    doc: [join(FIXTURES, "docs"), join(FIXTURES, "html-docs")],
    agent: [],
  };
  const entries = await scanCatalog(roots);
  const bundles = [await readBundleMeta(join(FIXTURES, "docs"))].filter(
    (b): b is BundleMeta => b !== undefined,
  );
  return { roots, entries, bundles };
}

/** An `Edge Type` schema concept: named by `predicate`, leaving the given OKF types. */
const edgeType = (predicate: string, from: string[], description: string): string =>
  [
    "---",
    "type: Edge Type",
    `title: ${predicate}`,
    `description: ${description}`,
    `predicate: ${predicate}`,
    `from: [${from.join(", ")}]`,
    "to: []",
    "---",
  ].join("\n") + "\n";

/**
 * A bundle with a declared vocabulary (`feeds_into` from Service or Job,
 * `scheduled_by` from Job) and two `services` siblings whose typed links are
 * the suggestion data: both reach `raw` through `feeds_into`, `replay` also
 * reaches `ingestion`, and the `scheduled_by` edge to `nightly` is a direction
 * violation the fixture keeps as authored. `replay` is typed `service`, in
 * lowercase, and `ingestion-class` is a schema concept a search finds.
 */
async function declared(): Promise<{
  roots: CatalogRoots;
  entries: CatalogEntry[];
  bundles: BundleMeta[];
  vocabulary: Vocabulary;
}> {
  const root = join(FIXTURES, "declared/docs");
  write("declared/docs/index.md", '---\nokf_version: "0.3"\ntitle: Acme\n---\n# Index\n');
  write(
    "declared/docs/schema/feeds-into.md",
    edgeType("feeds_into", ["Service", "Job"], "Output of this concept flows into the target."),
  );
  write(
    "declared/docs/schema/scheduled-by.md",
    edgeType("scheduled_by", ["Job"], "What schedules this concept."),
  );
  write(
    "declared/docs/schema/ingestion-class.md",
    "---\ntype: Class\ntitle: Ingestion\ndescription: A schema concept, never a suggested target.\n---\n",
  );
  write(
    "declared/docs/services/ingest.md",
    '---\ntype: Service\ntitle: Ingest\ndescription: Ingests the feeds.\n---\nSee [Raw](../tables/raw.md "{type: feeds_into}") and [Nightly](../jobs/nightly.md "{type: scheduled_by}").\n',
  );
  write(
    "declared/docs/services/replay.md",
    '---\ntype: service\ntitle: Replay\ndescription: Replays the feeds.\n---\nSee [Raw](../tables/raw.md "{type: feeds_into}") and [Events](../tables/ingestion.md "{type: feeds_into}").\n',
  );
  write(
    "declared/docs/tables/raw.md",
    "---\ntype: Table\ntitle: Raw\ndescription: Raw events.\n---\n",
  );
  write(
    "declared/docs/tables/ingestion.md",
    "---\ntype: Table\ntitle: Ingestion\ndescription: Ingestions lag behind the stream.\n---\n",
  );
  write(
    "declared/docs/jobs/nightly.md",
    "---\ntype: Job\ntitle: Nightly\ndescription: The nightly job.\n---\n",
  );
  write(
    "declared/docs/pipelines/ingestion-pipeline.md",
    "---\ntype: Pipeline\ntitle: Ingestion pipeline\ndescription: The pipeline that runs ingestion.\ntags: [ingestion]\n---\n",
  );
  const roots: CatalogRoots = { skill: [], doc: [root], agent: [] };
  const entries = await scanCatalog(roots);
  const bundles = [await readBundleMeta(root)].filter((b): b is BundleMeta => b !== undefined);
  const vocabulary = await loadVocabulary(entries, bundles);
  return { roots, entries, bundles, vocabulary };
}

/** A concept built in memory, for the ranking and line tests that need no file. */
const concept = (name: string, fields: Partial<CatalogEntry> = {}): CatalogEntry => ({
  kind: "doc",
  name,
  title: name,
  description: "",
  tags: [],
  path: `/docs/${name}.md`,
  section: "",
  okfType: "Reference",
  root: "/docs",
  ...fields,
});

/** A proposal for a root-level concept of `type`, complete as `proposeScaffold` returns one. */
const proposalFor = (type: string, title: string): ScaffoldProposal => ({
  root: "/docs",
  section: "",
  name: slugify(title),
  path: `/docs/${slugify(title)}.md`,
  format: "md",
  type,
  typeSource: "explicit",
  title,
  warnings: [],
});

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
    expect(
      mustPropose(proposeScaffold(entries, roots, bundles, request({ section: "runbooks" })))
        .format,
    ).toBe("md");
    expect(
      mustPropose(
        proposeScaffold(entries, roots, bundles, request({ section: "runbooks", format: "html" })),
      ).format,
    ).toBe("html");
  });
});

describe("proposeScaffold", () => {
  it("places a new concept in the requested section of the root, typed like its neighbors", async () => {
    const { roots, entries, bundles } = await bundle();
    const proposal = mustPropose(
      proposeScaffold(entries, roots, bundles, request({ section: "runbooks" })),
    );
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
    expect(mustPropose(proposeScaffold(entries, roots, bundles, request({}))).root).toBe(
      join(FIXTURES, "docs"),
    );
    // Even in a bundle of OKF-HTML documents: Markdown is the canonical OKF format (v0.3),
    // OKF-HTML a per-document exception that must be requested.
    const explicit = mustPropose(
      proposeScaffold(entries, roots, bundles, request({ root: join(FIXTURES, "html-docs") })),
    );
    expect(explicit).toMatchObject({
      root: join(FIXTURES, "html-docs"),
      format: "md",
      path: join(FIXTURES, "html-docs/release-checklists.md"),
    });
    const asHtml = mustPropose(
      proposeScaffold(
        entries,
        roots,
        bundles,
        request({ root: join(FIXTURES, "html-docs"), format: "html" }),
      ),
    );
    expect(asHtml.path).toBe(join(FIXTURES, "html-docs/release-checklists.html"));
  });

  it("keeps an explicit type and format", async () => {
    const { roots, entries, bundles } = await bundle();
    const proposal = mustPropose(
      proposeScaffold(entries, roots, bundles, request({ type: "Checklist", format: "html" })),
    );
    expect(proposal).toMatchObject({
      type: "Checklist",
      typeSource: "explicit",
      format: "html",
      path: join(FIXTURES, "docs/release-checklists.html"),
    });
  });

  it("refuses reserved names and names that collide with an existing concept, suggesting free alternatives", async () => {
    const { roots, entries, bundles } = await bundle();
    expect(proposeScaffold(entries, roots, bundles, request({ name: "index" }))).toMatchObject({
      error: expect.stringContaining("reserved"),
    });
    expect(proposeScaffold(entries, roots, bundles, request({ name: "log" }))).toMatchObject({
      error: expect.stringContaining("reserved"),
    });
    const clash = proposeScaffold(
      entries,
      roots,
      bundles,
      request({ title: "Deploy", section: "runbooks" }),
    );
    expect(clash).toMatchObject({ error: expect.stringContaining("deploy") });
    for (const suggestion of (clash as { suggestions?: string[] }).suggestions ?? []) {
      expect(suggestion).not.toBe("deploy");
      expect(suggestion.length).toBeGreaterThan(0);
    }
  });

  it("needs an explicit name when the title has nothing slugifiable, and rejects path tricks in section", async () => {
    const { roots, entries, bundles } = await bundle();
    expect(proposeScaffold(entries, roots, bundles, request({ title: "???" }))).toMatchObject({
      error: expect.stringMatching(/name/i),
    });
    expect(
      proposeScaffold(entries, roots, bundles, request({ section: "../elsewhere" })),
    ).toMatchObject({ error: expect.stringMatching(/section/i) });
    expect(proposeScaffold(entries, roots, bundles, request({ section: "/abs" }))).toMatchObject({
      error: expect.stringMatching(/section/i),
    });
  });

  it("warns about a case-only collision (OKF: paths should not differ only by case)", async () => {
    const { roots, entries, bundles } = await bundle();
    const proposal = mustPropose(
      proposeScaffold(entries, roots, bundles, request({ name: "DEPLOY", section: "runbooks" })),
    );
    expect(proposal).toMatchObject({
      name: "DEPLOY",
      warnings: [expect.stringContaining("deploy")],
    });
  });
});

describe("renderScaffold", () => {
  it("renders Markdown with honest provenance: status draft, generated.by/at, no verified, relative links, no invented content", async () => {
    const { roots, entries, bundles } = await bundle();
    const req = request({
      section: "runbooks",
      description: "Checklists to run before a release.",
      tags: ["release", "ops"],
    });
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
    const req = request({
      root: join(FIXTURES, "html-docs"),
      format: "html",
      description: 'A guide with "quotes" & <angles>',
      tags: ["guide"],
    });
    const proposal = mustPropose(proposeScaffold(entries, roots, bundles, req));
    const other = entries.find((e) => e.name === "other")!;
    const text = renderScaffold(proposal, req, [{ entry: other, href: "other.html" }]);
    expect(text).toContain('<meta name="okf:type" content="Guide">');
    expect(text).toContain(
      '<meta name="okf:description" content="A guide with &quot;quotes&quot; &amp; &lt;angles&gt;">',
    );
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

describe("per-type skeletons", () => {
  it("renders an Edge Type with description, from and to between title and status, its guidance section, then Related", async () => {
    const { roots, entries, bundles } = await bundle();
    const req = request({ title: "Feeds into", type: "Edge Type" });
    const proposal = mustPropose(proposeScaffold(entries, roots, bundles, req));
    const text = renderScaffold(proposal, req, []);
    expect(text).toBe(
      [
        "---",
        "type: Edge Type",
        'title: "Feeds into"',
        'description: ""',
        "from: []",
        "to: []",
        "status: draft",
        'generated: { by: "pi/test-model", at: "2026-11-28T15:00:00Z" }',
        "---",
        "",
        "# Feeds into",
        "",
        "<!-- One to three paragraphs: what the concept is, its grain or scope, how people use it,",
        "     and its caveats. Write only what a source supports; list the sources in `sources`. -->",
        "",
        "## Allowed from / to / inverse",
        "",
        "<!-- `from` and `to` are the OKF types a concept may have for this predicate to leave it or arrive at",
        "     it; `[]` means any type. `inverse_of` names the predicate that goes the other way, when one is declared. -->",
        "",
        "## Related",
        "",
        "",
      ].join("\n"),
    );
    // The type is matched trimmed and lowercased, and the other keys a schema concept may declare stay out.
    const lower = request({ title: "Feeds into", type: "  edge TYPE " });
    expect(
      renderScaffold(mustPropose(proposeScaffold(entries, roots, bundles, lower)), lower, []),
    ).toBe(text.replace("type: Edge Type", "type: edge TYPE"));
    expect(text).not.toMatch(/predicate:|inverse_of:|uri:|class:|symmetric:/);
  });

  it("gives an Edge Type the request's description in place of the placeholder, and keeps the generic OKF-HTML skeleton", async () => {
    const { roots, entries, bundles } = await bundle();
    const req = request({
      title: "Feeds into",
      type: "Edge Type",
      description: " Output of this concept flows into the target. ",
      tags: ["graph"],
    });
    const proposal = mustPropose(proposeScaffold(entries, roots, bundles, req));
    const text = renderScaffold(proposal, req, []);
    expect(text.split("\n").slice(0, 9)).toEqual([
      "---",
      "type: Edge Type",
      'title: "Feeds into"',
      'description: "Output of this concept flows into the target."',
      "from: []",
      "to: []",
      "tags: [graph]",
      "status: draft",
      'generated: { by: "pi/test-model", at: "2026-11-28T15:00:00Z" }',
    ]);
    const html = request({ title: "Feeds into", type: "Edge Type", format: "html" });
    const page = renderScaffold(
      mustPropose(proposeScaffold(entries, roots, bundles, html)),
      html,
      [],
    );
    expect(page).toContain('<meta name="okf:type" content="Edge Type">');
    expect(page).toContain("<h2>Related</h2>");
    expect(page).not.toContain("from:");
    expect(page).not.toContain("to:");
    expect(page).not.toContain("Allowed from");
  });

  it("renders a Class with a description placeholder and a Synonyms (tags) section", async () => {
    const { roots, entries, bundles } = await bundle();
    const req = request({ title: "Data platform", type: "Class" });
    const proposal = mustPropose(proposeScaffold(entries, roots, bundles, req));
    const text = renderScaffold(proposal, req, []);
    expect(text).toBe(
      [
        "---",
        "type: Class",
        'title: "Data platform"',
        'description: ""',
        "status: draft",
        'generated: { by: "pi/test-model", at: "2026-11-28T15:00:00Z" }',
        "---",
        "",
        "# Data platform",
        "",
        "<!-- One to three paragraphs: what the concept is, its grain or scope, how people use it,",
        "     and its caveats. Write only what a source supports; list the sources in `sources`. -->",
        "",
        "## Synonyms (tags)",
        "",
        "<!-- The class's other names, one per line, each mirrored in the frontmatter `tags` so search finds it. -->",
        "",
        "## Related",
        "",
        "",
      ].join("\n"),
    );
    const described = request({
      title: "Data platform",
      type: "class",
      description: "Platforms that hold data.",
    });
    const page = renderScaffold(
      mustPropose(proposeScaffold(entries, roots, bundles, described)),
      described,
      [],
    );
    expect(page).toContain('description: "Platforms that hold data."');
    expect(page).not.toContain('description: ""');
    expect(page).toContain("## Synonyms (tags)");
  });
});

describe("allowedPredicates", () => {
  it("tiers the declared predicates by their from, then related_to, the starter relations and the spec predicates; never superseded_by or supersedes", async () => {
    const { vocabulary } = await declared();
    const names = allowedPredicates(vocabulary, "Service").map((predicate) => predicate.name);
    expect(names.slice(0, 2)).toEqual(["feeds_into", "related_to"]);
    expect(names).not.toContain("scheduled_by");
    expect(names).not.toContain("superseded_by");
    expect(names).not.toContain("supersedes");
    // After related_to: the other starter relations in declaration order, then the spec predicates.
    expect(names.slice(2, 7)).toEqual([
      "references",
      "depends_on",
      "derived_from",
      "part_of",
      "has_part",
    ]);
    expect(names.slice(-5)).toEqual(["source", "resource", "computation", "executor", "attester"]);
    // A Job may emit both declared predicates; a Playbook neither.
    expect(
      allowedPredicates(vocabulary, "Job")
        .slice(0, 2)
        .map((predicate) => predicate.name),
    ).toEqual(["feeds_into", "scheduled_by"]);
    expect(allowedPredicates(vocabulary, "Playbook")[0]!.name).toBe("related_to");
    // The comparison is exact after trim, as the diagnostics compare.
    expect(
      allowedPredicates(vocabulary, " service ").map((predicate) => predicate.name),
    ).not.toContain("scheduled_by");
    // With nothing declared the list is still never empty.
    expect(
      allowedPredicates(
        {
          ...vocabulary,
          predicates: new Map(
            [...vocabulary.predicates].filter(([, def]) => def.source !== "declared"),
          ),
        },
        "Playbook",
      )[0]!.name,
    ).toBe("related_to");
  });
});

describe("suggestLinks", () => {
  it("suggests the targets same-type siblings reach through an allowed predicate, never one they reach through a forbidden predicate, and never a schema concept", async () => {
    const { roots, entries, bundles, vocabulary } = await declared();
    const graph = await buildLinkGraph(entries, { roots, bundles, vocabulary });
    const req = request({ title: "Ingestion", type: "Service", section: "services" });
    const proposal = mustPropose(proposeScaffold(entries, roots, bundles, req));
    // Both siblings count, the lowercase `service` one too; their edges carry both predicates as authored.
    expect(
      sameTypeSiblings(entries, proposal)
        .map((sibling) => sibling.name)
        .sort(),
    ).toEqual(["ingest", "replay"]);
    expect(
      siblingEdgesOf(entries, proposal, graph)
        .map((edge) => `${edge.sibling.name} ${edge.predicate} ${edge.target.name}`)
        .sort(),
    ).toEqual([
      "ingest feeds_into raw",
      "ingest scheduled_by nightly",
      "replay feeds_into ingestion",
      "replay feeds_into raw",
    ]);
    const set = suggestLinks(
      vocabulary,
      entries,
      proposal,
      undefined,
      siblingEdgesOf(entries, proposal, graph),
      5,
    );
    expect(set.declared.map((predicate) => predicate.name)).toEqual(["feeds_into"]);
    expect(suggestionBlock(set, "Service")).toEqual([
      "Predicates a Service may emit: feeds_into (Output of this concept flows into the target.)",
      "Suggested links (3; printed, not written):",
      "1. feeds_into → doc/raw (2 siblings) — Raw events.",
      "2. feeds_into → doc/ingestion (score 3.5 · 1 sibling) — Ingestions lag behind the stream.",
      "3. feeds_into → doc/ingestion-pipeline (score 5.5) — The pipeline that runs ingestion.",
    ]);
    const lines = suggestionBlock(set, "Service").join("\n");
    expect(lines).not.toContain("scheduled_by →");
    expect(lines).not.toContain("nightly");
    expect(lines).not.toContain("ingestion-class");
    expect(set.links.every((link) => !isSchemaConcept(link.target))).toBe(true);
  });

  it("orders a sibling-reached target before a higher-scoring search hit, cuts the list to suggest, and suggests nothing at 0", async () => {
    const { roots, entries, bundles, vocabulary } = await declared();
    const graph = await buildLinkGraph(entries, { roots, bundles, vocabulary });
    const req = request({ title: "Ingestion", type: "Service", section: "services" });
    const proposal = mustPropose(proposeScaffold(entries, roots, bundles, req));
    const edges = siblingEdgesOf(entries, proposal, graph);
    const full = suggestLinks(vocabulary, entries, proposal, undefined, edges, 5).links;
    // raw is reached by two siblings and scores nothing; ingestion-pipeline scores highest and no sibling reaches it.
    expect(full.map((link) => link.target.name)).toEqual([
      "raw",
      "ingestion",
      "ingestion-pipeline",
    ]);
    expect(full.map((link) => link.score)).toEqual([undefined, 3.5, 5.5]);
    expect(full.map((link) => link.siblings)).toEqual([2, 1, undefined]);
    for (const suggest of [1, 2, 3]) {
      expect(suggestLinks(vocabulary, entries, proposal, undefined, edges, suggest).links).toEqual(
        full.slice(0, suggest),
      );
    }
    expect(suggestLinks(vocabulary, entries, proposal, undefined, edges, 9).links).toEqual(full);
    const off = suggestLinks(vocabulary, entries, proposal, undefined, edges, 0);
    expect(off.links).toEqual([]);
    expect(suggestionBlock(off, "Service")).toEqual([
      "Predicates a Service may emit: feeds_into (Output of this concept flows into the target.)",
      "Suggested links (0): no concept matched the title or description, and no same-type sibling here carries a typed link.",
    ]);
  });

  it("pairs a search hit with related_to when nothing is declared for the type, and the block omits the predicate line", async () => {
    const { roots, entries, bundles } = await bundle();
    const vocabulary = { ...(await loadVocabulary(entries, bundles)) };
    const req = request({ title: "Deploy checklist", type: "Playbook", section: "runbooks" });
    const proposal = mustPropose(proposeScaffold(entries, roots, bundles, req));
    // No sibling carries a typed link here: the hits stand alone, each paired with the first allowed predicate.
    const set = suggestLinks(vocabulary, entries, proposal, undefined, [], 5);
    expect(set.declared).toEqual([]);
    expect(suggestionBlock(set, "Playbook")).toEqual([
      "Suggested links (1; printed, not written):",
      "1. related_to → doc/deploy (score 2.5) — Deploy the service.",
    ]);
    expect(suggestedLinkDetails(set.links[0]!)).toEqual({
      predicate: "related_to",
      target: "doc/deploy",
      path: join(FIXTURES, "docs/runbooks/deploy.md"),
      score: 2.5,
    });
    // The description joins the query: a word only it holds still finds the concept.
    const withDescription = request({
      title: "Deploy checklist",
      type: "Playbook",
      section: "runbooks",
      description: "Roll back",
    });
    const both = suggestLinks(
      vocabulary,
      entries,
      mustPropose(proposeScaffold(entries, roots, bundles, withDescription)),
      withDescription.description,
      [],
      5,
    );
    expect(both.links.map((link) => link.target.name)).toEqual(["deploy", "rollback"]);
  });

  it("prints one decimal, the sibling count, the description cut to 100 characters, and the details shape", () => {
    const long = `word `.repeat(30).trim();
    const target = concept("events", { description: long });
    const both = { predicate: "related_to", target, score: 3, siblings: 1 };
    const line = suggestionBlock({ declared: [], links: [both] }, "Reference").at(-1)!;
    // truncate keeps 99 characters of the collapsed description, then an ellipsis.
    expect(line).toBe(
      `1. related_to → doc/events (score 3.0 · 1 sibling) — ${`word `.repeat(19)}word…`,
    );
    expect(line.slice(line.indexOf(" — ") + 3)).toHaveLength(100);
    expect(suggestedLinkDetails(both)).toEqual({
      predicate: "related_to",
      target: "doc/events",
      path: "/docs/events.md",
      score: 3,
      siblings: 1,
    });
    expect(suggestedLinkDetails({ predicate: "related_to", target })).toEqual({
      predicate: "related_to",
      target: "doc/events",
      path: "/docs/events.md",
    });
    expect(suggestedLinkDetails({ predicate: "related_to", target, siblings: 3 })).toEqual({
      predicate: "related_to",
      target: "doc/events",
      path: "/docs/events.md",
      siblings: 3,
    });
    expect(
      suggestionBlock(
        {
          declared: [],
          links: [
            {
              predicate: "related_to",
              target: concept("two", { description: "Second." }),
              siblings: 2,
            },
          ],
        },
        "Reference",
      ).at(-1),
    ).toBe("1. related_to → doc/two (2 siblings) — Second.");
  });

  it("ranks sibling targets by distinct siblings, then search score, then catalog order", () => {
    const vocabulary = defaultVocabulary();
    const entries = [
      concept("zeta", { description: "shared title word" }),
      concept("alpha", { description: "shared title word" }),
      concept("beta", { description: "shared title word" }),
      concept("sib", { okfType: "Service" }),
      concept("other", { okfType: "Service" }),
    ];
    const proposal = proposalFor("Service", "shared title");
    const edge = (sibling: CatalogEntry, target: CatalogEntry): SiblingEdge => ({
      sibling,
      predicate: "related_to",
      target,
    });
    // beta: two siblings; zeta and alpha: one each, equal scores, so catalog order (zeta first) decides.
    const links = suggestLinks(
      vocabulary,
      entries,
      proposal,
      undefined,
      [
        edge(entries[3]!, entries[0]!),
        edge(entries[3]!, entries[1]!),
        edge(entries[4]!, entries[2]!),
        edge(entries[3]!, entries[2]!),
      ],
      5,
    ).links;
    expect(links.map((link) => `${link.target.name}:${link.siblings}:${link.score}`)).toEqual([
      "beta:2:2",
      "zeta:1:2",
      "alpha:1:2",
    ]);
  });

  it("pairs a sibling target with the allowed predicate most siblings use, ties going to the earlier allowed", async () => {
    const { vocabulary } = await declared();
    const entries = [
      concept("sib", { okfType: "Service" }),
      concept("sib2", { okfType: "Service" }),
      concept("sib3", { okfType: "Service" }),
      concept("raw"),
    ];
    const proposal = proposalFor("Service", "zzz nothing");
    const target = entries[3]!;
    // feeds_into (tier 1) and related_to (tier 3) tie at two siblings each: feeds_into is earlier in the allowed list.
    const edges: SiblingEdge[] = [
      { sibling: entries[0]!, predicate: "feeds_into", target },
      { sibling: entries[1]!, predicate: "related_to", target },
      { sibling: entries[2]!, predicate: "related_to", target },
      { sibling: entries[2]!, predicate: "feeds_into", target },
    ];
    expect(suggestLinks(vocabulary, entries, proposal, undefined, edges, 5).links).toEqual([
      { predicate: "feeds_into", target, siblings: 3 },
    ]);
    expect(
      suggestLinks(vocabulary, entries, proposal, undefined, edges.slice(0, 3), 5).links[0]!
        .predicate,
    ).toBe("related_to");
    // A sibling edge under a predicate the type may not emit is ignored, never re-labelled.
    const forbidden: SiblingEdge[] = [{ sibling: entries[0]!, predicate: "scheduled_by", target }];
    expect(suggestLinks(vocabulary, entries, proposal, undefined, forbidden, 5).links).toEqual([]);
  });

  it("reads suggest as a finite number ≥ 0 by its floor, else the default", () => {
    expect(suggestionCount(undefined)).toBe(5);
    expect(suggestionCount(0)).toBe(0);
    expect(suggestionCount(2.9)).toBe(2);
    expect(suggestionCount(-1)).toBe(5);
    expect(suggestionCount(Number.NaN)).toBe(5);
    expect(suggestionCount(Number.POSITIVE_INFINITY)).toBe(5);
    expect(suggestionCount("3" as unknown as number)).toBe(5);
  });
});

describe("settleLinks", () => {
  const raw = concept("raw", {
    path: "/docs/tables/raw.md",
    section: "tables",
    description: "Raw events.",
  });

  it("refuses a known predicate whose from excludes the type, naming the entry, the predicate, the allowed types and the concept's type", async () => {
    const { vocabulary } = await declared();
    const service = proposalFor("Service", "Ingestion");
    const refused = settleLinks(
      [{ entry: raw, href: "tables/raw.md", target: "raw", predicate: "scheduledBy" }],
      service,
      vocabulary,
    );
    expect(refused).toEqual({
      ok: false,
      error:
        'Refusing to scaffold: links entry "raw" names predicate "scheduledBy", which leaves only concepts of type Job; this concept is a Service.',
    });
    // The first offending entry decides; a known predicate the type may emit, and an unknown one, never refuse.
    const job = { ...service, type: "Job" };
    expect(
      settleLinks(
        [{ entry: raw, href: "tables/raw.md", target: "raw", predicate: "scheduled_by" }],
        job,
        vocabulary,
      ),
    ).toEqual({
      ok: true,
      links: [{ entry: raw, href: "tables/raw.md", predicate: "scheduled_by" }],
      warnings: [],
    });
    expect(
      settleLinks(
        [{ entry: raw, href: "x.md", target: "raw", predicate: "depends_on" }],
        service,
        vocabulary,
      ),
    ).toMatchObject({ ok: true, warnings: [] });
    expect(
      settleLinks(
        [{ entry: raw, href: "x.md", target: "raw", predicate: "feeds_into" }],
        service,
        vocabulary,
      ),
    ).toMatchObject({ ok: true, warnings: [] });
  });

  it("keeps an unknown predicate under its normalized spelling with a warning, and reads a non-string predicate as none", async () => {
    const { roots, entries, bundles } = await bundle();
    const vocabulary = await loadVocabulary(entries, bundles);
    const req = request({ section: "runbooks" });
    const proposal = mustPropose(proposeScaffold(entries, roots, bundles, req));
    const deploy = entries.find((e) => e.name === "deploy")!;
    const settled = settleLinks(
      [
        { entry: deploy, href: "deploy.md", target: "deploy", predicate: "feedsInto" },
        { entry: deploy, href: "deploy.md", target: "deploy", predicate: "dependsOn" },
        { entry: deploy, href: "deploy.md", target: "deploy", predicate: 42 },
      ],
      proposal,
      vocabulary,
    );
    expect(settled).toEqual({
      ok: true,
      links: [
        { entry: deploy, href: "deploy.md", predicate: "feeds_into" },
        { entry: deploy, href: "deploy.md", predicate: "depends_on" },
        { entry: deploy, href: "deploy.md" },
      ],
      warnings: [
        'links entry "deploy" names predicate "feedsInto", which nothing declares; linked as feeds_into.',
      ],
    });
    expect(renderScaffold(proposal, req, settled.ok ? settled.links : [])).toContain(
      '- [Deploy](deploy.md "{type: feeds_into}") — Deploy the service.',
    );
    expect(
      renderScaffold(proposal, req, [
        { entry: deploy, href: "deploy.md", predicate: "depends_on" },
      ]),
    ).toContain('- [Deploy](deploy.md "{type: depends_on}") — Deploy the service.');
  });

  it("quotes a predicate YAML would misread, drops one with a double quote from a Markdown title with a warning, and keeps it as an HTML rel", async () => {
    const { roots, entries, bundles } = await bundle();
    const vocabulary = await loadVocabulary(entries, bundles);
    const req = request({ section: "runbooks" });
    const proposal = mustPropose(proposeScaffold(entries, roots, bundles, req));
    const raw = entries.find((e) => e.name === "raw")!;
    const link = (predicate: unknown) => ({
      entry: raw,
      href: "../tables/raw.html",
      target: "../tables/raw.html",
      predicate,
    });
    const quoted = settleLinks(
      [link("true"), link("it's"), link('say "hi"')],
      proposal,
      vocabulary,
    );
    expect(quoted).toEqual({
      ok: true,
      links: [
        { entry: raw, href: "../tables/raw.html", predicate: "true" },
        { entry: raw, href: "../tables/raw.html", predicate: "it's" },
        { entry: raw, href: "../tables/raw.html" },
      ],
      warnings: [
        'links entry "../tables/raw.html" names predicate "true", which nothing declares; linked as true.',
        'links entry "../tables/raw.html" names predicate "it\'s", which nothing declares; linked as it\'s.',
        'links entry "../tables/raw.html" names predicate "say "hi"", which cannot be written as a link title; linked without one.',
      ],
    });
    const text = renderScaffold(proposal, req, quoted.ok ? quoted.links : []);
    expect(text).toContain("- [Raw](../tables/raw.html \"{type: 'true'}\")");
    expect(text).toContain("- [Raw](../tables/raw.html \"{type: 'it''s'}\")");
    expect(text).toContain("- [Raw](../tables/raw.html)");
    expect(text).not.toContain("say_");
    const page = request({ section: "runbooks", format: "html" });
    const html = mustPropose(proposeScaffold(entries, roots, bundles, page));
    const asRel = settleLinks([link('say "hi"'), link("depends_on")], html, vocabulary);
    expect(asRel).toMatchObject({
      ok: true,
      warnings: [
        'links entry "../tables/raw.html" names predicate "say "hi"", which nothing declares; linked as say_"hi".',
      ],
    });
    const rendered = renderScaffold(html, page, asRel.ok ? asRel.links : []);
    expect(rendered).toContain('<a href="../tables/raw.html" rel="say_&quot;hi&quot;">');
    expect(rendered).toContain('<a href="../tables/raw.html" rel="depends_on">');
    // A link without a predicate renders as before.
    expect(rendered).toContain("<h2>Related</h2>");
  });
});
