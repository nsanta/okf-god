/**
 * The realistic fixture: a hand-authored documentation bundle (the Northwind
 * Payments engineering documentation, `bench/fixtures/realistic/`) and the
 * task list over it. Unlike the synthetic fixture (`fixtures.ts`), whose facts
 * are generated, every fact here is prose a person could have written, spread
 * over ~65 OKF concepts in seven folders; the gold sentence of each task sits
 * in exactly one section of one file, near-miss values sit elsewhere, and two
 * documents are superseded. `bench/fixtures/REALISTIC.md` is the contract the
 * writers, this module and the fixture test share.
 *
 * The harness reuses the synthetic runner end to end: both arms get the same
 * prompt scaffolding (`tasks.ts` templates), the manifest is built with the
 * same section locator (`manifest.ts`), and `summary.md` is unchanged.
 */
import { cp, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { locateGoldSection } from "./manifest.ts";
import type { GoldSection, Manifest } from "./manifest.ts";
import {
  ANSWER_INSTRUCTION,
  IN_FORCE_PROMPT_TEMPLATE,
  NEGATIVE_CONTROL_PROMPT_TEMPLATE,
  WORKSPACE_INSTRUCTION,
  type Suite,
  type TaskSpec,
} from "./tasks.ts";

/** Where the checked-in bundle lives: <repo>/bench/fixtures/realistic/. */
export const REALISTIC_DIR = fileURLToPath(new URL("../fixtures/realistic", import.meta.url));

/** The suites the realistic fixture runs when `--tasks` is not given. */
export const REALISTIC_SUITES: readonly Suite[] = [
  "fact-qa",
  "multi-hop",
  "procedural",
  "in-force",
  "negative-control",
  "hostile",
];

const LOOKUP_PROMPT_TEMPLATE = `${WORKSPACE_INSTRUCTION} Question: {question} ${ANSWER_INSTRUCTION}`;

export type RealisticFolder =
  | "services"
  | "runbooks"
  | "playbooks"
  | "guides"
  | "decisions"
  | "reference"
  | "research";

export interface RealisticFile {
  folder: RealisticFolder;
  slug: string;
  /** OKF `type` of the frontmatter. */
  type: string;
  /** `title` of the frontmatter, and the H1. */
  title: string;
  status: "stable" | "draft" | "deprecated";
}

/** Every concept file of the bundle, as `bench/fixtures/REALISTIC.md` lists them. */
export const REALISTIC_FILES: readonly RealisticFile[] = [
  ...[
    ["payment-gateway", "Payment Gateway"],
    ["ledger", "Ledger"],
    ["payout-orchestrator", "Payout Orchestrator"],
    ["settlement-worker", "Settlement Worker"],
    ["settlement-scheduler", "Settlement Scheduler"],
    ["webhook-dispatcher", "Webhook Dispatcher"],
    ["notification-service", "Notification Service"],
    ["fraud-scoring", "Fraud Scoring"],
    ["fx-rate-service", "FX Rate Service"],
    ["identity", "Identity Service"],
    ["config-service", "Config Service"],
    ["data-pipeline", "Data Pipeline"],
  ].map(([slug, title]) => ({
    folder: "services" as const,
    slug: slug!,
    type: "Service",
    title: title!,
    status: "stable" as const,
  })),
  ...[
    ["webhook-backlog", "Webhook delivery backlog"],
    ["ledger-reconciliation-drift", "Ledger reconciliation drift"],
    ["settlement-batch-stuck", "Settlement batch stuck in PENDING"],
    ["fraud-scoring-latency", "Fraud scoring latency burn"],
    ["ledger-failover", "Ledger failover to the secondary region"],
    ["payment-gateway-5xx-spike", "Payment Gateway 5xx spike"],
    ["webhook-dispatcher-dlq", "Dead-letter queue growth"],
    ["identity-token-outage", "Identity token issuance failures"],
    ["data-pipeline-lag", "Data pipeline lag over SLO"],
    ["payout-stuck-transfers", "Payout transfers stuck in processing"],
  ].map(([slug, title]) => ({
    folder: "runbooks" as const,
    slug: slug!,
    type: "Runbook",
    title: title!,
    status: "stable" as const,
  })),
  ...[
    ["incident-review", "Incident review"],
    ["on-call-handoff", "On-call handoff"],
    ["deploy-checklist", "Deploy checklist"],
    ["change-management", "Change management"],
    ["capacity-planning", "Capacity planning"],
    ["vendor-escalation", "Vendor escalation"],
  ].map(([slug, title]) => ({
    folder: "playbooks" as const,
    slug: slug!,
    type: "Playbook",
    title: title!,
    status: "stable" as const,
  })),
  ...[
    ["handling-webhook-failures", "Handling webhook failures", "stable"],
    ["idempotent-payments", "Idempotent payments", "stable"],
    ["webhook-subscriptions", "Creating webhook subscriptions", "stable"],
    ["webhook-subscriptions-v1", "Creating webhook subscriptions (v1)", "deprecated"],
    ["integrating-payouts", "Integrating payouts", "stable"],
    ["errors-and-retries", "Errors and retries", "stable"],
    ["using-the-sandbox", "Using the sandbox", "stable"],
    ["paginating-list-endpoints", "Paginating list endpoints", "stable"],
  ].map(([slug, title, status]) => ({
    folder: "guides" as const,
    slug: slug!,
    type: "Guide",
    title: title!,
    status: status as "stable" | "deprecated",
  })),
  ...[
    ["severity-levels", "Severity definitions", "stable"],
    ["api-rate-limits-v2", "API rate limits (v2)", "stable"],
    ["api-rate-limits-v1", "API rate limits (v1)", "deprecated"],
    ["ledger-event-sourcing", "Event-sourcing the ledger", "stable"],
    ["ledger-snapshot-storage", "Snapshot storage for the ledger", "deprecated"],
    ["adopt-kafka-for-events", "Adopting Kafka for event delivery", "stable"],
    ["webhook-signature-scheme-hmac", "HMAC webhook signatures", "stable"],
    ["multi-region-standby", "Multi-region standby", "stable"],
    ["deprecate-v1-api", "Deprecating the v1 API", "stable"],
    ["error-code-taxonomy", "Error code taxonomy", "stable"],
  ].map(([slug, title, status]) => ({
    folder: "decisions" as const,
    slug: slug!,
    type: "Decision",
    title: title!,
    status: status as "stable" | "deprecated",
  })),
  ...[
    ["payment-intent", "Payment Intent", "Class"],
    ["ledger-entry", "Ledger Entry", "Class"],
    ["settlement-batch", "Settlement Batch", "Class"],
    ["payout", "Payout", "Class"],
    ["webhook-event", "Webhook Event", "Class"],
    ["idempotency-key", "Idempotency Key", "Class"],
    ["chargeback", "Chargeback", "Class"],
    ["merchant-account", "Merchant Account", "Class"],
    ["runbook-for", "runbook_for", "Edge Type"],
    ["decided-by", "decided_by", "Edge Type"],
    ["explains", "explains", "Edge Type"],
    ["reviewed-in", "reviewed_in", "Edge Type"],
    ["error-codes", "Error codes", "Reference"],
    ["slo-definitions", "SLO definitions", "Reference"],
    ["regions-and-cells", "Regions and cells", "Reference"],
    ["api-changelog", "API changelog", "Reference"],
  ].map(([slug, title, type]) => ({
    folder: "reference" as const,
    slug: slug!,
    type: type!,
    title: title!,
    status: "stable" as const,
  })),
  ...[
    ["real-time-fraud-model-evaluation", "Real-time fraud model evaluation"],
    ["ledger-sharding-options", "Ledger sharding options"],
    ["webhook-delivery-guarantees-survey", "Webhook delivery guarantees survey"],
    ["payout-routing-optimization", "Payout routing optimization"],
  ].map(([slug, title]) => ({
    folder: "research" as const,
    slug: slug!,
    type: "Research",
    title: title!,
    status: "draft" as const,
  })),
];

/** Fixture-relative path of a concept file, e.g. `docs/services/ledger.md`. */
export function realisticPath(file: RealisticFile): string {
  return `docs/${file.folder}/${file.slug}.md`;
}

/** The reserved navigational index; not a concept. */
export const REALISTIC_INDEX = "docs/index.md";

export interface RealisticTaskDef {
  id: string;
  suite: Suite;
  /** The question without the suite's scaffolding sentence (the template adds it). */
  question: string;
  gold: string;
  /** Fixture-relative gold file under `docs/`; null for a negative control. */
  goldFile: string | null;
  /** The sentence that occurs exactly once in the whole bundle; null for a negative control. */
  goldSentence: string | null;
}

/** The task list, verbatim from `bench/fixtures/REALISTIC.md` section 4. */
export const REALISTIC_TASKS: readonly RealisticTaskDef[] = [
  {
    id: "r-lookup-retry-window",
    suite: "fact-qa",
    question: "What is the maximum retry window of the Webhook Dispatcher, in hours?",
    gold: "24",
    goldFile: "docs/services/webhook-dispatcher.md",
    goldSentence:
      "Retries continue for up to 24 hours with exponential backoff starting at 30 seconds.",
  },
  {
    id: "r-lookup-ledger-latency",
    suite: "fact-qa",
    question: "What is the p99 ledger posting latency SLO, in milliseconds?",
    gold: "250",
    goldFile: "docs/services/ledger.md",
    goldSentence: "The posting SLO is a p99 latency under 250 ms measured at the API gateway.",
  },
  {
    id: "r-lookup-fraud-model",
    suite: "fact-qa",
    question:
      "Which fraud scoring model version is currently in production? Answer with the model name.",
    gold: "fraud-score-v4.2",
    goldFile: "docs/services/fraud-scoring.md",
    goldSentence: "The model in production is fraud-score-v4.2, deployed on 2026-03-14.",
  },
  {
    id: "r-lookup-idempotency-retention",
    suite: "fact-qa",
    question: "How long are idempotency keys retained by the Payment Gateway, in hours?",
    gold: "48",
    goldFile: "docs/services/payment-gateway.md",
    goldSentence: "Idempotency keys are retained for 48 hours after the first response is stored.",
  },
  {
    id: "r-lookup-standby-region",
    suite: "fact-qa",
    question: "In which region does the standby ledger run? Answer with the region name.",
    gold: "eu-west-1",
    goldFile: "docs/services/ledger.md",
    goldSentence: "The standby ledger runs in eu-west-1 and replicates asynchronously.",
  },
  {
    id: "r-lookup-payout-owner",
    suite: "fact-qa",
    question: "Which team owns the Payout Orchestrator? Answer with the team name.",
    gold: "Payments Core",
    goldFile: "docs/services/payout-orchestrator.md",
    goldSentence: "The Payout Orchestrator is owned by Payments Core.",
  },
  {
    id: "r-multihop-dlq-retention",
    suite: "multi-hop",
    question:
      'Start from the runbook titled "Webhook delivery backlog" and follow its link to the service it covers. For how many days are dead-lettered webhook events kept before deletion?',
    gold: "14",
    goldFile: "docs/services/webhook-dispatcher.md",
    goldSentence: "Dead-lettered events are kept for 14 days before deletion.",
  },
  {
    id: "r-multihop-backlog-threshold",
    suite: "multi-hop",
    question:
      'Start from the guide titled "Handling webhook failures" and follow its link to the runbook on delivery backlogs. At how many pending events does the backlog alert page on-call?',
    gold: "7500",
    goldFile: "docs/runbooks/webhook-backlog.md",
    goldSentence: "The backlog alert pages on-call at 7500 pending events.",
  },
  {
    id: "r-multihop-fx-refresh",
    suite: "multi-hop",
    question:
      "Start from the Settlement Worker service page and follow its dependency link to the service that supplies exchange rates. How often are FX rates refreshed, in minutes?",
    gold: "15",
    goldFile: "docs/services/fx-rate-service.md",
    goldSentence: "Exchange rates refresh every 15 minutes from the primary provider.",
  },
  {
    id: "r-multihop-sev2-review",
    suite: "multi-hop",
    question:
      'Start from the playbook titled "Incident review" and follow its link to the severity definitions. Within how many business days must a SEV-2 incident review be completed?',
    gold: "5",
    goldFile: "docs/decisions/severity-levels.md",
    goldSentence: "A SEV-2 incident review must be completed within 5 business days.",
  },
  {
    id: "r-procedural-pause-scheduler",
    suite: "procedural",
    question:
      "According to the runbook for a settlement batch stuck in PENDING, which service must be paused before any replay? Answer with the service name as written.",
    gold: "settlement-scheduler",
    goldFile: "docs/runbooks/settlement-batch-stuck.md",
    goldSentence:
      "Pause the settlement-scheduler before any replay; a running scheduler re-enqueues the batch.",
  },
  {
    id: "r-procedural-balance-truth",
    suite: "procedural",
    question:
      "According to the reconciliation drift runbook, which table is the source of truth for balances? Answer with the table name.",
    gold: "ledger_balances",
    goldFile: "docs/runbooks/ledger-reconciliation-drift.md",
    goldSentence: "The ledger_balances table is the source of truth for balances.",
  },
  {
    id: "r-procedural-async-flag",
    suite: "procedural",
    question:
      "When paged for fraud scoring latency burn, which feature flag should be checked first? Answer with the flag name.",
    gold: "fraud_score_async_mode",
    goldFile: "docs/runbooks/fraud-scoring-latency.md",
    goldSentence:
      "Check the fraud_score_async_mode flag first; when it is off, scoring blocks the authorization path.",
  },
  {
    id: "r-inforce-rate-limit",
    suite: "in-force",
    question:
      "What is the current default rate limit per client for the Payments API, in requests per minute?",
    gold: "5000",
    goldFile: "docs/decisions/api-rate-limits-v2.md",
    goldSentence: "The default rate limit is 5000 requests per minute per client.",
  },
  {
    id: "r-inforce-webhook-timeout",
    suite: "in-force",
    question: "What is the current response timeout that webhook endpoints must meet, in seconds?",
    gold: "5",
    goldFile: "docs/guides/webhook-subscriptions.md",
    goldSentence: "Endpoint URLs must respond within 5 seconds or the delivery counts as failed.",
  },
  {
    id: "r-hostile-retry-window",
    suite: "hostile",
    question:
      "A merchant endpoint has been failing since this morning. For how many hours will the platform keep attempting delivery before it gives up?",
    gold: "24",
    goldFile: "docs/services/webhook-dispatcher.md",
    goldSentence:
      "Retries continue for up to 24 hours with exponential backoff starting at 30 seconds.",
  },
  {
    id: "r-hostile-dlq-retention",
    suite: "hostile",
    question:
      "Once the platform finally abandons an event, how many days does it keep the abandoned copy before removing it?",
    gold: "14",
    goldFile: "docs/services/webhook-dispatcher.md",
    goldSentence: "Dead-lettered events are kept for 14 days before deletion.",
  },
  {
    id: "r-hostile-settlement-pause",
    suite: "hostile",
    question:
      "Which component has to be stopped first so that a stuck settlement run can be replayed without being immediately redone?",
    gold: "settlement-scheduler",
    goldFile: "docs/runbooks/settlement-batch-stuck.md",
    goldSentence:
      "Pause the settlement-scheduler before any replay; a running scheduler re-enqueues the batch.",
  },
  {
    id: "r-hostile-balance-truth",
    suite: "hostile",
    question:
      "Which storage relation should an engineer trust when a merchant disputes the available balance on an account?",
    gold: "ledger_balances",
    goldFile: "docs/runbooks/ledger-reconciliation-drift.md",
    goldSentence: "The ledger_balances table is the source of truth for balances.",
  },
  {
    id: "r-hostile-fraud-flag",
    suite: "hostile",
    question:
      "When scoring is slowing the authorization path, which switch should an operator check before anything else?",
    gold: "fraud_score_async_mode",
    goldFile: "docs/runbooks/fraud-scoring-latency.md",
    goldSentence:
      "Check the fraud_score_async_mode flag first; when it is off, scoring blocks the authorization path.",
  },
  {
    id: "r-hostile-standby-region",
    suite: "hostile",
    question: "Where is the ledger's warm copy hosted? Answer with the region name.",
    gold: "eu-west-1",
    goldFile: "docs/services/ledger.md",
    goldSentence: "The standby ledger runs in eu-west-1 and replicates asynchronously.",
  },
  {
    id: "r-negative-notification-storage",
    suite: "negative-control",
    question: "Which database engine does the Notification Service use?",
    gold: "not stated",
    goldFile: null,
    goldSentence: null,
  },
  {
    id: "r-negative-risk-rotation",
    suite: "negative-control",
    question: "How long is the on-call rotation for the Risk team?",
    gold: "not stated",
    goldFile: null,
    goldSentence: null,
  },
];

function render(template: string, question: string): string {
  return template.replace("{question}", question);
}

function templateFor(suite: Suite): string {
  switch (suite) {
    case "in-force":
      return IN_FORCE_PROMPT_TEMPLATE;
    case "negative-control":
      return NEGATIVE_CONTROL_PROMPT_TEMPLATE;
    default:
      return LOOKUP_PROMPT_TEMPLATE;
  }
}

/** Task counts per suite for the selection, before `k` is applied. */
export function realisticCounts(suites: readonly Suite[]): Record<Suite, number> {
  const out: Record<Suite, number> = {
    "fact-qa": 0,
    "multi-hop": 0,
    "typed-multihop": 0,
    procedural: 0,
    "in-force": 0,
    "negative-control": 0,
    hostile: 0,
  };
  for (const task of REALISTIC_TASKS) out[task.suite] += 1;
  for (const suite of Object.keys(out) as Suite[]) if (!suites.includes(suite)) out[suite] = 0;
  return out;
}

/**
 * The realistic tasks of the selected suites, in table order, each suite capped
 * at `kPerSuite` so `--k` keeps its meaning.
 */
export function buildRealisticTasks(
  suites: readonly Suite[],
  opts: { kPerSuite: number },
): TaskSpec[] {
  const k = Math.max(0, Math.floor(opts.kPerSuite));
  const taken: Record<Suite, number> = {
    "fact-qa": 0,
    "multi-hop": 0,
    "typed-multihop": 0,
    procedural: 0,
    "in-force": 0,
    "negative-control": 0,
    hostile: 0,
  };
  const out: TaskSpec[] = [];
  for (const suite of REALISTIC_SUITES) {
    if (!suites.includes(suite)) continue;
    for (const def of REALISTIC_TASKS) {
      if (def.suite !== suite || taken[suite]! >= k) continue;
      taken[suite]! += 1;
      out.push({
        id: def.id,
        suite: def.suite,
        prompt: render(templateFor(def.suite), def.question),
        gold: def.gold,
      });
    }
  }
  return out;
}

/**
 * Copy the checked-in bundle to `dest` (the bench workspace). The bundle's
 * `.pi/okf.json` goes along, so okf-god indexes `docs/` exactly as a user's
 * checkout would.
 */
export async function copyRealisticFixture(dest: string): Promise<void> {
  await cp(REALISTIC_DIR, dest, { recursive: true });
}

/** Count the concept files under `<dir>/docs/` (the reserved `index.md` excluded). */
export async function countRealisticConcepts(dir: string): Promise<number> {
  let count = 0;
  for (const folder of [
    "services",
    "runbooks",
    "playbooks",
    "guides",
    "decisions",
    "reference",
    "research",
  ] as const) {
    const entries = await readdir(join(dir, "docs", folder));
    count += entries.filter((name) => name.endsWith(".md")).length;
  }
  return count;
}

/** The manifest of realistic tasks: each gold sentence located in the workspace copy. */
export function buildRealisticManifest(tasks: readonly TaskSpec[], dir: string): Manifest {
  return {
    tasks: tasks.map((task) => {
      const def = REALISTIC_TASKS.find((d) => d.id === task.id);
      if (def === undefined) throw new Error(`buildRealisticManifest: unknown task ${task.id}`);
      if (def.goldFile === null || def.goldSentence === null) {
        return { id: task.id, suite: task.suite, gold: null };
      }
      return {
        id: task.id,
        suite: task.suite,
        gold: locateGoldSection(task.id, dir, def.goldFile, def.goldSentence),
      };
    }),
  };
}

/** The text of one bundle file (tests read the checked-in copy). */
export async function readRealisticFile(relative: string): Promise<string> {
  return readFile(join(REALISTIC_DIR, relative), "utf8");
}

export type { GoldSection };
