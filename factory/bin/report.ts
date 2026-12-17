/**
 * Report generation and validation: the HTML projections of a job's files
 * (the facts tables, report.html scaffold, the artifact-forger contract check,
 * report status/column/due) used by `job.ts`. Pure file reads and string
 * building; no writes or state live here.
 */
import { existsSync, globSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { splitlines } from "./lib.ts";
import {
  REPO,
  die,
  elapsed,
  esc,
  escapeRe,
  firstLine,
  header,
  jobDir,
  money,
  now,
  repr,
  surfaceLabel,
  type Job,
} from "./job-common.ts";

export const STARTER = [
  "<!-- GENRE:DASHBOARD STARTER -->",
  "<!-- /GENRE:DASHBOARD STARTER -->",
] as const;

export const KIT = "<!-- GENRE:DOCUMENT KIT -->";

export const UNUSED_CDNS = [
  '<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js"></script>',
  '<script src="https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.min.js"></script>',
];

export const FOOTER =
  "Markdown remains the source of truth — this artifact is a projection for review.";

export const FILE_ORDER = [
  "issue.md",
  "intake.md",
  "spec.md",
  "build.md",
  "decision.md",
  "rejection.md",
];

export const REPORT_STAGES = ["needs-human", "merged", "rejected"];

export const CONTRACT_RE = /<!-- contract:artifact-forger v(\d+) -->/;

export const PROSE_TAGS = new Set([
  "p",
  "h2",
  "h3",
  "ul",
  "ol",
  "li",
  "a",
  "code",
  "strong",
  "em",
  "b",
  "i",
  "br",
  "div",
  "span",
  "table",
  "thead",
  "tbody",
  "tr",
  "td",
  "th",
  "small",
  "sup",
  "sub",
  "blockquote",
]);

export function alink(url: string | null | undefined, text: string): string {
  return url ? `<a href="${esc(url)}">${esc(text)}</a>` : esc(text);
}

/** The project's copy of pi-artifact-forger's design contract,
 * `artifacts/_template.html`. /factory-install bootstraps it from the installed
 * package, only when missing: a project that has one, stale or not, keeps it. */
export function designContract(): [string, string] {
  const path = join(REPO, "artifacts", "_template.html");
  const hint =
    "run /factory-install; it bootstraps the design contract when pi-artifact-forger is installed";
  if (!existsSync(path)) die(`artifacts/_template.html is missing: ${hint}`);
  const text = readFileSync(path, "utf8");
  const m = CONTRACT_RE.exec(text);
  if (!m || Number(m[1]) < 2 || !text.includes(KIT) || !STARTER.every((s) => text.includes(s))) {
    const have = m ? `contract v${m[1]}` : "no contract marker";
    die(`artifacts/_template.html has no Document Kit (${have}): delete it and ${hint}`);
  }
  return [text, `v${m[1]}`];
}

/** The design contract as a document: the dashboard starter sliced out and
 * `body` in its place, the CDN tags a report never uses dropped, the header
 * filled. Everything the kit needs stays byte for byte. */
export function skeleton(
  contract: string,
  title: string,
  badge: string,
  subtitle: string,
  body: string,
): string {
  let out = contract;
  const start = out.indexOf(STARTER[0]),
    end = out.indexOf(STARTER[1]);
  if (start !== -1 && end !== -1)
    out = out.slice(0, start) + body.trim() + "\n" + out.slice(end + STARTER[1].length);
  for (const tag of UNUSED_CDNS)
    out = out.replace(new RegExp(`[ \\t]*${escapeRe(tag)}[ \\t]*\\r?\\n?`, "g"), "");
  out = out.replace(/>\s*Template\s*</, `>${esc(badge)}<`);
  out = out.replace("Concise subtitle, scope, or date", esc(subtitle));
  out = out.replace("<title>Artifact Template</title>", `<title>${esc(title)}</title>`);
  return out.replace(">Artifact Title</h1>", `>${esc(title)}</h1>`);
}

/** A .doc-table; the cells come in already escaped. */
export function table(headers: string[], rows: string[][]): string {
  const head = headers.map((h) => `<th>${esc(h)}</th>`).join("");
  const body = rows.map((row) => `<tr>${row.map((c) => `<td>${c}</td>`).join("")}</tr>\n`).join("");
  return `<table class="doc-table">\n<thead><tr>${head}</tr></thead>\n<tbody>\n${body}</tbody>\n</table>`;
}

/** The numbers a report quotes, rendered once so the forger never computes. */
export function reportFacts(job: Job): string {
  const intake = job.intake ?? {};
  const reviews =
    Object.entries(job.reviews ?? {})
      .map(([r, v]) => `${r}:${v}`)
      .join(" ") || "-";
  return (
    "facts: " +
    [
      `stage ${job.stage}`,
      `round ${job.round} of ${job.round_limit ?? "?"}`,
      `gate ${job.gate || "-"}`,
      `reviews ${reviews}`,
      `risk ${intake.risk || "-"}`,
      `cost $${money(job.cost_usd ?? 0)}`,
      `reports $${money(job.report_cost_usd ?? 0)}`,
      `elapsed ${elapsed(job)}`,
      job.pr ? `PR #${job.pr}` : "PR -",
    ].join(" · ")
  );
}

/** The dashboard's order: the pipeline's own files, then everything else, then the rounds. */
export function fileRank(d: string, p: string): [number, number, string] {
  const rel = relative(d, p).split("\\").join("/");
  if (FILE_ORDER.includes(rel)) return [0, FILE_ORDER.indexOf(rel), rel];
  const m = /^round-(\d+)\/(.+)$/.exec(rel);
  return m ? [2, Number(m[1]), m[2]!] : [1, 0, rel];
}

/** The At a glance, Rounds and Files tables: the facts, rendered by the script. */
export function reportTables(job: Job): [string, string, string] {
  const d = jobDir(job.id);
  const intake = job.intake ?? {};
  const reviews =
    Object.entries(job.reviews ?? {})
      .map(([r, v]) => `${r}: ${v}`)
      .join(" ") || "-";
  const glance = table(
    ["Field", "Value"],
    [
      ["Stage", esc(job.stage)],
      ["Round", esc(`${job.round} of ${job.round_limit ?? "?"}`)],
      ["Risk", esc(intake.risk ?? "-")],
      ["Surfaces", esc((intake.surfaces ?? []).map(surfaceLabel).join(", ") || "none")],
      ["Gate", esc(job.gate || "-")],
      ["Reviews", esc(reviews)],
      ["Cost", esc(`$${money(job.cost_usd ?? 0)}`)],
      ["Reports cost", esc(`$${money(job.report_cost_usd ?? 0)}`)],
      ["Elapsed", esc(elapsed(job))],
      ["Issue", alink(job.issue_url, `#${job.issue}`)],
      ["PR", job.pr ? alink(job.pr_url, `#${job.pr}`) : "-"],
    ],
  );
  const rounds: string[][] = [];
  for (let n = 1; n <= job.round; n++) {
    const rd = join(d, `round-${n}`);
    const checks = join(rd, "checks.md");
    const h = existsSync(checks) ? header(checks) : {};
    const secs = existsSync(checks)
      ? /^Exit \d+ in (\d+)s\./m.exec(readFileSync(checks, "utf8"))
      : null;
    const verdicts =
      readdirSync(rd)
        .filter((name) => /^review-.*\.md$/.test(name))
        .sort()
        .map((name) => {
          const m = /^VERDICT:\s*(PASS|CHANGES)$/.exec(firstLine(join(rd, name)) ?? "");
          return `${name.replace(/^review-/, "").replace(/\.md$/, "")}: ${m ? m[1] : "invalid"}`;
        })
        .join(", ") || "-";
    rounds.push([
      String(n),
      esc(h.GATE || "not run"),
      esc((h.COMMIT || "-").slice(0, 7)),
      esc(secs ? `${secs[1]}s` : "-"),
      esc(verdicts),
    ]);
  }
  const files = globSync("**/*.md", { cwd: d })
    .map((p) => join(d, p))
    .sort((a, b) => {
      const [x, y] = [fileRank(d, a), fileRank(d, b)];
      return x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2]);
    });
  return [
    glance,
    rounds.length ? table(["Round", "Gate", "Commit", "Checks", "Reviews"], rounds) : "",
    table(
      ["File", "First line"],
      files.map((p) => [esc(relative(d, p).split("\\").join("/")), esc(firstLine(p) || "(empty)")]),
    ),
  ];
}

