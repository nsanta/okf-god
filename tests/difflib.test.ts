import { describe, expect, it } from "vitest";
import { closest, getCloseMatches, SequenceMatcher } from "../factory/bin/difflib.ts";

describe("factory difflib", () => {
  it("scores identical and unrelated strings", () => {
    expect(new SequenceMatcher("glm5.3-flash", "glm5.3-flash").ratio()).toBe(1);
    expect(new SequenceMatcher("abc", "xyz").ratio()).toBe(0);
  });

  it("suggests the nearest ids through get_close_matches", () => {
    expect(
      getCloseMatches("glm5.3-flash", ["glm5.3-flash", "deepseek-v4-flash", "qwen3.8"], 1),
    ).toEqual(["glm5.3-flash"]);
  });

  it("closest always returns one id when possibilities exist, even below the cutoff", () => {
    expect(closest("zzzz", ["alpha", "beta"], 1)).toEqual(["alpha"]);
    expect(closest("zzzz", [])).toEqual([]);
  });
});
