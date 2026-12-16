import { describe, expect, it } from "vitest";
import type { CatalogEntry } from "../src/catalog.ts";
import {
  deriveTrustTier,
  isCurrent,
  isCurrentStatus,
  isStale,
  normalizeStatus,
  stalenessState,
} from "../src/trust.ts";

describe("deriveTrustTier (OKF §5.3)", () => {
  it("returns unverified when verified is absent or empty", () => {
    expect(deriveTrustTier(undefined)).toBe("unverified");
    expect(deriveTrustTier(null)).toBe("unverified");
    expect(deriveTrustTier([])).toBe("unverified");
    expect(deriveTrustTier("garbage")).toBe("unverified");
    expect(deriveTrustTier(42)).toBe("unverified");
  });

  it("returns machine-confirmed when only non-human actors verified", () => {
    expect(
      deriveTrustTier([{ by: "reference_agent/gemini-2.5-pro", at: "2026-06-20T22:53:05Z" }]),
    ).toBe("machine-confirmed");
    expect(deriveTrustTier([{ by: "process:finance-nightly", at: "2026-06-26T02:00:00Z" }])).toBe(
      "machine-confirmed",
    );
    // v0.3 §7: a team: actor does not identify the person who checked.
    expect(deriveTrustTier([{ by: "team:finance-fpa", at: "2026-06-26T02:00:00Z" }])).toBe(
      "machine-confirmed",
    );
  });

  it("treats a scheme OKF does not define as non-human (v0.3 §7)", () => {
    // Only `human:` gives the human-reviewed tier; any other scheme is accepted and non-human.
    expect(deriveTrustTier([{ by: "ci:github", at: "2026-06-26T02:00:00Z" }])).toBe(
      "machine-confirmed",
    );
    expect(deriveTrustTier([{ by: "Human:ahormati", at: "2026-06-26T02:00:00Z" }])).toBe(
      "machine-confirmed",
    );
  });

  it("returns human-reviewed when any human:<id> verifier is present", () => {
    expect(deriveTrustTier({ by: "human:ahormati", at: "2026-06-25T09:00:00Z" })).toBe(
      "human-reviewed",
    );
    expect(
      deriveTrustTier([
        { by: "process:finance-nightly", at: "2026-06-26T02:00:00Z" },
        { by: "human:ahormati", at: "2026-06-25T09:00:00Z" },
      ]),
    ).toBe("human-reviewed");
  });

  it("normalizes a bare { by, at } mapping to a one-element list (§5.2)", () => {
    expect(deriveTrustTier({ by: "human:ahormati", at: "2026-06-25T09:00:00Z" })).toBe(
      "human-reviewed",
    );
    expect(deriveTrustTier({ by: "process:nightly", at: "2026-06-25T09:00:00Z" })).toBe(
      "machine-confirmed",
    );
  });

  it("ignores entries that lack a REQUIRED key (v0.3 §5.2, §11.2 rule 3)", () => {
    // `by` and `at` are both required inside a verified event.
    expect(deriveTrustTier([{ nope: true }, "string entry", 5, { by: 123 }])).toBe("unverified");
    expect(deriveTrustTier([null, undefined, { by: "human:x" }])).toBe("unverified");
    expect(deriveTrustTier([{ by: "   " }])).toBe("unverified");
    expect(deriveTrustTier([{ at: "2026-06-25T09:00:00Z" }])).toBe("unverified");
    expect(deriveTrustTier([{ by: "human:x", at: "not-a-date" }])).toBe("unverified");
  });
});

describe("deriveTrustTier currency (OKF v0.3 §5.3)", () => {
  const generatedAt = "2026-06-22T00:00:00Z";

  it("counts only verification events at or after generated.at", () => {
    const before = { by: "human:ahormati", at: "2026-06-21T09:00:00Z" };
    const after = { by: "process:nightly", at: "2026-06-22T00:00:00Z" };
    // Without generated.at every valid event counts.
    expect(deriveTrustTier([before, after])).toBe("human-reviewed");
    // With it, the earlier human sign-off is history: the tier can only go down.
    expect(deriveTrustTier([before, after], generatedAt)).toBe("machine-confirmed");
    expect(deriveTrustTier([before], generatedAt)).toBe("unverified");
  });

  it("treats the boundary as current (at equal to generated.at)", () => {
    expect(deriveTrustTier([{ by: "human:amy", at: "2026-06-22T00:00:00Z" }], generatedAt)).toBe(
      "human-reviewed",
    );
  });

  it("reads date-only values as the start of that day in UTC", () => {
    expect(deriveTrustTier([{ by: "human:amy", at: "2026-06-22" }], generatedAt)).toBe(
      "human-reviewed",
    );
    expect(deriveTrustTier([{ by: "human:amy", at: "2026-06-21" }], generatedAt)).toBe(
      "unverified",
    );
    expect(deriveTrustTier([{ by: "human:amy", at: "2026-06-21T23:00:00Z" }], "2026-06-22")).toBe(
      "unverified",
    );
  });

  it("treats an unparseable generated.at as absent", () => {
    expect(deriveTrustTier([{ by: "human:amy", at: "2020-01-01T00:00:00Z" }], "yesterday")).toBe(
      "human-reviewed",
    );
    expect(deriveTrustTier([{ by: "human:amy", at: "2020-01-01T00:00:00Z" }], "")).toBe(
      "human-reviewed",
    );
  });
});