/** report.html as the forger gets it: the facts in tables, one placeholder per prose section. */
export function reportHtml(job: Job, contract: string): string {
  const d = jobDir(job.id);
  const [glance, rounds, files] = reportTables(job);
  const body = [
    '<div class="doc">',
    '  <nav class="doc-toc" aria-label="Table of contents"></nav>',
    '  <article class="doc-body">',
    "    <!-- report:tldr -->",
    `    <h2>At a glance</h2>\n    ${glance}`,
  ];
  if (existsSync(join(d, "intake.md"))) body.push("    <!-- report:asked -->");
  if (existsSync(join(d, "spec.md")) || existsSync(join(d, "build.md")))
    body.push("    <!-- report:story -->");
  if (rounds) body.push(`    <h2>Rounds</h2>\n    ${rounds}`);
  if (existsSync(join(d, "decision.md")) || existsSync(join(d, "rejection.md")))
    body.push("    <!-- report:decision -->");
  if (job.stage === "needs-human") body.push("    <!-- report:next -->");
  body.push(
    `    <h2>Files</h2>\n    ${files}`,
    `    <div class="doc-footer">${FOOTER} Forged ${now()} · <a href="../../dashboard.html">Dashboard</a></div>`,
    "  </article>",
    "</div>",
  );
  const subtitle = `Job ${job.id} · issue #${job.issue} · ${job.stage}`;
  return skeleton(contract, job.title, job.stage, subtitle, body.join("\n"));
}

