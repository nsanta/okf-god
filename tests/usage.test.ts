import { describe, expect, it } from "vitest";
import {
  estimateTokens,
  isUsageEvent,
  LEDGER_MAX_FILES_PER_CALL,
  ledgerLine,
  UsageRegistry,
  type UsageEvent,
  type UsageLedger,
} from "../src/usage.ts";

function event(partial: Partial<UsageEvent>): UsageEvent {
  return {
    kind: "skill",
    name: "some-skill",
    path: "/tmp/skills/some-skill/SKILL.md",
    source: "okf_read",
    ts: 1700000000000,
    ...partial,
  };
}

/** A booked read of `f<n>`: `returned` tokens for a file of `whole`. */
function read(
  n: number,
  returned: number,
  whole: number,
  partial: Partial<UsageEvent> = {},
): UsageEvent {
  return event({
    kind: "doc",
    name: `f${n}`,
    path: `/docs/f${n}.md`,
    tokensReturned: returned,
    counterfactual: whole,
    ts: n,
    ...partial,
  });
}

const NOTHING: UsageLedger = { tokensReturned: 0, counterfactual: 0, saved: 0, efficiencyRatio: 0 };

describe("estimateTokens", () => {
  it("rounds characters down at 4 per token", () => {
    expect(estimateTokens(0)).toBe(0);
    expect(estimateTokens(3)).toBe(0);
    expect(estimateTokens(4)).toBe(1);
    expect(estimateTokens(799)).toBe(199);
    expect(estimateTokens(800)).toBe(200);
  });
});

describe("UsageRegistry", () => {
  it("records events newest first", () => {
    const registry = new UsageRegistry();
    registry.record(event({ name: "first", ts: 1 }));
    registry.record(event({ name: "second", ts: 2 }));
    registry.record(event({ name: "third", ts: 3 }));
    expect(registry.events().map((entry) => entry.name)).toEqual(["third", "second", "first"]);
  });

  it("counts distinct resources per kind", () => {
    const registry = new UsageRegistry();
    registry.record(event({ kind: "skill", name: "a" }));
    registry.record(event({ kind: "skill", name: "a" })); // duplicate -> still one distinct
    registry.record(event({ kind: "skill", name: "b" }));
    registry.record(event({ kind: "doc", name: "guide" }));
    registry.record(event({ kind: "agent", name: "reviewer", source: "agent_spawn" }));
    expect(registry.counts()).toEqual({ skill: 2, doc: 1, agent: 1 });
  });

  it("round-trips through serialize/deserialize", () => {
    const registry = new UsageRegistry();
    registry.record(event({ kind: "skill", name: "a", ts: 1 }));
    registry.record(event({ kind: "agent", name: "reviewer", source: "agent_spawn", ts: 2 }));

    const restored = UsageRegistry.deserialize(registry.serialize());
    expect(restored.events()).toEqual(registry.events());
    expect(restored.counts()).toEqual(registry.counts());
  });

  it("deserializes invalid payloads defensively", () => {
    expect(UsageRegistry.deserialize("not json").events()).toEqual([]);
    expect(UsageRegistry.deserialize("[{}]").events()).toEqual([]);
    expect(UsageRegistry.deserialize("42").events()).toEqual([]);
  });
});

