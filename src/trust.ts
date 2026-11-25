/**
 * OKF §5 trust and lifecycle, read per OKF v0.3.
 *
 * - §5.2/§5.3 trust tiers: only *current* verification events count. An
 *   event is current when its `at` is at or after `generated.at`, or when
 *   `generated` is absent (or unusable). Tiers can therefore only go down
 *   when content changes, which is the safe direction.
 * - §5.2 every `verified` entry needs `by` and `at`; one without a REQUIRED
 *   key is ignored (§11.2 rule 3), never rejected.
 * - §5.4 only `stable` and `draft` are current; any other status (including
 *   unknown producer strings) is kept as written but is not current.
 * - §5.5 a `stale_after` the consumer cannot parse is never fresh.
 * - §5 timestamps are RFC 3339: a date-time with an offset, or a date only
 *   (the start of that day in UTC). A date-time without an offset is invalid.
 *
 * Every function is defensive: malformed input degrades to the safe default
 * and never throws (§11).
 */
import type { CatalogEntry } from "./catalog.ts";

/** OKF §5.3 trust tiers, lowest to highest. */
export type TrustTier = "unverified" | "machine-confirmed" | "human-reviewed";

/** Outcome of reading one `stale_after` value. */
export type StalenessState = "none" | "fresh" | "stale" | "malformed";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:?\d{2})$/;

/** A null, an empty string, and an empty list are the same as an absent key (§11.2). */
export function isAbsentValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/**
 * Parse an OKF timestamp into an instant. Accepts a date-only string (start
 * of that day, UTC), a date-time string with an explicit offset, a `Date`,
 * or an epoch number. Anything else (including a date-time without an
 * offset) is invalid and yields undefined.
 */
export function parseInstant(value: unknown): Date | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : new Date(value);
  if (typeof value === "number") {
    return Number.isFinite(value) ? new Date(value) : undefined;
  }
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!DATE_ONLY.test(text) && !DATE_TIME_WITH_OFFSET.test(text)) return undefined;
  const instant = new Date(text);
  return Number.isNaN(instant.getTime()) ? undefined : instant;
}

/**
 * Derive the OKF §5.3 trust tier from a `verified` frontmatter value.
 *
 * - absent / unusable  => "unverified"
 * - only non-`human:` current actors => "machine-confirmed"
 * - any current `human:<id>` verifier => "human-reviewed"
 *
 * A bare `{ by, at }` mapping is normalized to a one-element list (§5.2).
 * When `generatedAt` parses, events dated before it are history and do not
 * count; when it is absent or unusable, every valid event counts.
 */
export function deriveTrustTier(verified: unknown, generatedAt?: unknown): TrustTier {
  const generated = parseInstant(generatedAt);

  let sawCurrent = false;
  let sawHuman = false;
  for (const event of normalizeVerifiedList(verified)) {
    const parsed = readVerificationEvent(event);
    if (!parsed) continue;
    if (generated && parsed.at.getTime() < generated.getTime()) continue;
    sawCurrent = true;
    if (parsed.actor.startsWith("human:")) sawHuman = true;
  }

  if (!sawCurrent) return "unverified";
  return sawHuman ? "human-reviewed" : "machine-confirmed";
}

/**
 * OKF §5.5: a concept is stale when `now >= stale_after` (plain instant
 * comparison, no TTL). An absent value is never stale; a present value that
 * cannot be parsed is never fresh (v0.3 §5.5, §11.2).
 */
export function isStale(staleAfter: unknown, now: Date = new Date()): boolean {
  const state = stalenessState(staleAfter, now);
  return state === "stale" || state === "malformed";
}

/**
 * Read one `stale_after` value: "none" (absent), "fresh", "stale", or
 * "malformed" (present but unusable, which §5.5 says to show as such).
 */
export function stalenessState(staleAfter: unknown, now: Date = new Date()): StalenessState {
  if (isAbsentValue(staleAfter)) return "none";
  const instant = parseInstant(staleAfter);
  if (!instant) return "malformed";
  return now.getTime() >= instant.getTime() ? "stale" : "fresh";
}

/**
 * OKF §5.4 lifecycle status. Absent/empty values default to "stable"; any
 * producer string is kept as-is (permissive conformance, unknown values are
 * tolerated rather than rewritten).
 */
export function normalizeStatus(value: unknown): string {
  if (typeof value !== "string") return "stable";
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : "stable";
}

/**
 * OKF v0.3 §5.4: `stable` and `draft` are current. `deprecated` is not, and
 * neither is a value outside the vocabulary (an absent status is `stable`).
 */
export function isCurrentStatus(status: string | undefined): boolean {
  return status === undefined || status === "stable" || status === "draft";
}

/** `isCurrentStatus` over a catalog entry's status. */
export function isCurrent(entry: Pick<CatalogEntry, "status">): boolean {
  return isCurrentStatus(entry.status);
}

/** Normalize a `verified` value into a list of verification events. */
export function normalizeVerifiedList(verified: unknown): unknown[] {
  if (verified === null || verified === undefined) return [];
  if (Array.isArray(verified))
    return verified.filter((item) => item !== null && item !== undefined);
  if (typeof verified === "object") return [verified]; // bare { by, at } mapping (§5.2)
  return [];
}

/** One valid verification event: a `human:`/actor string and a parseable instant. */
interface VerificationEvent {
  actor: string;
  at: Date;
}

function readVerificationEvent(event: unknown): VerificationEvent | undefined {
  if (typeof event !== "object" || event === null) return undefined;
  const record = event as Record<string, unknown>;
  const actor = readActor(record["by"]);
  const at = parseInstant(record["at"]);
  if (actor === undefined || at === undefined) return undefined; // REQUIRED keys (§5.2)
  return { actor, at };
}

function readActor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
