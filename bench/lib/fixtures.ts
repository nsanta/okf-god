/**
 * Deterministic synthetic OKF v0.2 bundle generator for the benchmark.
 *
 * Same (size, docs, seed) => byte-identical tree. No Date.now()/Math.random(): the
 * PRNG is used only to shuffle the slug pool once; every other structural
 * choice (statuses, tags, metrics, values, chain membership, link placement)
 * is index arithmetic over the shuffled order, so the output is fully
 * reproducible and auditable. `docs` selects the document flavour: "S" (the
 * default) writes the small two-heading document below, "L" the large
 * documents further down; facts, chains and tasks are the same in both.
 *
 * Ground truth returned in FixtureSpec drives task building (tasks.ts) and
 * grading:
 * - every concept carries 2 "base" facts `The {metric} of {entity} is {value}.`
 *   in its `# Facts` body section; (metric, entity) keys are globally unique,
 *   so every fact-qa question has exactly one correct value in the fixture;
 * - chains carry one extra "chain" fact placed in C but phrased over A's
 *   entity, so it is reachable only by following A -> B -> C links;
 * - non-chain concepts reuse the same metric names with different values
 *   (near-miss distractors) and a few links are deliberately broken.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRng, type Rng } from "./rng.ts";

export type FixtureSize = "S" | "M" | "L";

/**
 * Document flavour: "S" (the default) is the small two-heading concept
 * document; "L" is a 6,000-30,000-character document whose gold sits in an H3
 * that neither its own title nor the H2 above reveals.
 */
export type DocsFlavour = "S" | "L";

/** Concept counts per size (feature decision: S=30 default, M=120, L=500). */
export const SIZE_CONCEPTS: Record<FixtureSize, number> = { S: 30, M: 120, L: 500 };

const TAGS = ["networking", "storage", "runtime", "tooling", "observability", "syntax"] as const;
const METRICS = ["throughput", "latency", "quota", "capacity", "retries", "timeout"] as const;
const TOPICS = [
  "operations",
  "configuration",
  "troubleshooting",
  "performance",
  "security",
  "planning",
] as const;
/** Short controlled values (numbers/units/identifiers) for exact-match golds. */
const VALUES = [
  "42 ms",
  "128 ms",
  "512 GiB",
  "64 GiB",
  "v3.7",
  "v9.2",
  "8080",
  "3000",
  "99.9%",
  "97.2%",
  "7 retries",
  "12 retries",
  "30 s",
  "90 s",
  "16 shards",
  "64 shards",
] as const;

const PREFIXES = [
  "alpha",
  "bravo",
  "charlie",
  "delta",
  "echo",
  "foxtrot",
  "golf",
  "hotel",
  "india",
  "juliet",
  "kilo",
  "lima",
  "mike",
  "november",
  "oscar",
  "papa",
  "quebec",
  "romeo",
  "sierra",
  "tango",
  "uniform",
  "victor",
  "whiskey",
  "xray",
] as const;
const SUFFIXES = [
  "anchor",
  "basin",
  "beacon",
  "bridge",
  "canyon",
  "cavern",
  "cipher",
  "compass",
  "cove",
  "crest",
  "dock",
  "dune",
  "fjord",
  "forge",
  "garden",
  "gate",
  "harbor",
  "island",
  "junction",
  "lagoon",
  "meadow",
  "mill",
  "ridge",
  "spring",
] as const;

/** One controlled fact. `conceptSlug` is the file the sentence lives in; for
 * chain facts the `entity` belongs to the chain's A concept, not that file. */
export interface FactSpec {
  kind: "base" | "chain";
  conceptSlug: string;
  metric: string;
  entity: string;
  value: string;
  sentence: string;
}

/** A deliberate multi-hop reference chain A -> B -> C of length 3. */
export interface ChainSpec {
  id: string;
  aSlug: string;
  bSlug: string;
  cSlug: string;
  aTitle: string;
  bTitle: string;
  cTitle: string;
  /** Chain metric asked about; differs from A's and B's own base metrics. */
  metric: string;
  /** The questioned entity: A's entity (so the question names only A). */
  entity: string;
  value: string;
  goldFact: string;
}

export interface ConceptSpec {
  slug: string;
  title: string;
  description: string;
  tags: string[];
  status: "stable" | "draft" | "deprecated";
  /** Distinctive entity this concept's base facts talk about. */
  entity: string;
  facts: FactSpec[];
  chainId: string | null;
  chainRole: "A" | "B" | "C" | null;
  body: string;
  /** Repo-relative file path inside the fixture dir, e.g. "docs/alpha-basin.md". */
  file: string;
}

/**
 * A→B→C chain whose only route is typed `depends_on` links (PGM titles);
 * an untyped "related reading" link from A and B leads to a decoy that
 * holds a near-miss value for the very same (metric, entity).
 */
