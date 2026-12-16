import { describe, expect, it } from "vitest";
import { emptyStats, parseEventStream, type PiRunStats } from "../lib/usage.ts";

/**
 * Test streams mirror the verified `--mode json` contract:
 * - docs/json.md: session header first; message_end carries the authoritative
 *   final message; message_update is delta-only with cumulative top-level
 *   usage (never summed); strict LF JSONL framing with optional CR;
 *   agent_settled closes one session-level run (one prompt).
 * - docs/message-types.md: AssistantMessage usage/stopReason/content blocks;
 *   ToolResultMessage (role "toolResult", toolName, content text blocks,
 *   details not sent to the model).
 */
function assistantMessage(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    role: "assistant",
    content: [{ type: "text", text: "Final answer." }],
    api: "openai-completions",
    provider: "zai",
    model: "glm",
    usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: {} },
    stopReason: "stop",
    timestamp: 1,
    ...overrides,
  };
}

function line(record: unknown): string {
  return `${JSON.stringify(record)}\n`;
}

/** One tool result as pi emits it: `message_end` with role "toolResult". */
function toolResult(
  toolName: string,
  text: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: "message_end",
    message: {
      role: "toolResult",
      toolCallId: `call_${toolName}`,
      toolName,
      content: [{ type: "text", text }],
      isError: false,
      timestamp: 1,
      ...overrides,
    },
  };
}

/** An assistant message that made the given `okf` calls, then stopped for their results. */
function okfCalls(calls: Array<[string, Record<string, unknown>]>): Record<string, unknown> {
  return assistantMessage({
    content: calls.map(([id, args]) => ({ type: "toolCall", id, name: "okf", arguments: args })),
    stopReason: "toolUse",
  });
}

function multiRoundStream(): string {
  const assistant1 = assistantMessage({
    content: [
      { type: "text", text: "Let me check the docs." },
      { type: "toolCall", id: "call_1", name: "read", arguments: { path: "docs/a.md" } },
    ],
    usage: { input: 100, output: 10, cacheRead: 5, cacheWrite: 2, totalTokens: 117, cost: {} },
    stopReason: "toolUse",
  });
  const assistant2 = assistantMessage({
    content: [
      { type: "thinking", thinking: "found it" },
      { type: "text", text: "The throughput is 42 ms." },
      { type: "text", text: "ANSWER: 42 ms" },
    ],
    usage: { input: 40, output: 30, cacheRead: 0, cacheWrite: 0, totalTokens: 70, cost: {} },
    stopReason: "stop",
  });
  return [
    line({
      type: "session",
      version: 3,
      id: "s1",
      timestamp: "2026-01-01T00:00:00.000Z",
      cwd: "/f",
    }),
    line({ type: "agent_start" }),
    line({ type: "turn_start" }),
    line({ type: "message_start", message: { role: "user", content: "q", timestamp: 0 } }),
    line({ type: "message_end", message: { role: "user", content: "q", timestamp: 0 } }),
    line({ type: "message_start", message: { ...assistant1, stopReason: "pending" } }),
    // Cumulative top-level usage on message_update must NOT be summed.
    line({
      type: "message_update",
      usage: { input: 100, output: 10, cacheRead: 5, cacheWrite: 2, totalTokens: 117, cost: {} },
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Let" },
    }),
    line({ type: "message_end", message: assistant1 }),
    line({ type: "tool_execution_start", toolCallId: "call_1", toolName: "read", args: {} }),
    line({
      type: "tool_execution_end",
      toolCallId: "call_1",
      toolName: "read",
      result: {},
      isError: false,
      durationMs: 3,
    }),
    line({ type: "turn_end", message: assistant1, toolResults: [] }),
    line({ type: "turn_start" }),
    line({ type: "message_end", message: assistant2 }),
    line({ type: "turn_end", message: assistant2, toolResults: [] }),
    line({ type: "agent_end", messages: [assistant2], willRetry: false }),
    line({ type: "agent_settled", aborted: false }),
  ].join("");
}

