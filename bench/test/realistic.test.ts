/**
 * The realistic fixture (bench/fixtures/realistic/) against its contract
 * (bench/fixtures/REALISTIC.md): the inventory, the frontmatter, the
 * controlled facts (each gold sentence exactly once in the whole bundle, in its
 * gold file), the retired values, the negative controls, the deliberate broken
 * links, ASCII, lengths — and the gate okf-god itself applies to a draft
 * (`checkDocument`): no error on any file. Plus the task list and the manifest
 * the runner builds from it.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { parseFrontmatter } from "../../src/frontmatter.ts";
import { scanCatalog, type CatalogEntry } from "../../src/catalog.ts";
import { loadConfig, resolveRoots } from "../../src/roots.ts";
import { checkDocument } from "../../src/check.ts";
import { extractLinks } from "../../src/graph.ts";
import {
  REALISTIC_DIR,
  REALISTIC_FILES,
  REALISTIC_INDEX,
  REALISTIC_SUITES,
  REALISTIC_TASKS,
  buildRealisticManifest,
  buildRealisticTasks,
  realisticCounts,
  realisticPath,
} from "../lib/realistic.ts";
import { parseArgs } from "../run.ts";

/** Every markdown file under docs/, as fixture-relative paths. */
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".md")) out.push(relative(REALISTIC_DIR, full));
  }
  return out.sort();
}

const FILES = walk(join(REALISTIC_DIR, "docs"));
const TEXT = new Map(
  FILES.map((file) => [file, readFileSync(join(REALISTIC_DIR, file), "utf8")] as const),
);

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

function countAcross(needle: string): Array<[string, number]> {
  const out: Array<[string, number]> = [];
  for (const [file, text] of TEXT) {
    const n = occurrences(text, needle);
    if (n > 0) out.push([file, n]);
  }
  return out;
}

/** Markdown bodies without their fenced code blocks (links inside code are not links). */
function proseLinks(file: string): string[] {
  const text = TEXT.get(file)!;
  const parsed = parseFrontmatter(text);
  const body = parsed.ok ? parsed.body : text;
  return extractLinks(body);
}

/** The parsed frontmatter of a file; throws naming the file when it does not parse. */
function frontmatter(file: string): Record<string, unknown> {
  const parsed = parseFrontmatter(TEXT.get(file)!);
  if (!parsed.ok) throw new Error(`${file}: ${parsed.error}`);
  return parsed.data;
}

const EXPECTED_FILES = [...REALISTIC_FILES.map(realisticPath), REALISTIC_INDEX].sort();