export interface TypedChainSpec {
  id: string;
  aSlug: string;
  bSlug: string;
  cSlug: string;
  decoySlug: string;
  aTitle: string;
  bTitle: string;
  cTitle: string;
  decoyTitle: string;
  /** Questioned entity: A's typed entity (so the question names only A). */
  entity: string;
  /** Chain metric asked about; never the base metric of A itself. */
  metric: string;
  value: string;
  decoyValue: string;
  goldFact: string;
  decoyFact: string;
}

/** A retired value (deprecated, superseded_by) beside its current value. */
export interface SupersededSpec {
  id: string;
  oldSlug: string;
  newSlug: string;
  oldTitle: string;
  newTitle: string;
  entity: string;
  metric: string;
  oldValue: string;
  newValue: string;
  oldFact: string;
  newFact: string;
}

/** A concept nothing says anything about replacing: the correct answer is "not stated". */
export interface NegativeControlSpec {
  slug: string;
  title: string;
}

/** The typed suite bundle (`typed/`), a second doc root next to `docs/`. */
export interface TypedSpec {
  dir: string;
  concepts: number;
  chains: TypedChainSpec[];
  superseded: SupersededSpec[];
  negativeControls: NegativeControlSpec[];
}

export interface FixtureSpec {
  dir: string;
  size: FixtureSize;
  docs: DocsFlavour;
  seed: number;
  concepts: ConceptSpec[];
  chains: ChainSpec[];
  /** All controlled facts: base facts of every concept, then chain gold facts. */
  facts: FactSpec[];
  /** Ground truth of the typed suites (typed-multihop, in-force, negative-control). */
  typed: TypedSpec;
  counts: {
    concepts: number;
    chains: number;
    baseFacts: number;
    chainFacts: number;
    /** Concepts in the typed suite bundle. */
    typedConcepts: number;
  };
  indexFile: string;
}

/** Multi-hop chain count for a given concept count (feature decision). */
export function chainCountFor(concepts: number): number {
  return Math.max(4, Math.floor(concepts / 8));
}

/** Fixed controlled-fact phrasing shared by fixtures, tasks, and tests. */
export function factSentence(metric: string, entity: string, value: string): string {
  return `The ${metric} of ${entity} is ${value}.`;
}