/** The first problem with a forged report, or null: what would break the
 * file:// contract, or let the issue's text through as markup. */
export function validateReport(path: string, job: Job | null = null): string | null {
  const text = readFileSync(path, "utf8");
  if (!text.trimStart().startsWith("<!DOCTYPE html>") || !text.trimEnd().endsWith("</html>")) {
    return "not a whole document: the doctype or </html> is missing";
  }
  if (!CONTRACT_RE.test(text)) return "the design contract marker is missing";
  CONTRACT_RE.lastIndex = 0;
  if (text.includes("@latest")) return "an unpinned CDN tag (@latest)";
  for (const url of [
    ...text.matchAll(/<script(?=[\s>])[^>]*\bsrc\s*=\s*["']([^"']*)/g),
    ...text.matchAll(/<link(?=[\s>])[^>]*\bhref\s*=\s*["']([^"']*)/g),
  ].map((m) => m[1]!)) {
    if (!url.startsWith("https://")) return `a script or stylesheet that isn't on https: ${url}`;
  }
  // The contract's own script tags are the ceiling: its shared script even
  // mentions `<script>` in a comment, so count opens and closes its way.
  const contractText = contractTextAfterCdns();
  const allowed = (contractText.match(/<script(?=[\s>])/g) ?? []).length;
  const opens = (text.match(/<script(?=[\s>])/g) ?? []).length;
  const closes = text.split("</script>").length - 1;
  if (
    opens > allowed ||
    opens - closes !== allowed - (contractText.split("</script>").length - 1)
  ) {
    return "a <script> tag the contract doesn't have, or an unbalanced one";
  }
  const left = /<!-- report:(\w+) -->/.exec(text);
  if (left) return `the placeholder report:${left[1]} is left`;
  if (text.includes("Artifact Title") || text.includes("<title>Artifact Template</title>"))
    return "the template's title is left";
  if (job) {
    const issue = join(jobDir(job.id), "issue.md");
    if (existsSync(issue)) {
      // Quoted lines of the issue are untrusted: none may appear raw anywhere,
      // nor may a tag they contain that prose is allowed to write (searched in
      // the doc body only, where the forger writes; the rest is the contract's).
      const start = text.indexOf('<article class="doc-body">');
      const body = start !== -1 ? text.slice(start, text.indexOf("</article>", start)) : text;
      for (let line of splitlines(readFileSync(issue, "utf8"))) {
        line = line.startsWith("> ") ? line.slice(2) : "";
        if (line.length >= 12 && /[<&>]/.test(line) && text.includes(line))
          return `issue text is unescaped: ${repr(line.slice(0, 40))}`;
        for (const tag of line.match(/<\/?[a-zA-Z][\w-]*/g) ?? []) {
          if (
            !PROSE_TAGS.has(tag.replace(/^[</]+/, "").toLowerCase()) &&
            new RegExp(`${escapeRe(tag)}(?![\\w-])`).test(body)
          ) {
            return `issue text is unescaped: ${tag}`;
          }
        }
      }
    }
  }
  return null;
}

/** The design contract as the scaffold keeps it, or an empty string when it is gone. */
export function contractTextAfterCdns(): string {
  const path = join(REPO, "artifacts", "_template.html");
  let text = existsSync(path) ? readFileSync(path, "utf8") : "";
  for (const tag of UNUSED_CDNS) text = text.split(tag).join("");
  return text;
}

/** Null without a report; else what the validator found, or when it was
 * forged, under which contract, and whether a markdown file is newer than it. */
export function reportStatus(
  job: Job | null = null,
  path: string | null = null,
): Record<string, any> | null {
  const d = job ? jobDir(job.id) : null;
  const target = path ?? (d ? join(d, "report.html") : "");
  if (!existsSync(target)) return null;
  const problem = validateReport(target, job);
  if (problem) return { invalid: problem };
  const newest = d
    ? Math.max(0, ...globSync("**/*.md", { cwd: d }).map((p) => statSync(join(d, p)).mtimeMs))
    : 0;
  return {
    forged: new Date(statSync(target).mtimeMs).toISOString().replace(/\.\d{3}Z$/, "Z"),
    contract: `v${CONTRACT_RE.exec(readFileSync(target, "utf8"))![1]}`,
    stale: statSync(target).mtimeMs < newest,
  };
}

export function reportColumn(status: Record<string, any> | null): string {
  if (status === null) return "-";
  return "invalid" in status ? "invalid" : status.stale ? "stale" : "ok";
}

export function reportDue(job: Job): boolean {
  const status = reportStatus(job);
  return status === null || "invalid" in status || status.stale;
}
