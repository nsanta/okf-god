/**
 * What triggered a usage record. `agent_read` covers native reads of agent
 * files, `doc_read` native reads of docs, and `bash_read` cataloged files
 * referenced by a bash command. Legacy sources must keep validating (session
 * replay of pre-existing events).
 */
export type UsageSource =
  | "okf_read"
  | "skill_read"
  | "agent_read"
  | "agent_spawn"
  | "doc_read"
  | "bash_read";

export interface UsageEvent {
  kind: "skill" | "doc" | "agent";
  name: string;
  path: string;
  source: UsageSource;
  ts: number;
  /**
   * The token ledger of a booked read (see `recordCall`): `tokensReturned`
   * estimates the text the read returned, `counterfactual` the whole file it
   * stands in for. Both or neither; an estimate (`estimateTokens`), never a
   * tokenizer's count.
   */
  tokensReturned?: number;
  counterfactual?: number;
}

/** Session sums over the booked reads. */
export interface UsageLedger {
  tokensReturned: number;
  counterfactual: number;
  /** `counterfactual - tokensReturned`, never clamped: a header heavier than its file is a negative saving. */
  saved: number;
  /** `saved / counterfactual`, or `0` when nothing was credited. */
  efficiencyRatio: number;
}

type BookedEvent = UsageEvent & { tokensReturned: number; counterfactual: number };

const KINDS: readonly UsageEvent["kind"][] = ["skill", "doc", "agent"];
const SOURCES: readonly UsageSource[] = [
  "okf_read",
  "skill_read",
  "agent_read",
  "agent_spawn",
  "doc_read",
  "bash_read",
];
/** The sources that stand in for a file's content; `agent_spawn` is not a read. */
const READ_SOURCES: readonly UsageSource[] = [
  "okf_read",
  "skill_read",
  "agent_read",
  "doc_read",
  "bash_read",
];

/** Reads a call may book at most: its first `LEDGER_MAX_FILES_PER_CALL` reads. */
export const LEDGER_MAX_FILES_PER_CALL = 8;

export interface UsageCounts {
  skill: number;
  doc: number;
  agent: number;
}

/** The ledger's one measure, shared by every call site: 4 characters per token, rounded down. */
export function estimateTokens(chars: number): number {
  return Math.floor(chars / 4);
}

/** Defensive validation shared by deserialize and session reconstruction. */
export function isUsageEvent(value: unknown): value is UsageEvent {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate["kind"] === "string" &&
    (KINDS as readonly string[]).includes(candidate["kind"]) &&
    typeof candidate["name"] === "string" &&
    candidate["name"].length > 0 &&
    typeof candidate["path"] === "string" &&
    typeof candidate["source"] === "string" &&
    (SOURCES as readonly string[]).includes(candidate["source"]) &&
    typeof candidate["ts"] === "number" &&
    Number.isFinite(candidate["ts"]) &&
    validLedger(candidate)
  );
}

/** Both numbers or neither, each a finite, non-negative whole number. */
function validLedger(candidate: Record<string, unknown>): boolean {
  const returned = candidate["tokensReturned"];
  const counterfactual = candidate["counterfactual"];
  if (returned === undefined && counterfactual === undefined) return true;
  return isTokenCount(returned) && isTokenCount(counterfactual);
}

function isTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isRead(event: UsageEvent): boolean {
  return (READ_SOURCES as readonly string[]).includes(event.source);
}

/** A read that carries both of its numbers. */
function hasLedger(event: UsageEvent): boolean {
  return event.tokensReturned !== undefined && event.counterfactual !== undefined;
}

/** A booked event: a read that kept both of its numbers. */
function isBooked(event: UsageEvent): event is BookedEvent {
  return isRead(event) && hasLedger(event);
}

function withoutLedger(event: UsageEvent): UsageEvent {
  return {
    kind: event.kind,
    name: event.name,
    path: event.path,
    source: event.source,
    ts: event.ts,
  };
}

/** `saved X / Y tokens (Z%)` from the sums, or `""` when nothing is booked. */
export function ledgerLine(ledger: UsageLedger): string {
  if (ledger.tokensReturned === 0 && ledger.counterfactual === 0) return "";
  const percent = Math.round(ledger.efficiencyRatio * 100);
  return `saved ${ledger.saved} / ${ledger.counterfactual} tokens (${percent}%)`;
}