describe("parseEventStream", () => {
  it("sums usage across all assistant messages and keeps the last text", () => {
    const stats = parseEventStream(multiRoundStream());
    expect(stats.inputTokens).toBe(140);
    expect(stats.outputTokens).toBe(40);
    expect(stats.cacheReadTokens).toBe(5);
    expect(stats.cacheWriteTokens).toBe(2);
    expect(stats.totalTokens).toBe(187);
    expect(stats.modelCalls).toBe(2);
    expect(stats.rounds).toBe(2);
    expect(stats.stopReason).toBe("stop");
  });

  it("finalText is the concatenated text blocks of the LAST assistant message only", () => {
    const stats = parseEventStream(multiRoundStream());
    expect(stats.finalText).toBe("The throughput is 42 ms.\nANSWER: 42 ms");
  });

  it("tolerates missing usage fields and missing usage objects as zeros", () => {
    const stream = [
      line({
        type: "message_end",
        message: assistantMessage({
          usage: { input: 5, totalTokens: 5 },
          stopReason: "stop",
        }),
      }),
      line({
        type: "message_end",
        message: { role: "assistant", content: [], stopReason: "stop" },
      }),
    ].join("");
    const stats = parseEventStream(stream);
    expect(stats.inputTokens).toBe(5);
    expect(stats.outputTokens).toBe(0);
    expect(stats.cacheReadTokens).toBe(0);
    expect(stats.cacheWriteTokens).toBe(0);
    expect(stats.totalTokens).toBe(5); // 5 reported + 0 recomputed for the second message
    expect(stats.modelCalls).toBe(2);
    expect(stats.finalText).toBe("");
  });

  it("recomputes totalTokens when a message omits it", () => {
    const stream = line({
      type: "message_end",
      message: assistantMessage({
        usage: { input: 3, output: 4, cacheRead: 5, cacheWrite: 6 },
      }),
    });
    expect(parseEventStream(stream).totalTokens).toBe(18);
  });

  it("ignores malformed lines, non-object records, and unknown event types", () => {
    const stream = [
      "this is not json\n",
      "[]\n",
      line({ type: "some_future_event", payload: { nested: true } }),
      line({ type: "message_end", message: assistantMessage({}) }),
      '{"type":"message_end","message":{"role":"assistant"\n', // truncated JSON
    ].join("");
    const stats = parseEventStream(stream);
    expect(stats.modelCalls).toBe(1);
    expect(stats.inputTokens).toBe(10);
    expect(stats.rounds).toBe(0);
  });

  it("ignores a truncated final line without trailing newline", () => {
    const good = line({ type: "message_end", message: assistantMessage({}) });
    const truncated = `{"type":"message_end","message":{"role":"assistant","usage":{"input":99`;
    const stats = parseEventStream(good + truncated);
    expect(stats.modelCalls).toBe(1);
    expect(stats.inputTokens).toBe(10);
  });

  it("strips optional CR before LF per the framing contract", () => {
    const stream = `${JSON.stringify({
      type: "message_end",
      message: assistantMessage({ content: [{ type: "text", text: "hi" }] }),
    })}\r\n`;
    const stats = parseEventStream(stream);
    expect(stats.modelCalls).toBe(1);
    expect(stats.finalText).toBe("hi");
  });

  it("returns all zeros for empty, whitespace-only, or garbage stdout", () => {
    const expected: PiRunStats = emptyStats();
    for (const input of ["", "\n\n", "garbage\n\n{"]) {
      expect(parseEventStream(input)).toEqual(expected);
    }
  });

  it("does not count user or toolResult message_end events as model calls", () => {
    const stream = [
      line({ type: "message_end", message: { role: "user", content: "q", timestamp: 0 } }),
      line({
        type: "message_end",
        message: {
          role: "toolResult",
          toolCallId: "call_1",
          toolName: "read",
          content: [{ type: "text", text: "file body" }],
          isError: false,
          timestamp: 1,
        },
      }),
      line({ type: "message_end", message: assistantMessage({}) }),
    ].join("");
    const stats = parseEventStream(stream);
    expect(stats.modelCalls).toBe(1);
    expect(stats.rounds).toBe(0);
    expect(stats.stopReason).toBe("stop");
  });
});