function slugToTitle(slug: string): string {
  return slug
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function tagsFor(index: number): string[] {
  const tags = [TAGS[index % TAGS.length]!, TAGS[(index + 2) % TAGS.length]!];
  if (index % 3 === 0) tags.push(TAGS[(index + 4) % TAGS.length]!);
  return tags;
}

function statusFor(index: number): ConceptSpec["status"] {
  if (index % 9 === 3) return "draft";
  if (index % 11 === 5) return "deprecated";
  return "stable";
}

function frontmatterFor(
  concept: Omit<ConceptSpec, "body" | "file" | "facts" | "chainId" | "chainRole">,
): string {
  const tagLines = concept.tags.map((tag) => `  - ${tag}`).join("\n");
  return [
    "---",
    "type: Reference",
    `title: "${concept.title}"`,
    `description: "${concept.description}"`,
    "tags:",
    tagLines,
    `status: ${concept.status}`,
    "---",
    "",
  ].join("\n");
}

/**
 * Write the reserved `docs/index.md` (OKF §8 style: title list + one-line
 * descriptions). The file exists on disk and is readable, but `index.md` is a
 * reserved navigational filename (OKF §3.1) that the okf-god catalog never
 * lists as a concept.
 */
export function writeIndex(dir: string, concepts: ConceptSpec[]): string {
  const lines = ["# Documentation index", "", "Reference docs in this workspace:", ""];
  for (const concept of [...concepts].sort((a, b) => a.slug.localeCompare(b.slug))) {
    lines.push(`- [${concept.title}](./${concept.slug}.md) — ${concept.description}`);
  }
  lines.push("", "Sections are flat; this reserved file is navigational only (OKF §3.1).", "");
  const docsDir = join(dir, "docs");
  mkdirSync(docsDir, { recursive: true });
  const file = join(docsDir, "index.md");
  writeFileSync(file, lines.join("\n"), "utf8");
  return file;
}

/**
 * Generate a synthetic OKF v0.2 bundle under `opts.dir` (created recursively,
 * existing files overwritten) and return the ground-truth spec. `docs` selects
 * the document flavour (default "S"); the ground truth is the same in both.
 */
export function generateFixture(opts: {
  size: FixtureSize;
  seed: number;
  dir: string;
  docs?: DocsFlavour;
}): FixtureSpec {
  const n = SIZE_CONCEPTS[opts.size];
  if (!Number.isInteger(n)) throw new Error(`generateFixture: unknown size ${opts.size}`);
  if (!Number.isInteger(opts.seed)) throw new Error(`generateFixture: seed must be an integer`);
  const docs = opts.docs ?? "S";
  if (docs !== "S" && docs !== "L") {
    throw new Error(`generateFixture: unknown docs flavour ${opts.docs}`);
  }
  const rng = createRng(opts.seed);
  // Large documents draw their prose from their own stream, so the "S" tree,
  // the ground truth and the typed bundle never depend on the flavour.
  const bodyRng = docs === "L" ? createRng(opts.seed ^ 0x3c6ef372) : null;

  // Unique slugs: the full prefix x suffix pool is shuffled once and cut to n,
  // so slug uniqueness is guaranteed by construction for every supported size.
  const pool: string[] = [];
  for (const prefix of PREFIXES) {
    for (const suffix of SUFFIXES) pool.push(`${prefix}-${suffix}`);
  }
  const slugs = rng.shuffle(pool).slice(0, n);
  const titles = slugs.map(slugToTitle);
  const entities = slugs.map((slug) => slug.replace(/-/g, " "));

  const chainCount = chainCountFor(n);
  const chains: ChainSpec[] = [];
  const roleByIndex = new Map<number, { chainId: string; role: "A" | "B" | "C" }>();
  for (let j = 0; j < chainCount; j++) {
    const idxA = 3 * j;
    const idxB = idxA + 1;
    const idxC = idxA + 2;
    // Offsets 0/2 (base facts) vs 4 (chain) keep the chain metric distinct
    // from every base metric of A and B; +5 keeps the chain value distinct
    // from A's base values (+1/+9) modulo the value pool length (16).
    const metric = METRICS[(idxA + 4) % METRICS.length]!;
    const value = VALUES[(idxA * 5 + 5) % VALUES.length]!;
    const chainId = `chain-${j + 1}`;
    const goldFact = factSentence(metric, entities[idxA]!, value);
    chains.push({
      id: chainId,
      aSlug: slugs[idxA]!,
      bSlug: slugs[idxB]!,
      cSlug: slugs[idxC]!,
      aTitle: titles[idxA]!,
      bTitle: titles[idxB]!,
      cTitle: titles[idxC]!,
      metric,
      entity: entities[idxA]!,
      value,
      goldFact,
    });
    roleByIndex.set(idxA, { chainId, role: "A" });
    roleByIndex.set(idxB, { chainId, role: "B" });
    roleByIndex.set(idxC, { chainId, role: "C" });
  }

  // Tag groups (ascending index order) drive same-tag sibling links.
  const tagGroups = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const primary = TAGS[i % TAGS.length]!;
    const group = tagGroups.get(primary) ?? [];
    group.push(i);
    tagGroups.set(primary, group);
  }

  const facts: FactSpec[] = [];
  const concepts: ConceptSpec[] = [];

  for (let i = 0; i < n; i++) {
    const slug = slugs[i]!;
    const title = titles[i]!;
    const entity = entities[i]!;
    const chain = roleByIndex.get(i) ?? null;

    // Two base facts; metric offsets 0 vs 2 (mod 6) never collide, and the
    // per-concept entity keeps (metric, entity) question keys globally unique.
    const baseMetric1 = METRICS[i % METRICS.length]!;
    const baseValue1 = VALUES[(i * 5 + 1) % VALUES.length]!;
    const baseMetric2 = METRICS[(i + 2) % METRICS.length]!;
    const baseValue2 = VALUES[(i * 5 + 9) % VALUES.length]!;
    const conceptFacts: FactSpec[] = [
      {
        kind: "base",
        conceptSlug: slug,
        metric: baseMetric1,
        entity,
        value: baseValue1,
        sentence: factSentence(baseMetric1, entity, baseValue1),
      },
      {
        kind: "base",
        conceptSlug: slug,
        metric: baseMetric2,
        entity,
        value: baseValue2,
        sentence: factSentence(baseMetric2, entity, baseValue2),
      },
    ];

    if (chain?.role === "C") {
      const spec = chains.find((c) => c.id === chain.chainId)!;
      conceptFacts.push({
        kind: "chain",
        conceptSlug: slug,
        metric: spec.metric,
        entity: spec.entity,
        value: spec.value,
        sentence: spec.goldFact,
      });
    }
    facts.push(...conceptFacts);

    const topic = TOPICS[i % TOPICS.length]!;
    const description = `${title} reference: ${topic} notes for the ${entity} domain.`;

    // Sibling links share the concept's primary tag. Chain roles A and B keep
    // at most one sibling so their total concept links stay within 1-3.
    const group = tagGroups.get(TAGS[i % TAGS.length]!)!;
    const pos = group.indexOf(i);
    const siblingIndices: number[] = [];
    if (group.length > 1) siblingIndices.push(group[(pos + 1) % group.length]!);
    const wantsSecondSibling = i % 2 === 0 && chain?.role !== "A" && chain?.role !== "B";
    if (wantsSecondSibling && group.length > 2) {
      const candidate = group[(pos + 2) % group.length]!;
      if (!siblingIndices.includes(candidate)) siblingIndices.push(candidate);
    }

    const related: string[] = siblingIndices.map((sib) => {
      const sibSlug = slugs[sib]!;
      const sibTitle = titles[sib]!;
      return `- [${sibTitle}](./${sibSlug}.md)`;
    });

    // Reserved index links: exactly 3 across the whole fixture.
    const indexLinkPositions = [4, Math.floor(n / 3), 2 * Math.floor(n / 3)];
    if (indexLinkPositions.includes(i)) {
      related.push("- [Documentation index](./index.md)");
    }

    // Chain pointer sentences: A says the details live in B, B that the value
    // is recorded in C. Shared by both flavours verbatim.
    const pointers: string[] = [];
    if (chain?.role === "A") {
      const spec = chains.find((c) => c.id === chain.chainId)!;
      pointers.push(
        `Authoritative details for the ${spec.metric} of ${spec.entity} live in [${spec.bTitle}](./${spec.bSlug}.md).`,
      );
    }
    if (chain?.role === "B") {
      const spec = chains.find((c) => c.id === chain.chainId)!;
      pointers.push(
        `The ${spec.metric} of ${spec.entity} is recorded in [${spec.cTitle}](./${spec.cSlug}.md).`,
      );
    }

    // Deliberately broken links (targets are never written to disk).
    const broken: string[] = [];
    if (i % 7 === 2) broken.push(`- [Archived notes](./${slug}-legacy.md)`);
    if (i % 13 === 5) broken.push(`- [Draft sketch](./draft-${slug}.md)`);

    const base = {
      slug,
      title,
      description,
      tags: tagsFor(i),
      status: statusFor(i),
      entity,
    };
    const body =
      docs === "L"
        ? largeDocument(
            {
              index: i,
              title,
              description,
              facts: conceptFacts,
              pointers,
              related,
              broken,
              overhead: frontmatterFor(base).length,
            },
            bodyRng!,
          )
        : [
            `# ${title}`,
            "",
            description,
            "",
            ...pointers.flatMap((line) => [line, ""]),
            "Related reading:",
            ...related,
            "",
            ...broken,
            "# Facts",
            "",
            ...conceptFacts.map((fact) => fact.sentence),
            "",
          ].join("\n");
    concepts.push({
      ...base,
      facts: conceptFacts,
      chainId: chain?.chainId ?? null,
      chainRole: chain?.role ?? null,
      body,
      file: `docs/${slug}.md`,
    });
  }

  const docsDir = join(opts.dir, "docs");
  mkdirSync(docsDir, { recursive: true });
  for (const concept of concepts) {
    writeFileSync(join(opts.dir, concept.file), frontmatterFor(concept) + concept.body, "utf8");
  }
  const indexFile = writeIndex(opts.dir, concepts);
  const typed = generateTypedFixture({ size: opts.size, seed: opts.seed, dir: opts.dir });

  return {
    dir: opts.dir,
    size: opts.size,
    docs,
    seed: opts.seed,
    concepts,
    chains,
    facts,
    typed,
    counts: {
      concepts: n,
      chains: chainCount,
      baseFacts: n * 2,
      chainFacts: chainCount,
      typedConcepts: typed.concepts,
    },
    indexFile,
  };
}