describe("UsageRegistry.recordCall: the credit gate", () => {
  it("books the first read of a path; a second call's read of it is recorded without numbers", () => {
    const registry = new UsageRegistry();
    registry.recordCall([read(1, 80, 200)]);
    const recorded = registry.recordCall([read(1, 10, 200, { ts: 2 })]);

    expect(recorded).toEqual([
      { kind: "doc", name: "f1", path: "/docs/f1.md", source: "okf_read", ts: 2 },
    ]);
    expect(registry.events()).toHaveLength(2);
    expect(registry.events()[1]).toMatchObject({ tokensReturned: 80, counterfactual: 200 });
    expect(registry.ledger()).toEqual({
      tokensReturned: 80,
      counterfactual: 200,
      saved: 120,
      efficiencyRatio: 0.6,
    });
  });

  it("returns the call's events as recorded and keeps the registry newest first", () => {
    const registry = new UsageRegistry();
    const call = [read(3, 1, 10), read(1, 2, 20), read(2, 3, 30)];
    const recorded = registry.recordCall(call);
    expect(recorded.map((entry) => entry.name)).toEqual(["f3", "f1", "f2"]);
    expect(recorded.every((entry) => entry.tokensReturned !== undefined)).toBe(true);
    expect(registry.events().map((entry) => entry.name)).toEqual(["f3", "f2", "f1"]);
  });

  it("books exactly the first 8 reads of a call that lists 10, and records and counts all 10", () => {
    expect(LEDGER_MAX_FILES_PER_CALL).toBe(8);
    const registry = new UsageRegistry();
    const recorded = registry.recordCall(
      Array.from({ length: 10 }, (_, i) => read(i + 1, 10, 100)),
    );

    expect(recorded).toHaveLength(10);
    expect(
      recorded
        .slice(0, 8)
        .every((entry) => entry.tokensReturned === 10 && entry.counterfactual === 100),
    ).toBe(true);
    expect(recorded.slice(8).every((entry) => entry.tokensReturned === undefined)).toBe(true);
    expect(registry.totalEvents()).toBe(10);
    expect(registry.counts()).toEqual({ skill: 0, doc: 10, agent: 0 });
    expect(registry.ledger()).toEqual({
      tokensReturned: 80,
      counterfactual: 800,
      saved: 720,
      efficiencyRatio: 0.9,
    });

    // Beyond the cap, the path is surfaced all the same: never credited this session.
    registry.recordCall([read(9, 5, 100, { ts: 20 })]);
    expect(registry.ledger()).toEqual({
      tokensReturned: 80,
      counterfactual: 800,
      saved: 720,
      efficiencyRatio: 0.9,
    });
  });

  it("books the same path once within a call", () => {
    const registry = new UsageRegistry();
    const recorded = registry.recordCall([read(1, 80, 200), read(1, 80, 200, { ts: 2 })]);
    expect(recorded).toHaveLength(2);
    expect(recorded[0]?.tokensReturned).toBe(80);
    expect(recorded[1]?.tokensReturned).toBeUndefined();
    expect(registry.ledger().counterfactual).toBe(200);
  });

  it("a whole-file read books saved 0 and takes the file's credit", () => {
    const registry = new UsageRegistry();
    registry.recordCall([
      event({
        kind: "doc",
        name: "f1",
        path: "/docs/f1.md",
        source: "doc_read",
        tokensReturned: 37,
        counterfactual: 37,
      }),
    ]);
    expect(registry.ledger()).toEqual({
      tokensReturned: 37,
      counterfactual: 37,
      saved: 0,
      efficiencyRatio: 0,
    });

    // A later okf_read of the same file, cheaper than the file, is not credited.
    registry.recordCall([read(1, 10, 37, { ts: 2 })]);
    expect(registry.ledger()).toEqual({
      tokensReturned: 37,
      counterfactual: 37,
      saved: 0,
      efficiencyRatio: 0,
    });
  });

  it("never clamps saved: more text returned than the file holds is a negative saving", () => {
    const registry = new UsageRegistry();
    registry.recordCall([read(1, 50, 30)]);
    const ledger = registry.ledger();
    expect(ledger.saved).toBe(-20);
    expect(ledger.efficiencyRatio).toBeCloseTo(-20 / 30, 12);
  });

  it("gives a ratio of 0 when the counterfactual is 0", () => {
    const registry = new UsageRegistry();
    registry.recordCall([read(1, 0, 0)]);
    expect(registry.ledger()).toEqual(NOTHING);
    expect(Number.isNaN(registry.ledger().efficiencyRatio)).toBe(false);
  });

  it("leaves the aggregates unchanged when the same booked events are recorded twice", () => {
    const registry = new UsageRegistry();
    const events = [read(1, 80, 200), read(2, 10, 100)];
    for (const item of events) registry.record(item);
    const before = registry.ledger();
    expect(before).toEqual({
      tokensReturned: 90,
      counterfactual: 300,
      saved: 210,
      efficiencyRatio: 0.7,
    });

    // A double replay: every entry again, copies identical.
    for (const item of events) registry.record(item);
    expect(registry.totalEvents()).toBe(4);
    expect(registry.ledger()).toEqual(before);

    // And the replayed paths are still surfaced.
    const later = registry.recordCall([read(1, 1, 200, { ts: 50 }), read(2, 1, 100, { ts: 51 })]);
    expect(later.every((entry) => entry.tokensReturned === undefined)).toBe(true);
    expect(registry.ledger()).toEqual(before);
  });

  it("an event without numbers counts as usage, surfaces its path and blocks a later credit", () => {
    const registry = new UsageRegistry();
    // An entry written before the ledger existed.
    registry.record(
      event({ kind: "doc", name: "legacy", path: "/docs/legacy.md", source: "skill_read", ts: 1 }),
    );
    expect(registry.counts()).toEqual({ skill: 0, doc: 1, agent: 0 });
    expect(registry.ledger()).toEqual(NOTHING);

    const [recorded] = registry.recordCall([
      read(2, 80, 200, { name: "legacy", path: "/docs/legacy.md", ts: 2 }),
    ]);
    expect(recorded).not.toHaveProperty("tokensReturned");
    expect(recorded).not.toHaveProperty("counterfactual");
    expect(registry.ledger()).toEqual(NOTHING);
    expect(registry.counts().doc).toBe(1);
  });

  it("a read of unknown length books nothing and is never credited later", () => {
    const registry = new UsageRegistry();
    const unknown = event({
      kind: "doc",
      name: "f1",
      path: "/docs/f1.md",
      source: "bash_read",
      ts: 1,
    });
    const [recorded] = registry.recordCall([unknown]);
    expect(recorded).toEqual(unknown);
    registry.recordCall([read(1, 80, 200, { ts: 2 })]);
    expect(registry.ledger()).toEqual(NOTHING);
    expect(registry.totalEvents()).toBe(2);
  });

  it("an agent_spawn event is recorded as given, books nothing and surfaces nothing", () => {
    const registry = new UsageRegistry();
    const spawn = event({
      kind: "agent",
      name: "reviewer",
      path: "/agents/reviewer.md",
      source: "agent_spawn",
      ts: 1,
    });
    expect(registry.recordCall([spawn])).toEqual([spawn]);
    expect(registry.ledger()).toEqual(NOTHING);
    expect(registry.counts()).toEqual({ skill: 0, doc: 0, agent: 1 });

    // Not a read: the agent file can still be credited by the read that follows.
    registry.recordCall([
      event({
        kind: "agent",
        name: "reviewer",
        path: "/agents/reviewer.md",
        source: "agent_read",
        tokensReturned: 30,
        counterfactual: 30,
        ts: 2,
      }),
    ]);
    expect(registry.ledger()).toEqual({
      tokensReturned: 30,
      counterfactual: 30,
      saved: 0,
      efficiencyRatio: 0,
    });
  });

  it("drops an invalid event and returns only what it recorded", () => {
    const registry = new UsageRegistry();
    const recorded = registry.recordCall([
      read(1, 1.5, 2),
      event({ kind: "doc", name: "f2", path: "/docs/f2.md", tokensReturned: 1 }),
      read(3, 80, 200),
    ]);
    expect(recorded.map((entry) => entry.name)).toEqual(["f3"]);
    expect(registry.totalEvents()).toBe(1);
  });

  it("keeps numbers and aggregates through the serialize/deserialize round trip, credit included", () => {
    const registry = new UsageRegistry();
    registry.recordCall([read(1, 80, 200), read(2, 10, 100)]);
    const restored = UsageRegistry.deserialize(registry.serialize());
    expect(restored.events()).toEqual(registry.events());
    expect(restored.ledger()).toEqual(registry.ledger());
    expect(restored.counts()).toEqual(registry.counts());
    // The restored session knows the credit is spent.
    const later = restored.recordCall([read(1, 1, 200, { ts: 50 })]);
    expect(later[0]).not.toHaveProperty("tokensReturned");
    expect(restored.ledger()).toEqual(registry.ledger());
  });
});

