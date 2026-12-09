/**
 * Deterministic scoring: ANSWER-line extraction, normalization, exact match.
 * No LLM judge — grading is pure string comparison against the task gold.
 */
import type { TaskSpec } from "./tasks.ts";

export interface AnswerExtraction {
  /** Extracted answer text, or null when nothing could be extracted. */
  answer: string | null;
  /** True when no ANSWER line was found and the last non-empty line was used. */
  usedFallback: boolean;
}

export interface ScoreResult {
  correct: boolean;
  extracted: string | null;
  usedFallback: boolean;
}

/** Anything with a final assistant text; accepts a bare string too. */
export type ScoreableRun = string | { finalText: string };

/**
 * Extract the benchmark answer from a model reply.
 * 1. The LAST line matching /^\s*ANSWER:\s*(.+)$/ (case-insensitive, multiline)
 *    wins; `usedFallback` is false.
 * 2. Otherwise the last non-empty line is used as a fallback (`usedFallback`).
 * 3. Empty/whitespace-only input yields { answer: null, usedFallback: false }.
 */
export function extractAnswer(text: string): AnswerExtraction {
  let last: string | null = null;
  const pattern = /^[ \t]*ANSWER:[ \t]*(.+?)[ \t]*$/gim;
  for (const match of text.matchAll(pattern)) {
    last = match[1]!;
  }
  if (last !== null) return { answer: last, usedFallback: false };

  const nonEmptyLines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (nonEmptyLines.length === 0) return { answer: null, usedFallback: false };
  return { answer: nonEmptyLines[nonEmptyLines.length - 1]!, usedFallback: true };
}

/**
 * Normalize a value for exact-match comparison: trim, lowercase, collapse
 * internal whitespace, then repeatedly strip trailing `.`/`!`/`?` and
 * surrounding quotes until the value is stable.
 */
export function normalize(value: string): string {
  let out = value.trim().toLowerCase();
  for (let i = 0; i < 4; i++) {
    const before = out;
    out = out.replace(/\s+/g, " ").trim();
    out = out.replace(/[.!?]+$/u, "");
    out = out.replace(/^["'`]+/u, "").replace(/["'`]+$/u, "");
    if (out === before) break;
  }
  return out.trim();
}

/** A gold that is a plain number: `24`, `5000`, `0.5`. */
const NUMERIC_GOLD = /^-?\d+(?:\.\d+)?$/;

/**
 * Score one run against its task gold via normalized exact match.
 *
 * A numeric gold accepts the number with a unit around it — `24 hours`,
 * `24h`, `about 24` — because "answer with the value" does not mean "answer
 * with the value and nothing else", and a model that appends the unit the
 * question asked for ("in hours") is not wrong. The first number in the
 * normalized answer must equal the gold; any other gold is still exact match,
 * so a hallucinated unit cannot pass a text answer.
 */
export function scoreRun(run: ScoreableRun, task: TaskSpec): ScoreResult {
  const text = typeof run === "string" ? run : run.finalText;
  const { answer, usedFallback } = extractAnswer(text);
  if (answer === null) return { correct: false, extracted: null, usedFallback };
  const gold = normalize(task.gold);
  const given = normalize(answer);
  const correct = NUMERIC_GOLD.test(gold) ? firstNumber(given) === gold : given === gold;
  return { correct, extracted: answer, usedFallback };
}

/** The first number in `text`, normalized (`024` → `24`); null when it holds none. */
function firstNumber(text: string): string | null {
  const match = /-?\d+(?:\.\d+)?/.exec(text);
  if (match === null) return null;
  const value = Number(match[0]);
  return Number.isFinite(value) ? String(value) : match[0];
}