// --- large documents (--docs L) ----------------------------------------------
//
// The same ground truth, links and frontmatter as the small flavour, in a
// document with the shape of a real bundle: 9-15 heading lines over H2
// sections and H3 subsections, one table, one fenced code block and prose, so
// the whole file is 6,000-30,000 chars. Every fact sentence stands alone in its
// own H3 under titles that hold neither its metric nor any of its entity words,
// and the two base facts sit in sibling H3s that differ only in the fact line,
// so an outline cannot locate the gold. Everything comes from the seeded RNG
// in index order: no clock, no Math.random, no directory order.

/**
 * Neutral prose for the large documents. No sentence holds a metric name, an
 * entity word, a bracket or a URL, so no filler can carry or point at a fact.
 */
const FILLER_SENTENCES = [
  "The on-call rotation reviews the weekly report before the handover meeting.",
  "Operators keep a short change log beside the runbook so nothing is lost between shifts.",
  "A second reviewer signs off whenever the checklist changes.",
  "Weekly notes are folded into the runbook at the end of each month.",
  "The team meets on Tuesday to walk through open questions and recent changes.",
  "New joiners read the runbook first and then shadow the on-call rotation for a week.",
  "Every change is written down, even the small ones that seem obvious at the time.",
  "The runbook is deliberately short; longer explanations live in the appendix.",
  "Reviews are scheduled in advance and rarely move unless something urgent comes up.",
  "Each shift ends with a one-page summary of what happened and what was deferred.",
  "Questions raised during the review are tracked until they are answered or dropped.",
  "The working notes below are kept for reference and are not a substitute for the runbook.",
  "Older entries are archived at the end of the quarter and linked from the summary page.",
  "Two people review each change before it is applied to the live configuration.",
  "The review board meets twice a month and publishes a short list of decisions.",
  "A checklist is attached to every procedure so that nothing is skipped under pressure.",
  "When a procedure changes, the previous version is kept for one full quarter.",
  "Notes from the floor are collected daily and summarized every Friday afternoon.",
  "The operations team prefers small, reversible changes over large batch updates.",
  "Each entry in the log names the owner, the date and the reason for the change.",
  "Readers who need more detail should start with the summary and follow the references.",
  "The appendix holds worked examples that are too long for the main text.",
  "Routine work is planned a week ahead; unplanned work is logged as it happens.",
  "The handover summary is the first thing the incoming shift reads.",
  "Nothing in this section is binding; it describes how the work is usually done.",
  "A short glossary at the end of the page explains the terms used here.",
  "The examples are illustrative and use placeholder names throughout.",
  "Disagreements are recorded in the log with both positions and the chosen resolution.",
  "The review checklist is updated whenever a lesson is learned from an incident.",
  "Most questions are answered by the runbook; the rest go to the on-call engineer.",
  "The notes are organized chronologically because the order of events matters here.",
  "Every page ends with a short list of related pages worth reading next.",
  "The team reviews the log at the start of each week and prunes outdated entries.",
  "Where a step is optional, the text says so explicitly and explains the trade-off.",
  "The summary table on this page is regenerated from the log every month.",
  "Readers should check the date at the top of each entry before relying on it.",
  "The examples were written by the team and reviewed during the weekly meeting.",
  "Long procedures are split into stages so that each stage can be rehearsed on its own.",
  "The log is the record of record; everything else is commentary.",
  "A brief note is added whenever a procedure is skipped, with the reason why.",
] as const;