describe("ledgerLine", () => {
  it("formats the sums as saved X / Y tokens (Z%)", () => {
    expect(
      ledgerLine({ tokensReturned: 80, counterfactual: 200, saved: 120, efficiencyRatio: 0.6 }),
    ).toBe("saved 120 / 200 tokens (60%)");
  });

  it("rounds the percent, negative included, and never clamps", () => {
    expect(
      ledgerLine({ tokensReturned: 50, counterfactual: 30, saved: -20, efficiencyRatio: -20 / 30 }),
    ).toBe("saved -20 / 30 tokens (-67%)");
    expect(
      ledgerLine({ tokensReturned: 80, counterfactual: 200, saved: 120, efficiencyRatio: 0.604 }),
    ).toBe("saved 120 / 200 tokens (60%)");
  });

  it("is empty when nothing is booked", () => {
    expect(ledgerLine(NOTHING)).toBe("");
    const registry = new UsageRegistry();
    registry.record(event({ kind: "doc", name: "old", path: "/docs/old.md", source: "doc_read" }));
    expect(ledgerLine(registry.ledger())).toBe("");
    registry.recordCall([read(1, 80, 200)]);
    expect(ledgerLine(registry.ledger())).toBe("saved 120 / 200 tokens (60%)");
  });
});

describe("isUsageEvent sources", () => {
  it("accepts every legacy source plus the new doc_read and bash_read", () => {
    const sources = [
      "okf_read",
      "skill_read",
      "agent_read",
      "agent_spawn",
      "doc_read",
      "bash_read",
    ] as const;
    for (const source of sources) {
      expect(isUsageEvent(event({ source }))).toBe(true);
    }
  });

  it("rejects unknown sources", () => {
    expect(isUsageEvent(event({ source: "telepathy" as UsageEvent["source"] }))).toBe(false);
  });
});