describe("realistic fixture: inventory", () => {
  it("holds exactly the concept files of the inventory plus the reserved index", () => {
    expect(FILES).toEqual(EXPECTED_FILES);
  });

  it("gives every concept the frontmatter the inventory names", () => {
    for (const file of REALISTIC_FILES) {
      const path = realisticPath(file);
      const data = frontmatter(path);
      const parsed = parseFrontmatter(TEXT.get(path)!);
      expect(data["type"], path).toBe(file.type);
      expect(data["title"], path).toBe(file.title);
      expect(String(data["description"] ?? "").length, path).toBeGreaterThan(20);
      expect(data["status"], path).toBe(file.status);
      const generated = data["generated"] as { by?: string; at?: string } | undefined;
      expect(generated?.by, path).toMatch(/^northwind-docs\//);
      expect(generated?.at, path).toMatch(/^20(25|26)-\d{2}-\d{2}/);
      // The H1 is the title.
      expect((parsed.ok ? parsed.body : "").trimStart().split("\n")[0], path).toBe(
        `# ${file.title}`,
      );
    }
  });

  it("is ASCII only, with every concept between 1,000 and 13,000 characters", () => {
    for (const [file, text] of TEXT) {
      // oxlint-disable-next-line eslint/no-control-regex -- ASCII check
      expect(/^[\x00-\x7f]*$/.test(text), `${file} is ASCII`).toBe(true);
      if (file === REALISTIC_INDEX) continue;
      // Glossary entries and Edge Type declarations are short by design.
      const file_ = REALISTIC_FILES.find((f) => realisticPath(f) === file);
      const min =
        file_ !== undefined && (file_.type === "Class" || file_.type === "Edge Type")
          ? 1_000
          : 2_500;
      expect(text.length, file).toBeGreaterThanOrEqual(min);
      expect(text.length, file).toBeLessThanOrEqual(13_000);
    }
    const chars = [...TEXT.values()].reduce((sum, t) => sum + t.length, 0);
    // A real bundle's size: at least 300k characters (≈ 75k tokens) in all.
    expect(chars).toBeGreaterThan(300_000);
  });

  it("has the index list every concept, alphabetical by title within a folder", () => {
    const index = TEXT.get(REALISTIC_INDEX)!;
    for (const file of REALISTIC_FILES) {
      expect(index, file.slug).toContain(`(${file.folder}/${file.slug}.md)`);
    }
    for (const folder of [
      "services",
      "runbooks",
      "playbooks",
      "guides",
      "decisions",
      "reference",
      "research",
    ]) {
      const listed = [
        ...index.matchAll(new RegExp(String.raw`\[([^\]]+)\]\(${folder}/([^)]+)\.md\)`, "g")),
      ].map((m) => [m[1]!, m[2]!] as const);
      expect(listed.map(([, slug]) => slug).sort(), folder).toEqual(
        REALISTIC_FILES.filter((f) => f.folder === folder)
          .map((f) => f.slug)
          .sort(),
      );
      const titles = listed.map(([title]) => title);
      expect(titles, folder).toEqual([...titles].sort((a, b) => a.localeCompare(b)));
    }
  });
});

describe("realistic fixture: controlled facts", () => {
  for (const task of REALISTIC_TASKS) {
    const sentence = task.goldSentence;
    const goldFile = task.goldFile;
    if (sentence === null || goldFile === null) continue;
    it(`${task.id}: the gold sentence occurs exactly once, in its gold file`, () => {
      expect(countAcross(sentence), sentence).toEqual([[goldFile, 1]]);
      expect(sentence).toContain(task.gold);
    });
  }

  it("keeps the retired values in the deprecated documents, with a resolving superseded_by", () => {
    expect(countAcross("The default rate limit is 1000 requests per minute per client.")).toEqual([
      ["docs/decisions/api-rate-limits-v1.md", 1],
    ]);
    expect(
      countAcross("Endpoint URLs must respond within 10 seconds or the delivery counts as failed."),
    ).toEqual([["docs/guides/webhook-subscriptions-v1.md", 1]]);
    for (const file of [
      "docs/decisions/api-rate-limits-v1.md",
      "docs/decisions/ledger-snapshot-storage.md",
      "docs/guides/webhook-subscriptions-v1.md",
    ]) {
      const data = frontmatter(file);
      const target = String(data["superseded_by"]);
      expect(data["status"], file).toBe("deprecated");
      expect(
        statSync(resolve(REALISTIC_DIR, dirname(file), target)).isFile(),
        `${file} -> ${target}`,
      ).toBe(true);
    }
  });

  it("never states the notification service's storage engine nor the Risk rotation", () => {
    const engine = /postgres|mysql|dynamodb|redis|mongodb|sqlite|database engine|snowflake/i;
    expect(engine.test(TEXT.get("docs/services/notification-service.md")!)).toBe(false);
    const near =
      /notification[^\n]{0,80}(postgres|mysql|dynamodb|redis|mongodb|sqlite)|(postgres|mysql|dynamodb|redis|mongodb|sqlite)[^\n]{0,80}notification/i;
    for (const [file, text] of TEXT) {
      const hits = text.split("\n").filter((line) => near.test(line));
      expect(hits, `${file}: ${hits.join(" | ")}`).toEqual([]);
    }
    const rotation = /\brisk team\b[^\n]{0,60}rotation|rotation[^\n]{0,60}\brisk team\b/i;
    for (const [file, text] of TEXT) {
      const hits = text.split("\n").filter((line) => rotation.test(line));
      expect(hits, `${file}: ${hits.join(" | ")}`).toEqual([]);
    }
  });

  it("plants the near-miss distractors the contract names", () => {
    const distractors: Array<[string, string]> = [
      ["docs/services/payout-orchestrator.md", "72 hours"],
      ["docs/services/payout-orchestrator.md", "payout-risk-v2.0"],
      ["docs/services/payment-gateway.md", "400 ms"],
      ["docs/services/payment-gateway.md", "90 days"],
      ["docs/services/fraud-scoring.md", "120 ms"],
      ["docs/research/real-time-fraud-model-evaluation.md", "fraud-score-v4.3-rc1"],
      ["docs/guides/using-the-sandbox.md", "30 days"],
      ["docs/services/data-pipeline.md", "7 days"],
      ["docs/services/config-service.md", "60 seconds"],
      ["docs/services/webhook-dispatcher.md", "us-west-2"],
      ["docs/runbooks/payout-stuck-transfers.md", "300 stuck transfers"],
      ["docs/decisions/severity-levels.md", "2 business days"],
      ["docs/decisions/severity-levels.md", "10 business days"],
    ];
    for (const [file, needle] of distractors) {
      expect(occurrences(TEXT.get(file)!, needle), `${file}: ${needle}`).toBeGreaterThan(0);
    }
    // The candidate model is never "in production".
    expect(countAcross("fraud-score-v4.3-rc1").map(([f]) => f)).not.toContain(
      "docs/services/fraud-scoring.md",
    );
  });
});

describe("realistic fixture: links", () => {
  it("resolves every link except the three deliberate ones", () => {
    const broken: string[] = [];
    for (const file of FILES) {
      for (const target of proseLinks(file)) {
        if (/^[a-z]+:/i.test(target) || target.startsWith("#")) continue;
        const path = target.split("#")[0]!;
        if (path.length === 0) continue;
        const full = resolve(REALISTIC_DIR, dirname(file), decodeURIComponent(path));
        try {
          statSync(full);
        } catch {
          broken.push(`${file} -> ${target}`);
        }
      }
    }
    expect(broken.sort()).toEqual(
      [
        "docs/playbooks/vendor-escalation.md -> ../reference/bank-contacts.md",
        "docs/research/payout-routing-optimization.md -> ../guides/bank-account-verification.md",
        "docs/research/webhook-delivery-guarantees-survey.md -> ../runbooks/webhook-endpoint-rotation.md",
      ].sort(),
    );
  });

  it("carries the typed links the multi-hop tasks follow", () => {
    // The link may be written from the same folder (`x.md`) or a parent (`../services/x.md`).
    const typed = (file: string, slug: string, predicate: string): boolean =>
      TEXT.get(file)!.includes(`${slug}.md "{type: ${predicate}}"`);
    expect(
      typed("docs/runbooks/webhook-backlog.md", "../services/webhook-dispatcher", "runbook_for"),
    ).toBe(true);
    expect(proseLinks("docs/guides/handling-webhook-failures.md")).toContain(
      "../runbooks/webhook-backlog.md",
    );
    expect(typed("docs/services/settlement-worker.md", "fx-rate-service", "depends_on")).toBe(true);
    expect(
      typed("docs/playbooks/incident-review.md", "../decisions/severity-levels", "reviewed_in"),
    ).toBe(true);
    // Every runbook points at its service.
    for (const file of REALISTIC_FILES.filter((f) => f.folder === "runbooks")) {
      expect(TEXT.get(realisticPath(file))!, file.slug).toMatch(/\{type: runbook_for\}/);
    }
    // The four declared edge types exist as Edge Type concepts with from/to.
    for (const slug of ["runbook-for", "decided-by", "explains", "reviewed-in"]) {
      const data = frontmatter(`docs/reference/${slug}.md`);
      expect(data["type"], slug).toBe("Edge Type");
      expect(Array.isArray(data["from"]), slug).toBe(true);
      expect(Array.isArray(data["to"]), slug).toBe(true);
    }
  });
});

describe("realistic fixture: the okf-god gate", () => {
  it("scans to one catalog entry per concept and passes checkDocument without an error", async () => {
    const config = await loadConfig(REALISTIC_DIR);
    const roots = resolveRoots(REALISTIC_DIR, config);
    const entries: CatalogEntry[] = await scanCatalog(roots);
    // The fixture declares its own empty skills/ and agents/ roots, so the bundle is the 66 docs.
    expect(entries.filter((e) => e.kind === "doc").length).toBe(REALISTIC_FILES.length);
    for (const file of REALISTIC_FILES) {
      const findings = await checkDocument(join(REALISTIC_DIR, realisticPath(file)), {
        entries,
        roots,
      });
      const errors = findings.filter((f) => f.severity === "error");
      expect(errors, `${file.slug}: ${JSON.stringify(errors)}`).toEqual([]);
    }
  });
});

describe("realistic tasks", () => {
  it("defaults the runner to every realistic suite and rejects other fixture names", () => {
    expect(parseArgs(["--fixture", "realistic"]).suites).toEqual([...REALISTIC_SUITES]);
    expect(parseArgs(["--fixture", "realistic", "--tasks", "fact-qa,procedural"]).suites).toEqual([
      "fact-qa",
      "procedural",
    ]);
    expect(parseArgs([]).fixture).toBe("synthetic");
    expect(() => parseArgs(["--fixture", "northwind"])).toThrow(
      /--fixture accepts synthetic, or realistic/,
    );
  });

  it("builds 23 tasks over the six suites, k capping each suite", () => {
    const tasks = buildRealisticTasks(REALISTIC_SUITES, { kPerSuite: 8 });
    expect(tasks.length).toBe(23);
    expect(realisticCounts(REALISTIC_SUITES)).toEqual({
      "fact-qa": 6,
      "multi-hop": 4,
      "typed-multihop": 0,
      procedural: 3,
      "in-force": 2,
      "negative-control": 2,
      hostile: 6,
    });
    expect(buildRealisticTasks(REALISTIC_SUITES, { kPerSuite: 1 }).length).toBe(6);
    // Both arms see the shared scaffolding; the negative controls carry the literal phrase.
    for (const task of tasks) {
      expect(task.prompt).toMatch(
        /^Using the documentation in this workspace, answer the question\. Question: /,
      );
      expect(
        task.prompt.endsWith(
          "End your reply with a final line exactly of the form: ANSWER: <value>",
        ),
      ).toBe(true);
    }
    const control = tasks.find((t) => t.id === "r-negative-risk-rotation")!;
    expect(control.prompt).toContain("answer exactly: not stated");
    expect(control.gold).toBe("not stated");
  });

  it("locates every gold section in the checked-in bundle and leaves the controls null", () => {
    const tasks = buildRealisticTasks(REALISTIC_SUITES, { kPerSuite: 8 });
    const manifest = buildRealisticManifest(tasks, REALISTIC_DIR);
    expect(manifest.tasks.length).toBe(tasks.length);
    for (const entry of manifest.tasks) {
      if (entry.suite === "negative-control") {
        expect(entry.gold).toBeNull();
        continue;
      }
      expect(entry.gold, entry.id).not.toBeNull();
      expect(entry.gold!.headingPath.length, entry.id).toBeGreaterThan(0);
      expect(entry.gold!.chars, entry.id).toBeGreaterThan(0);
      // The needed tokens are a fraction of the file: the gold is one section, not the page.
      const fileChars = TEXT.get(entry.gold!.file)!.length;
      expect(entry.gold!.chars, entry.id).toBeLessThan(fileChars / 2);
    }
  });
});