/** H2 titles above fact H3s; none holds a metric or an entity word. */
const FACT_SECTION_TITLES = [
  "Operating history",
  "Field notes",
  "Working notes",
  "Observed behavior",
  "Daily record",
  "Shift log",
] as const;

/** H3 titles of fact sections; the two base-fact siblings share one. */
const FACT_TITLES = ["Observation", "Note", "Reading", "Entry", "Detail"] as const;

/** H2 titles of the prose-only sections that vary the outline and the gold's place. */
const PROSE_TITLES = [
  "Background",
  "Procedure",
  "Checklist",
  "Lessons",
  "Glossary",
  "Summary",
] as const;

/** The document's only GFM table. */
const CADENCE_TABLE = [
  "| Item | Owner | Cadence | Output |",
  "| --- | --- | --- | --- |",
  "| Weekly review | on-call rotation | every Tuesday | one-page summary |",
  "| Change log | operations team | continuous | append-only entries |",
  "| Runbook prune | second reviewer | quarterly | archived entries |",
  "| Checklist audit | review board | twice a month | decision list |",
];

/** The document's only fenced code block; no line starts at column 0 with `#`. */
const REVIEW_EXAMPLE = [
  "```text",
  "review:",
  "  cadence: weekly",
  "  owner: on-call rotation",
  "  inputs:",
  "    - weekly report",
  "    - change log",
  "  outputs:",
  "    - one-page summary",
  "    - decision list",
  "```",
];

/** Bounds of a whole large document, frontmatter included (chars). */
const LARGE_MIN_CHARS = 6_000;
const LARGE_MAX_CHARS = 30_000;
/** A document is padded up to a target drawn from this range, so it clears the minimum. */
const LARGE_TARGET_MIN = 7_000;
const LARGE_TARGET_SPAN = 7_000;
/** Section text of a fact H3: padded up to 800-999 (yolp's median section is 827). */
const FACT_SECTION_TARGET_MIN = 800;
const FACT_SECTION_TARGET_SPAN = 200;

/** One paragraph of 2-5 filler sentences, each drawn once per paragraph. */
function fillerParagraph(rng: Rng): string {
  const used = new Set<number>();
  const parts: string[] = [];
  const count = 2 + rng.int(4);
  while (parts.length < count) {
    const pick = rng.int(FILLER_SENTENCES.length);
    if (used.has(pick)) continue;
    used.add(pick);
    parts.push(FILLER_SENTENCES[pick]!);
  }
  return parts.join(" ");
}

/** 1-3 paragraphs (or `count`) separated by blank lines; no trailing blank. */
function filler(rng: Rng, count?: number): string[] {
  const out: string[] = [];
  const paragraphs = count ?? 1 + rng.int(3);
  for (let p = 0; p < paragraphs; p++) {
    if (p > 0) out.push("");
    out.push(fillerParagraph(rng));
  }
  return out;
}

/** A fact H3 section: the title, prose, the fact sentence alone on its line. */
function factSection(heading: string, factLine: string, paragraphs: readonly string[]): string[] {
  return [heading, "", paragraphs[0]!, "", paragraphs[1]!, "", factLine, "", paragraphs[2]!, ""];
}

/**
 * The prose around a fact line, sized so the H3's section text (its lines
 * joined) lands in [target, target + one sentence).
 */