/**
 * Tracks which OKF resources the agent used this session. Events are kept
 * newest first; counts are distinct resources per kind. The token ledger is
 * derived from the events like the counts: a file's counterfactual is
 * credited once per session, by the first call that surfaces it.
 */
export class UsageRegistry {
  private eventsList: UsageEvent[] = [];

  /** Records one event as given — the branch replay's route; live calls go through `recordCall`. False when it is not a usage event. */
  record(event: UsageEvent): boolean {
    if (!isUsageEvent(event)) return false;
    this.eventsList.push(event);
    this.sortNewestFirst();
    return true;
  }

  /**
   * Records the events of one call, in order, and returns them as recorded.
   *
   * A read is booked (keeps its two numbers) only when it is among the first
   * `LEDGER_MAX_FILES_PER_CALL` reads of the call, its path was not surfaced
   * yet (by an earlier event of the session or an earlier read of this call)
   * and both numbers are present. Every other read is recorded without its
   * numbers: it still counts as usage and it surfaces its path, so a read of
   * unknown length books nothing and is never credited later. `agent_spawn` is
   * recorded as given: it neither books nor surfaces.
   */
  recordCall(events: readonly UsageEvent[]): UsageEvent[] {
    const surfaced = this.surfacedPaths();
    let reads = 0;
    const recorded: UsageEvent[] = [];
    for (const event of events) {
      if (!isUsageEvent(event)) continue;
      let next = event;
      if (isRead(event)) {
        reads += 1;
        const book =
          reads <= LEDGER_MAX_FILES_PER_CALL && !surfaced.has(event.path) && hasLedger(event);
        if (!book) next = withoutLedger(event);
        surfaced.add(event.path);
      }
      this.eventsList.push(next);
      recorded.push(next);
    }
    this.sortNewestFirst();
    return recorded;
  }

  /** All events, newest first. */
  events(): UsageEvent[] {
    return [...this.eventsList];
  }

  /** Distinct resources used per kind. */
  counts(): UsageCounts {
    const seen = new Set<string>();
    const counts: UsageCounts = { skill: 0, doc: 0, agent: 0 };
    for (const event of this.eventsList) {
      const key = `${event.kind}:${event.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      counts[event.kind] += 1;
    }
    return counts;
  }

  /**
   * Sums over the booked reads, one booked event per path: a replayed copy of
   * a booked event counts once. Derived from the events, never stored.
   */
  ledger(): UsageLedger {
    const byPath = new Map<string, BookedEvent>();
    // Oldest first, so the event that recorded the credit wins over a replayed copy.
    for (let i = this.eventsList.length - 1; i >= 0; i--) {
      const event = this.eventsList[i]!;
      if (isBooked(event) && !byPath.has(event.path)) byPath.set(event.path, event);
    }
    let tokensReturned = 0;
    let counterfactual = 0;
    for (const event of byPath.values()) {
      tokensReturned += event.tokensReturned;
      counterfactual += event.counterfactual;
    }
    const saved = counterfactual - tokensReturned;
    return {
      tokensReturned,
      counterfactual,
      saved,
      efficiencyRatio: counterfactual === 0 ? 0 : saved / counterfactual,
    };
  }

  totalEvents(): number {
    return this.eventsList.length;
  }

  serialize(): string {
    return JSON.stringify(this.eventsList);
  }

  static deserialize(json: string): UsageRegistry {
    const registry = new UsageRegistry();
    try {
      const parsed: unknown = JSON.parse(json);
      if (!Array.isArray(parsed)) return registry;
      for (const item of parsed) {
        if (isUsageEvent(item)) registry.eventsList.push(item);
      }
    } catch {
      // defensive: invalid payloads deserialize to an empty registry
    }
    registry.sortNewestFirst();
    return registry;
  }

  /** Every path a read event of the session names, with or without numbers. */
  private surfacedPaths(): Set<string> {
    const paths = new Set<string>();
    for (const event of this.eventsList) {
      if (isRead(event)) paths.add(event.path);
    }
    return paths;
  }

  private sortNewestFirst(): void {
    this.eventsList.sort((a, b) => b.ts - a.ts);
  }
}