describe("isUsageEvent ledger numbers", () => {
  it("accepts an event with or without the two numbers", () => {
    expect(isUsageEvent(event({}))).toBe(true);
    expect(isUsageEvent(read(1, 80, 200))).toBe(true);
    expect(isUsageEvent(read(1, 0, 0))).toBe(true);
  });

  it("rejects a malformed pair: one-sided, negative, fractional, NaN, infinite", () => {
    const base = read(1, 80, 200);
    const malformed: unknown[] = [
      { ...base, tokensReturned: undefined },
      { ...base, counterfactual: undefined },
      { ...base, counterfactual: -1 },
      { ...base, tokensReturned: -80 },
      { ...base, tokensReturned: 1.5 },
      { ...base, counterfactual: 200.25 },
      { ...base, tokensReturned: Number.NaN },
      { ...base, counterfactual: Number.POSITIVE_INFINITY },
      { ...base, counterfactual: null },
      { ...base, tokensReturned: "80" },
    ];
    for (const candidate of malformed) {
      expect(isUsageEvent(candidate)).toBe(false);
    }
  });

  it("drops a malformed pair on deserialization and keeps the booked ones", () => {
    const json = JSON.stringify([
      read(1, 80, 200),
      { ...read(2, 1, 2), tokensReturned: 1.5 },
      { ...read(3, 1, 2), counterfactual: -1 },
      { ...read(4, 1, 2), tokensReturned: Number.NaN }, // JSON null
      { ...read(5, 1, 2), tokensReturned: undefined }, // dropped by JSON: one-sided
      event({ kind: "doc", name: "old", path: "/docs/old.md", source: "doc_read", ts: 6 }),
    ]);
    const restored = UsageRegistry.deserialize(json);
    expect(restored.events().map((entry) => entry.name)).toEqual(["old", "f1"]);
    expect(restored.ledger()).toEqual({
      tokensReturned: 80,
      counterfactual: 200,
      saved: 120,
      efficiencyRatio: 0.6,
    });
    expect(restored.counts().doc).toBe(2);
  });
});