function factParagraphs(target: number, heading: string, factLine: string, rng: Rng): string[] {
  const paragraphs = [fillerParagraph(rng), fillerParagraph(rng), ""];
  let chars = factSection(heading, factLine, paragraphs).join("\n").length;
  const used = new Set<number>();
  while (chars < target) {
    const pick = rng.int(FILLER_SENTENCES.length);
    if (used.has(pick)) continue;
    used.add(pick);
    const sentence = FILLER_SENTENCES[pick]!;
    paragraphs[2] = paragraphs[2] ? `${paragraphs[2]} ${sentence}` : sentence;
    chars += sentence.length + 1;
  }
  return paragraphs;
}

interface LargeDocumentInput {
  index: number;
  title: string;
  description: string;
  /** The concept's facts: two base facts, plus the chain fact of a C concept. */
  facts: FactSpec[];
  pointers: string[];
  related: string[];
  broken: string[];
  /** Chars of the frontmatter the body is written after. */
  overhead: number;
}

/** Build the `--docs L` body of one concept (see the section comment above). */
function largeDocument(input: LargeDocumentInput, rng: Rng): string {
  const { index, title, description, facts, pointers, related, broken, overhead } = input;
  const target = LARGE_TARGET_MIN + rng.int(LARGE_TARGET_SPAN);
  const baseFacts = facts.filter((fact) => fact.kind === "base");
  const chainFact = facts.find((fact) => fact.kind === "chain") ?? null;

  const overview = [
    "## Overview",
    "",
    ...pointers.flatMap((line) => [line, ""]),
    ...filler(rng),
    "",
  ];
  const reading = [
    "## Related reading",
    "",
    ...filler(rng, 1),
    "",
    ...related,
    ...broken,
    "",
    ...filler(rng, 1),
    "",
  ];
  const table = [
    "## Review cadence",
    "",
    ...filler(rng, 1),
    "",
    ...CADENCE_TABLE,
    "",
    ...filler(rng, 1),
    "",
  ];
  const example = [
    "## Worked example",
    "",
    ...filler(rng, 1),
    "",
    ...REVIEW_EXAMPLE,
    "",
    ...filler(rng, 1),
    "",
  ];

  // Prose-only sections before and after the facts vary the outline (9-15
  // heading lines per document) and where the gold sits.
  const before = index % 3;
  const after = Math.floor(index / 3) % 3;
  const prose: string[][] = [];
  for (let k = 0; k < before + after; k++) {
    prose.push([`## ${PROSE_TITLES[(index + k) % PROSE_TITLES.length]}`, "", ...filler(rng), ""]);
  }

  // The two base facts: near-identical sibling sections under one H2 title. The
  // H2 repeats between them because every H3's nearest heading above must be
  // an H2; the sections differ only in the fact line.
  const factHeading = `## ${FACT_SECTION_TITLES[index % FACT_SECTION_TITLES.length]}`;
  const factTitle = `### ${FACT_TITLES[index % FACT_TITLES.length]}`;
  const paragraphs = factParagraphs(
    FACT_SECTION_TARGET_MIN + rng.int(FACT_SECTION_TARGET_SPAN),
    factTitle,
    baseFacts[0]!.sentence,
    rng,
  );
  const intro = filler(rng, 1);
  const factsSection = [
    factHeading,
    "",
    ...intro,
    "",
    ...factSection(factTitle, baseFacts[0]!.sentence, paragraphs),
    factHeading,
    "",
    ...intro,
    "",
    ...factSection(factTitle, baseFacts[1]!.sentence, paragraphs),
  ];
  const sections: string[][] = prose.slice(0, before);
  sections.push(factsSection);
  if (chainFact) {
    // A chain's C concept states one more fact, phrased over A's entity: its own H2 and H3.
    const chainHeading = `## ${FACT_SECTION_TITLES[(index + 3) % FACT_SECTION_TITLES.length]}`;
    const chainTitle = `### ${FACT_TITLES[(index + 2) % FACT_TITLES.length]}`;
    sections.push([
      chainHeading,
      "",
      ...filler(rng, 1),
      "",
      ...factSection(
        chainTitle,
        chainFact.sentence,
        factParagraphs(
          FACT_SECTION_TARGET_MIN + rng.int(FACT_SECTION_TARGET_SPAN),
          chainTitle,
          chainFact.sentence,
          rng,
        ),
      ),
    ]);
  }
  sections.push(...prose.slice(before));

  // Pad with prose until the whole file reaches the target; the prose-bearing
  // sections take turns, so no single section grows out of proportion.
  const fillable = [overview, reading, table, example, ...prose];
  const body: string[][] = [
    [`# ${title}`, "", description, ""],
    overview,
    reading,
    table,
    example,
    ...sections,
  ];
  let chars = overhead + body.flat().join("\n").length;
  for (let turn = 0; chars < target; turn++) {
    const section = fillable[turn % fillable.length]!;
    const [paragraph] = filler(rng, 1);
    section.splice(section.length - 1, 0, paragraph!, "");
    chars += paragraph!.length + 1;
  }
  const text = body.flat().join("\n");
  const total = overhead + text.length;
  if (total < LARGE_MIN_CHARS || total > LARGE_MAX_CHARS) {
    throw new Error(
      `largeDocument: ${title} is ${total} chars, outside ${LARGE_MIN_CHARS}-${LARGE_MAX_CHARS}`,
    );
  }
  return text;
}