describe("parseEventStream: tool results", () => {
  it("counts every tool result by toolName; contentTokens is the chars/4 of okf_read and read only", () => {
    const stream = [
      line(toolResult("okf_read", "a".repeat(400))),
      line(toolResult("read", "b".repeat(401))),
      line(toolResult("okf_search", "c".repeat(800))),
      line({ type: "message_end", message: assistantMessage({}) }),
    ].join("");
    const stats = parseEventStream(stream);
    expect(stats.tools).toEqual({
      okf_read: { calls: 1, chars: 400, tokens: 100 },
      okf_search: { calls: 1, chars: 800, tokens: 200 },
      read: { calls: 1, chars: 401, tokens: 100 },
    });
    expect(Object.keys(stats.tools)).toEqual(["okf_read", "okf_search", "read"]); // sorted
    expect(stats.toolCalls).toBe(3);
    expect(stats.readCalls).toBe(2);
    expect(stats.contentTokens).toBe(200); // okf_read 100 + read 100; okf_search excluded
    // Usage is still summed over assistant messages only.
    expect(stats.inputTokens).toBe(10);
    expect(stats.modelCalls).toBe(1);
  });

  it("floors the summed chars per tool, not per result, and counts a string content as one text block", () => {
    const stream = [
      line(toolResult("read", "x".repeat(3))), // 3 chars: 0 token on its own
      line(toolResult("read", "y".repeat(3))), // 6 chars together: floor(6 / 4) = 1
      line(toolResult("okf_read", "", { content: "z".repeat(8) })), // string content: 2 tokens
    ].join("");
    const stats = parseEventStream(stream);
    expect(stats.tools).toEqual({
      okf_read: { calls: 1, chars: 8, tokens: 2 },
      read: { calls: 2, chars: 6, tokens: 1 },
    });
    expect(stats.toolCalls).toBe(3);
    expect(stats.readCalls).toBe(3);
    expect(stats.contentTokens).toBe(3);
  });

  it("ignores details, image blocks and tool_execution_end; a nested usage never sums; errors count", () => {
    const stream = [
      line({
        type: "message_end",
        message: {
          role: "toolResult",
          toolCallId: "call_1",
          toolName: "okf_read",
          content: [
            { type: "text", text: "d".repeat(12) },
            { type: "image", data: "i".repeat(4000), mimeType: "image/png" },
          ],
          details: { big: "x".repeat(5000) },
          usage: { input: 9999, output: 9999, totalTokens: 19998, cost: {} },
          isError: false,
          timestamp: 1,
        },
      }),
      line({
        type: "tool_execution_end",
        toolCallId: "call_1",
        toolName: "okf_read",
        result: { content: [{ type: "text", text: "r".repeat(400) }], details: {} },
        isError: false,
        durationMs: 3,
      }),
      line(toolResult("okf_search", "not found", { isError: true })),
      line(toolResult("read", "", { content: 42, isError: true })), // foreign content: 0 chars
    ].join("");
    const stats = parseEventStream(stream);
    expect(stats.tools).toEqual({
      okf_read: { calls: 1, chars: 12, tokens: 3 },
      okf_search: { calls: 1, chars: 9, tokens: 2 },
      read: { calls: 1, chars: 0, tokens: 0 },
    });
    expect(stats.toolCalls).toBe(3);
    expect(stats.readCalls).toBe(2);
    expect(stats.contentTokens).toBe(3);
    expect(stats.inputTokens).toBe(0); // the tool result's nested usage is not a model call
    expect(stats.outputTokens).toBe(0);
    expect(stats.totalTokens).toBe(0);
    expect(stats.modelCalls).toBe(0);
  });

  it("emptyStats zeroes the new fields", () => {
    expect(emptyStats()).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      rounds: 0,
      finalText: "",
      stopReason: null,
      modelCalls: 0,
      tools: {},
      toolCalls: 0,
      readCalls: 0,
      contentTokens: 0,
    });
  });

  it("an okf result is a document read when the call it answers has operation read; the search and list results beside it are not", () => {
    const stream = [
      line({
        type: "message_end",
        message: okfCalls([
          ["c1", { operation: "read", name: "mock" }],
          ["c2", { operation: "search", query: "mock" }],
          ["c3", { operation: "list" }],
        ]),
      }),
      line(toolResult("okf", "a".repeat(400), { toolCallId: "c1" })),
      line(toolResult("okf", "b".repeat(80), { toolCallId: "c2" })),
      line(toolResult("okf", "c".repeat(40), { toolCallId: "c3" })),
    ].join("");
    const stats = parseEventStream(stream);
    // The breakdown stays keyed by tool name: every okf result is one of its calls.
    expect(stats.tools).toEqual({ okf: { calls: 3, chars: 520, tokens: 130 } });
    expect(stats.toolCalls).toBe(3);
    expect(stats.readCalls).toBe(1);
    expect(stats.contentTokens).toBe(100); // the read result's 400 chars ÷ 4
  });

  it("an okf result whose call is unknown, or made with another or no operation, is not a read; okf reads floor their summed chars", () => {
    const stream = [
      // Two read results of 3 chars each: 1 token together, 0 each on their own.
      line({
        type: "message_end",
        message: okfCalls([
          ["r1", { operation: "read" }],
          ["r2", { operation: "read" }],
          ["s1", { operation: "search" }],
          ["n1", {}],
        ]),
      }),
      line(toolResult("okf", "x".repeat(3), { toolCallId: "r1" })),
      line(toolResult("okf", "y".repeat(3), { toolCallId: "r2" })),
      line(toolResult("okf", "z".repeat(400), { toolCallId: "s1" })),
      line(toolResult("okf", "v".repeat(400), { toolCallId: "n1" })),
      // A result whose call no assistant message of the segment made.
      line(toolResult("okf", "w".repeat(400), { toolCallId: "orphan" })),
    ].join("");
    const stats = parseEventStream(stream);
    expect(stats.tools).toEqual({ okf: { calls: 5, chars: 1206, tokens: 301 } });
    expect(stats.toolCalls).toBe(5);
    expect(stats.readCalls).toBe(2);
    expect(stats.contentTokens).toBe(1); // floor((3 + 3) / 4)
  });
});

