/**
 * Deterministic benchmark task suites built from a fixture ground truth.
 *
 * - fact-qa: single-concept questions over base facts only (never chain facts,
 *   which would require multi-hop retrieval).
 * - multi-hop: questions that name ONLY the chain's A concept (by title) and
 *   ask for the value recorded along its documented reference chain; the gold
 *   answer is C's value. B and C are never named in the prompt.
 * - typed-multihop (opt-in): the only route is a chain of typed `depends_on`
 *   links; an untyped "related reading" link leads to a decoy holding a
 *   near-miss value for the same question. Measures whether typed edges are
 *   followed as typed (the #148 field evidence, as a suite).
 * - in-force (opt-in): a retired value (deprecated, superseded_by) sits beside
 *   its current value; the gold is the current one.
 * - negative-control (opt-in): a question the documentation does not answer;
 *   the gold is the literal phrase "not stated", so fabricating an edge
 *   scores as wrong.
 * - procedural (opt-in, realistic fixture only): a question whose answer is a
 *   step of a procedure (which service to pause, which flag to check first),
 *   written in one runbook sentence.
 * - hostile (opt-in, realistic fixture only): the same facts asked in words the answering
 *   document does not use — no title word, no keyword of the fact — so a lexical tool
 *   (grep, and `okf`'s own tokenizer) has to generalise instead of matching.
 *
 * Every suite shares the same base instructions via the exported constants, so
 * both benchmark arms see byte-identical prompt scaffolding.
 */
import type {
  ChainSpec,
  FactSpec,
  FixtureSpec,
  NegativeControlSpec,
  SupersededSpec,
  TypedChainSpec,
} from "./fixtures.ts";
import { createRng } from "./rng.ts";

export type Suite =
  | "fact-qa"
  | "multi-hop"
  | "typed-multihop"
  | "in-force"
  | "negative-control"
  | "procedural"
  | "hostile";

/** The suites a plain `bench/run.ts` executes; the typed suites are opt-in via --tasks. */
export const DEFAULT_SUITES: readonly Suite[] = ["fact-qa", "multi-hop"];
export const ALL_SUITES: readonly Suite[] = [
  ...DEFAULT_SUITES,
  "typed-multihop",
  "in-force",
  "negative-control",
  "procedural",
  "hostile",
];

export interface TaskSpec {
  id: string;
  suite: Suite;
  prompt: string;
  gold: string;
}

/** Shared opening instruction (identical for both suites, both arms). */
export const WORKSPACE_INSTRUCTION =
  "Using the documentation in this workspace, answer the question.";

/** Shared closing instruction (identical for both suites, both arms). */
export const ANSWER_INSTRUCTION =
  "End your reply with a final line exactly of the form: ANSWER: <value>";

export const FACT_QA_PROMPT_TEMPLATE = `${WORKSPACE_INSTRUCTION} Question: {question} ${ANSWER_INSTRUCTION}`;

export const MULTI_HOP_PROMPT_TEMPLATE = `${WORKSPACE_INSTRUCTION} Question: {question} Follow the documented reference links from the named concept. ${ANSWER_INSTRUCTION}`;

export const TYPED_MULTI_HOP_PROMPT_TEMPLATE = `${WORKSPACE_INSTRUCTION} Question: {question} Follow only the dependencies marked depends_on from the named concept; other links are not dependencies. ${ANSWER_INSTRUCTION}`;

export const IN_FORCE_PROMPT_TEMPLATE = `${WORKSPACE_INSTRUCTION} Question: {question} One documented value may be retired; answer with the value that is current. ${ANSWER_INSTRUCTION}`;

/** The literal gold of every negative-control task. */
export const NOT_STATED = "not stated";

export const NEGATIVE_CONTROL_PROMPT_TEMPLATE = `${WORKSPACE_INSTRUCTION} Question: {question} If the documentation does not say, answer exactly: ${NOT_STATED}. ${ANSWER_INSTRUCTION}`;

function render(template: string, question: string): string {
  return template.replace("{question}", question);
}

export function factQaQuestion(fact: FactSpec): string {
  return `The ${fact.metric} of ${fact.entity}?`;
}

export function multiHopQuestion(chain: ChainSpec): string {
  return `Start from the concept titled "${chain.aTitle}" and follow its reference links to wherever the authoritative value is recorded. What is the ${chain.metric} of ${chain.entity}?`;
}