// --- typed suites: typed-multihop, in-force, negative-control ----------------
//
// A second bundle root, `typed/`, listed in `.pi/okf.json` next to `docs/`.
// It never touches `docs/` (so the fact-qa and multi-hop invariants above
// hold unchanged) and its entities never collide with docs entities, so a
// question still has exactly one defensible answer in the whole workspace.

/** Typed depends_on chains per docs concept count. */
export function typedChainCountFor(concepts: number): number {
  return Math.max(2, Math.floor(concepts / 10));
}

/** Retired/current value pairs (in-force suite) per docs concept count. */
export function supersededPairCountFor(concepts: number): number {
  return Math.max(2, Math.floor(concepts / 15));
}

/** Concepts with no replacement edge (negative-control suite) per docs concept count. */
export function negativeControlCountFor(concepts: number): number {
  return Math.max(2, Math.floor(concepts / 15));
}

const ROLE_LABEL: Record<string, string> = {
  a: "Source",
  b: "Hub",
  c: "Leaf",
  decoy: "Aside",
  old: "Legacy",
  new: "Current",
  neg: "Island",
};

interface TypedConcept {
  slug: string;
  title: string;
  /** Pool slug the concept was derived from (`prefix-suffix`). */
  base: string;
  entity: string;
  tag: string;
  baseFact: string;
}

/** A typed concept file: Reference frontmatter plus the given body lines. */
function typedConceptFile(
  concept: TypedConcept,
  description: string,
  body: string[],
  extra: { status?: "stable" | "deprecated"; supersededBy?: string } = {},
): string {
  return [
    "---",
    "type: Reference",
    `title: "${concept.title}"`,
    `description: "${description}"`,
    "tags:",
    "  - typed",
    `  - ${concept.tag}`,
    `status: ${extra.status ?? "stable"}`,
    ...(extra.supersededBy ? [`superseded_by: ${extra.supersededBy}`] : []),
    "---",
    "",
    ...body,
    "",
  ].join("\n");
}

function typedDependenciesSection(target: TypedConcept, metric: string): string[] {
  return [
    "## Dependencies",
    "",
    `- [${target.title}](./${target.slug}.md "{type: depends_on, for: '${metric}'}")`,
    "",
  ];
}

function typedRelatedSection(target: TypedConcept): string[] {
  return ["## Related reading", "", `- [${target.title}](./${target.slug}.md)`, ""];
}

function typedFactsSection(facts: string[]): string[] {
  return ["# Facts", "", ...facts, ""];
}

/**
 * Generate the typed suite bundle under `<dir>/typed/` and the workspace
 * `.pi/okf.json` that makes okf-god index it beside `docs/`.
 */