describe("parseEventStream: segments", () => {
  const settled = line({ type: "agent_settled", aborted: false });
  // Segment A (the warm-up prompt under --warm): its own usage and tool results.
  const segmentA = [
    line({
      type: "session",
      version: 3,
      id: "s1",
      timestamp: "2026-01-01T00:00:00.000Z",
      cwd: "/f",
    }),
    line({ type: "agent_start" }),
    line({ type: "turn_start" }),
    line(toolResult("okf_read", "a".repeat(40))),
    line(toolResult("okf_search", "s".repeat(80))),
    line({
      type: "message_end",
      message: assistantMessage({
        usage: { input: 1000, output: 100, totalTokens: 1100, cost: {} },
      }),
    }),
    line({ type: "turn_end" }),
    line({ type: "agent_end", messages: [], willRetry: false }),
    settled,
  ].join("");
  // Segment B (the measured prompt): different usage, different tool results.
  const segmentB = [
    line({ type: "turn_start" }),
    line(toolResult("read", "b".repeat(400))),
    line({
      type: "message_end",
      message: assistantMessage({
        content: [{ type: "text", text: "ANSWER: 42 ms" }],
        usage: { input: 40, output: 30, cacheRead: 25, totalTokens: 95, cost: {} },
      }),
    }),
    line({ type: "turn_end" }),
    line({ type: "agent_end", messages: [], willRetry: false }),
    settled,
  ].join("");

  it("returns the last segment with records: a two-prompt capture yields the second prompt alone", () => {
    const stats = parseEventStream(segmentA + segmentB);
    expect(stats.inputTokens).toBe(40);
    expect(stats.cacheReadTokens).toBe(25);
    expect(stats.totalTokens).toBe(95);
    expect(stats.modelCalls).toBe(1);
    expect(stats.rounds).toBe(1);
    expect(stats.finalText).toBe("ANSWER: 42 ms");
    expect(stats.tools).toEqual({ read: { calls: 1, chars: 400, tokens: 100 } });
    expect(stats.toolCalls).toBe(1);
    expect(stats.readCalls).toBe(1);
    expect(stats.contentTokens).toBe(100);
  });

  it("a measured prompt cut by a kill (no closing agent_settled) returns its partial figures", () => {
    const cut = segmentA + segmentB.slice(0, -settled.length);
    expect(parseEventStream(cut)).toEqual(parseEventStream(segmentA + segmentB));
  });

  it("an empty last segment (killed before the measured prompt's first record) yields the warm-up's figures", () => {
    const stats = parseEventStream(segmentA);
    expect(stats.inputTokens).toBe(1000);
    expect(stats.modelCalls).toBe(1);
    expect(stats.tools).toEqual({
      okf_read: { calls: 1, chars: 40, tokens: 10 },
      okf_search: { calls: 1, chars: 80, tokens: 20 },
    });
    expect(stats.toolCalls).toBe(2);
    expect(stats.readCalls).toBe(1);
    expect(stats.contentTokens).toBe(10);
    // Garbage or a truncated line in the second segment leaves it empty.
    expect(parseEventStream(`${segmentA}not json\n{"type":"turn_start"\n`)).toEqual(stats);
  });

  it("a last segment that holds only its own agent_settled parses to emptyStats()", () => {
    // Segment B's records removed, its agent_settled kept.
    expect(parseEventStream(segmentA + settled)).toEqual(emptyStats());
  });

  it("a capture with no agent_settled is one segment: every record adds up as today", () => {
    const stats = parseEventStream(
      segmentA.replace(settled, "") + segmentB.slice(0, -settled.length),
    );
    expect(stats.inputTokens).toBe(1040); // A + B
    expect(stats.modelCalls).toBe(2);
    expect(stats.toolCalls).toBe(3);
    expect(stats.contentTokens).toBe(110); // A's okf_read 10 + B's read 100
  });

  it("a cold capture parses the same with or without its closing agent_settled", () => {
    const cold = [
      line(toolResult("read", "b".repeat(400))),
      line({ type: "message_end", message: assistantMessage({}) }),
    ].join("");
    const stats = parseEventStream(cold);
    expect(stats.modelCalls).toBe(1);
    expect(stats.inputTokens).toBe(10);
    expect(stats.toolCalls).toBe(1);
    expect(stats.contentTokens).toBe(100);
    expect(parseEventStream(cold + settled)).toEqual(stats);
  });

  it("a warm-up segment's okf read does not count for the measured segment, whose own okf results count by their operation", () => {
    const warmUp = [
      line({
        type: "message_end",
        message: okfCalls([["w1", { operation: "read", name: "mock" }]]),
      }),
      line(toolResult("okf", "a".repeat(400), { toolCallId: "w1" })),
      line({ type: "message_end", message: assistantMessage({ stopReason: "stop" }) }),
      settled,
    ].join("");
    const measured = [
      line({
        type: "message_end",
        message: okfCalls([
          ["m1", { operation: "list" }],
          ["m2", { operation: "read", name: "runbook" }],
        ]),
      }),
      line(toolResult("okf", "b".repeat(80), { toolCallId: "m1" })),
      line(toolResult("okf", "c".repeat(200), { toolCallId: "m2" })),
      // The warm-up's call id: no call of this segment made it, so its result is not a read here.
      line(toolResult("okf", "d".repeat(400), { toolCallId: "w1" })),
      line({ type: "message_end", message: assistantMessage({}) }),
      settled,
    ].join("");
    const stats = parseEventStream(warmUp + measured);
    expect(stats.tools).toEqual({ okf: { calls: 3, chars: 680, tokens: 170 } });
    expect(stats.readCalls).toBe(1);
    expect(stats.contentTokens).toBe(50); // the measured read's 200 chars ÷ 4; the warm-up's read and the orphan are out
    // The warm-up segment alone counts its own read.
    const warmOnly = parseEventStream(warmUp);
    expect(warmOnly.readCalls).toBe(1);
    expect(warmOnly.contentTokens).toBe(100);
  });
});