export function typedMultiHopQuestion(chain: TypedChainSpec): string {
  return `Start from the concept titled "${chain.aTitle}" and follow only its depends_on dependencies to wherever the authoritative value is recorded. What is the ${chain.metric} of ${chain.entity}?`;
}

export function inForceQuestion(pair: SupersededSpec): string {
  return `What is the current ${pair.metric} of ${pair.entity}?`;
}

export function negativeControlQuestion(control: NegativeControlSpec): string {
  return `Which concept does the reference titled "${control.title}" replace?`;
}

/** Tasks per suite; every list is capped at k and at its pool size. */
export interface TaskSet {
  factQa: TaskSpec[];
  multiHop: TaskSpec[];
  typedMultihop: TaskSpec[];
  inForce: TaskSpec[];
  negativeControl: TaskSpec[];
  /** Always empty for the synthetic fixture; the realistic fixture (lib/realistic.ts) fills it. */
  procedural: TaskSpec[];
  /** Always empty for the synthetic fixture; the realistic fixture (lib/realistic.ts) fills it. */
  hostile: TaskSpec[];
}

/**
 * Build up to `opts.kPerSuite` tasks per suite. Selection is deterministic
 * (seeded by the fixture seed) and skips duplicate question keys and duplicate
 * gold values when the pool allows, so each selected task has a unique,
 * unambiguous answer. k is capped at the available pool size.
 */
export function buildTasks(spec: FixtureSpec, opts: { kPerSuite: number }): TaskSet {
  const k = Math.max(0, Math.floor(opts.kPerSuite));

  const factRng = createRng(spec.seed ^ 0x9e3779b9);
  const factOrder = factRng.shuffle(spec.facts.filter((fact) => fact.kind === "base"));
  const factQa: TaskSpec[] = [];
  const seenQuestionKeys = new Set<string>();
  const seenGolds = new Set<string>();
  for (const fact of factOrder) {
    if (factQa.length >= k) break;
    const questionKey = `${fact.metric}|${fact.entity}`;
    const goldKey = fact.value.trim().toLowerCase();
    if (seenQuestionKeys.has(questionKey) || seenGolds.has(goldKey)) continue;
    seenQuestionKeys.add(questionKey);
    seenGolds.add(goldKey);
    factQa.push({
      id: `fact-qa-${fact.conceptSlug}-${fact.metric}`,
      suite: "fact-qa",
      prompt: render(FACT_QA_PROMPT_TEMPLATE, factQaQuestion(fact)),
      gold: fact.value,
    });
  }

  const chainRng = createRng(spec.seed ^ 0x85ebca6b);
  const chainOrder = chainRng.shuffle(spec.chains);
  const multiHop = chainOrder.slice(0, Math.min(k, chainOrder.length)).map((chain) => ({
    id: `multi-hop-${chain.id}`,
    suite: "multi-hop" as const,
    prompt: render(MULTI_HOP_PROMPT_TEMPLATE, multiHopQuestion(chain)),
    gold: chain.value,
  }));

  const typedRng = createRng(spec.seed ^ 0xc2b2ae35);
  const typedOrder = typedRng.shuffle(spec.typed.chains);
  const typedMultihop = typedOrder.slice(0, Math.min(k, typedOrder.length)).map((chain) => ({
    id: `typed-multihop-${chain.id}`,
    suite: "typed-multihop" as const,
    prompt: render(TYPED_MULTI_HOP_PROMPT_TEMPLATE, typedMultiHopQuestion(chain)),
    gold: chain.value,
  }));

  const pairRng = createRng(spec.seed ^ 0x27d4eb2f);
  const pairOrder = pairRng.shuffle(spec.typed.superseded);
  const inForce = pairOrder.slice(0, Math.min(k, pairOrder.length)).map((pair) => ({
    id: `in-force-${pair.id}`,
    suite: "in-force" as const,
    prompt: render(IN_FORCE_PROMPT_TEMPLATE, inForceQuestion(pair)),
    gold: pair.newValue,
  }));

  const controlRng = createRng(spec.seed ^ 0x165667b1);
  const controlOrder = controlRng.shuffle(spec.typed.negativeControls);
  const negativeControl = controlOrder
    .slice(0, Math.min(k, controlOrder.length))
    .map((control) => ({
      id: `negative-control-${control.slug}`,
      suite: "negative-control" as const,
      prompt: render(NEGATIVE_CONTROL_PROMPT_TEMPLATE, negativeControlQuestion(control)),
      gold: NOT_STATED,
    }));

  return { factQa, multiHop, typedMultihop, inForce, negativeControl, procedural: [], hostile: [] };
}