describe("isStale (OKF v0.3 §5.5)", () => {
  const staleAfter = "2026-09-23T00:00:00Z";
  const now = new Date("2026-09-01T00:00:00Z");

  it("is stale when now >= stale_after (boundary inclusive)", () => {
    expect(isStale(staleAfter, new Date("2026-09-23T00:00:00Z"))).toBe(true);
    expect(isStale(staleAfter, new Date("2026-09-24T00:00:00Z"))).toBe(true);
  });

  it("is fresh before the instant", () => {
    expect(isStale(staleAfter, new Date("2026-09-22T23:59:59Z"))).toBe(false);
    expect(isStale(staleAfter, now)).toBe(false);
  });

  it("reads a date-only value as the start of that day in UTC", () => {
    expect(isStale("2026-09-23", new Date("2026-09-23T00:00:00Z"))).toBe(true);
    expect(isStale("2026-09-23", new Date("2026-09-22T23:59:59Z"))).toBe(false);
  });

  it("never treats an absent value as stale (null and empty equal absent, §11.2)", () => {
    expect(isStale(undefined, new Date("2030-01-01T00:00:00Z"))).toBe(false);
    expect(isStale(null, new Date("2030-01-01T00:00:00Z"))).toBe(false);
    expect(isStale("", new Date("2030-01-01T00:00:00Z"))).toBe(false);
  });

  it("never treats a present value it cannot parse as fresh (§5.5, §11.2)", () => {
    expect(isStale("not-a-date", new Date("2030-01-01T00:00:00Z"))).toBe(true);
    expect(isStale({ object: true }, new Date("2030-01-01T00:00:00Z"))).toBe(true);
    expect(isStale("2026-13-45T99:00:00Z", now)).toBe(true);
  });

  it("defaults now to the current time", () => {
    expect(isStale("1999-01-01T00:00:00Z")).toBe(true);
    expect(isStale("2999-01-01T00:00:00Z")).toBe(false);
  });
});

describe("stalenessState", () => {
  const now = new Date("2026-09-01T00:00:00Z");

  it("separates absent, fresh, stale, and malformed so callers can word them apart", () => {
    expect(stalenessState(undefined, now)).toBe("none");
    expect(stalenessState(null, now)).toBe("none");
    expect(stalenessState("", now)).toBe("none");
    expect(stalenessState("2026-09-23T00:00:00Z", now)).toBe("fresh");
    expect(stalenessState("2026-08-23T00:00:00Z", now)).toBe("stale");
    expect(stalenessState("not-a-date", now)).toBe("malformed");
    expect(stalenessState({ object: true }, now)).toBe("malformed");
  });
});

describe("normalizeStatus (OKF §5.4)", () => {
  it("defaults absent, empty, and non-string values to stable", () => {
    expect(normalizeStatus(undefined)).toBe("stable");
    expect(normalizeStatus(null)).toBe("stable");
    expect(normalizeStatus("")).toBe("stable");
    expect(normalizeStatus("   ")).toBe("stable");
    expect(normalizeStatus(7)).toBe("stable");
  });

  it("keeps any producer string, including unknown ones", () => {
    expect(normalizeStatus("draft")).toBe("draft");
    expect(normalizeStatus("stable")).toBe("stable");
    expect(normalizeStatus("deprecated")).toBe("deprecated");
    expect(normalizeStatus("beta")).toBe("beta");
  });
});

describe("isCurrentStatus / isCurrent (OKF v0.3 §5.4)", () => {
  it("treats only stable and draft as current", () => {
    expect(isCurrentStatus("stable")).toBe(true);
    expect(isCurrentStatus("draft")).toBe(true);
    expect(isCurrentStatus("deprecated")).toBe(false);
    expect(isCurrentStatus("beta")).toBe(false);
    expect(isCurrentStatus(undefined)).toBe(true); // absent means stable
  });

  it("reads the status off a catalog entry", () => {
    const entry = { status: "deprecated" } as CatalogEntry;
    expect(isCurrent(entry)).toBe(false);
    expect(isCurrent({} as CatalogEntry)).toBe(true);
  });
});