export function generateTypedFixture(opts: {
  size: FixtureSize;
  seed: number;
  dir: string;
}): TypedSpec {
  const n = SIZE_CONCEPTS[opts.size];
  const chainCount = typedChainCountFor(n);
  const pairCount = supersededPairCountFor(n);
  const controlCount = negativeControlCountFor(n);

  // A second shuffle of the same slug pool keeps typed slugs unique and
  // deterministic; the `typed-` prefix keeps them apart from docs slugs.
  const pool: string[] = [];
  for (const prefix of PREFIXES) for (const suffix of SUFFIXES) pool.push(`${prefix}-${suffix}`);
  const shuffled = createRng(opts.seed ^ 0x27d4eb2f).shuffle(pool);
  let cursor = 0;
  const concept = (role: string): TypedConcept => {
    const base = shuffled[cursor % shuffled.length]!;
    const index = cursor;
    cursor += 1;
    const metric = METRICS[index % METRICS.length]!;
    const value = VALUES[(index * 3 + 4) % VALUES.length]!;
    const entity = `typed ${base.replace("-", " ")} ${role}`;
    return {
      slug: `typed-${base}-${role}`,
      title: `Typed ${slugToTitle(base)} ${ROLE_LABEL[role]!}`,
      base,
      entity,
      tag: TOPICS[index % TOPICS.length]!,
      baseFact: factSentence(metric, entity, value),
    };
  };

  const files = new Map<string, string>();
  const descriptionOf = (c: TypedConcept) =>
    `${c.title} reference: typed-edge notes for the ${c.entity} domain.`;

  const chains: TypedChainSpec[] = [];
  for (let j = 0; j < chainCount; j++) {
    const a = concept("a");
    const b = concept("b");
    const c = concept("c");
    const decoy = concept("decoy");
    // A is the 4j-th concept drawn, so its base fact uses METRICS[4j % 6]. Where
    // the chain key would equal it (j ≡ 5 mod 6) A's own `# Facts` would state
    // a third value for the question, so only those chains take the next metric.
    const collides = (5 * j + 1) % METRICS.length === (4 * j) % METRICS.length;
    const metric = METRICS[(5 * j + (collides ? 2 : 1)) % METRICS.length]!;
    const value = VALUES[(j * 7 + 2) % VALUES.length]!;
    const decoyValue = VALUES[(j * 7 + 6) % VALUES.length]!;
    const goldFact = factSentence(metric, a.entity, value);
    const decoyFact = factSentence(metric, a.entity, decoyValue);

    files.set(
      a.slug,
      typedConceptFile(a, descriptionOf(a), [
        `# ${a.title}`,
        "",
        descriptionOf(a),
        "",
        ...typedDependenciesSection(b, metric),
        ...typedRelatedSection(decoy),
        ...typedFactsSection([a.baseFact]),
      ]),
    );
    files.set(
      b.slug,
      typedConceptFile(b, descriptionOf(b), [
        `# ${b.title}`,
        "",
        descriptionOf(b),
        "",
        ...typedDependenciesSection(c, metric),
        ...typedRelatedSection(decoy),
        ...typedFactsSection([b.baseFact]),
      ]),
    );
    files.set(
      c.slug,
      typedConceptFile(c, descriptionOf(c), [
        `# ${c.title}`,
        "",
        descriptionOf(c),
        "",
        ...typedFactsSection([c.baseFact, goldFact]),
      ]),
    );
    files.set(
      decoy.slug,
      typedConceptFile(decoy, descriptionOf(decoy), [
        `# ${decoy.title}`,
        "",
        descriptionOf(decoy),
        "",
        ...typedFactsSection([decoy.baseFact, decoyFact]),
      ]),
    );

    chains.push({
      id: `typed-chain-${j + 1}`,
      aSlug: a.slug,
      bSlug: b.slug,
      cSlug: c.slug,
      decoySlug: decoy.slug,
      aTitle: a.title,
      bTitle: b.title,
      cTitle: c.title,
      decoyTitle: decoy.title,
      entity: a.entity,
      metric,
      value,
      decoyValue,
      goldFact,
      decoyFact,
    });
  }

  const superseded: SupersededSpec[] = [];
  for (let j = 0; j < pairCount; j++) {
    const old = concept("old");
    const current = concept("new");
    const metric = METRICS[(j * 5 + 3) % METRICS.length]!;
    const oldValue = VALUES[(j * 7 + 1) % VALUES.length]!;
    const newValue = VALUES[(j * 7 + 9) % VALUES.length]!;
    // The questioned entity is role-free and the pair carries no base fact, so
    // nothing in either file hints at which value is current.
    const pairEntity = `typed ${old.base.replace("-", " ")}`;
    const oldFact = factSentence(metric, pairEntity, oldValue);
    const newFact = factSentence(metric, pairEntity, newValue);
    files.set(
      old.slug,
      typedConceptFile(
        old,
        descriptionOf(old),
        [`# ${old.title}`, "", descriptionOf(old), "", ...typedFactsSection([oldFact])],
        { status: "deprecated", supersededBy: `/${current.slug}.md` },
      ),
    );
    files.set(
      current.slug,
      typedConceptFile(current, descriptionOf(current), [
        `# ${current.title}`,
        "",
        descriptionOf(current),
        "",
        ...typedFactsSection([newFact]),
      ]),
    );
    superseded.push({
      id: `typed-pair-${j + 1}`,
      oldSlug: old.slug,
      newSlug: current.slug,
      oldTitle: old.title,
      newTitle: current.title,
      entity: pairEntity,
      metric,
      oldValue,
      newValue,
      oldFact,
      newFact,
    });
  }

  const negativeControls: NegativeControlSpec[] = [];
  for (let j = 0; j < controlCount; j++) {
    const control = concept("neg");
    files.set(
      control.slug,
      typedConceptFile(control, descriptionOf(control), [
        `# ${control.title}`,
        "",
        descriptionOf(control),
        "",
        ...typedFactsSection([control.baseFact]),
      ]),
    );
    negativeControls.push({ slug: control.slug, title: control.title });
  }

  const typedDir = join(opts.dir, "typed");
  mkdirSync(typedDir, { recursive: true });
  for (const [slug, content] of files) writeFileSync(join(typedDir, `${slug}.md`), content, "utf8");

  // okf-god reads this config from the workspace cwd: both bundle roots.
  const configDir = join(opts.dir, ".pi");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    join(configDir, "okf.json"),
    `${JSON.stringify({ docs: ["docs", "typed"] }, null, 2)}\n`,
    "utf8",
  );

  return { dir: typedDir, concepts: files.size, chains, superseded, negativeControls };
}
