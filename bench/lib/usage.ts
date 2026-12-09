/**
 * Parser for pi `--mode json` stdout event streams (pi 1.2.0).
 *
 * Event shape verified against the installed package docs:
 * - node_modules/@earendil-works/pi-coding-agent/docs/json.md
 *   - Strict JSONL framing: one JSON object per LF-terminated record; an
 *     optional preceding CR is stripped; Unicode line/paragraph separators
 *     inside strings are NOT record boundaries.
 *   - The first record is the `session` header; `message_end` carries the
 *     authoritative final `message`.
 *   - `message_update` is delta-only and carries a top-level cumulative
 *     `usage` for the CURRENT assistant response; it must never be summed
 *     (it would double-count the completed `message_end` usage).
 *   - `agent_settled` closes one session-level run (one `session.prompt()`);
 *     `agent_end` only closes a low-level run, after which a retry or a
 *     compaction can follow. A capture is split into segments at
 *     `agent_settled`: a cold capture is one segment, and a `--warm` capture
 *     (a warm-up prompt, then the measured prompt) has two.
 * - node_modules/@earendil-works/pi-coding-agent/docs/message-types.md
 *   - AssistantMessage: role "assistant"; content blocks TextContent
 *     {type:"text", text}, ThinkingContent, ToolCall; usage
 *     {input, output, cacheRead, cacheWrite, cacheWrite1h?, reasoning?,
 *     totalTokens, cost{...}} ("reasoning" is already included in output);
 *     stopReason "pending"|"stop"|"length"|"toolUse"|"error"|"aborted"|
 *     "deferred".
 *   - One assistant message is emitted per tool round, so per-run usage is
 *     the sum across ALL assistant-role `message_end` messages; the final
 *     answer text comes from the LAST assistant message.
 *   - ToolResultMessage: role "toolResult"; toolName; content
 *     (TextContent {type:"text", text} | ImageContent)[]; details? (tool
 *     specific, NOT sent to the model); usage? (nested model work, not a
 *     model call); isError. pi-agent-core/dist/agent-loop.js
 *     (createToolResultMessage, emitToolResultMessage) emits it as a
 *     `message_end` record: the text the model received is in `content`.
 *     `tool_execution_end` carries the same result and is not read. A result
 *     carries the call's id and the tool's name but not the call's arguments:
 *     an `okf` result is a document read when the assistant message that made
 *     the call (a `{type:"toolCall", id, name, arguments}` block) gave it
 *     `operation: "read"`; `okf_read` and `read` results are reads by name.
 *
 * Defensive by contract: unknown event types, non-object lines, malformed or
 * truncated JSON lines, missing usage fields (treated as 0), and empty stdout
 * are all tolerated.
 */

export interface ToolStat {
  /** `message_end` records with role "toolResult" for this tool name. */
  calls: number;
  /** Summed text of those records' `content` text blocks. */
  chars: number;
  /** `Math.floor(chars / 4)`: the chars/4 token estimate. */
  tokens: number;
}

export interface PiRunStats {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  /** Completed assistant turns observed (`turn_end` events). */
  rounds: number;
  /** Concatenated text blocks of the LAST assistant message. */
  finalText: string;
  /** stopReason of the last completed assistant message, null if none. */
  stopReason: string | null;
  /** Completed assistant messages (`message_end` with role "assistant"). */
  modelCalls: number;
  /** Tool results the model received, per tool name (keys in sorted order). */
  tools: Record<string, ToolStat>;
  /** Every tool result, all tools: the sum of `tools[*].calls`. */
  toolCalls: number;
  /** Document reads: `okf_read` and `read` results, and `okf` results whose call had `operation: "read"` — `calls`, summed. */
  readCalls: number;
  /** Document content: the `okf_read` and `read` entries' `tokens`, plus the `okf` read results' chars/4. */
  contentTokens: number;
}

/** The tools an arm reads a document with, whole: pi's `read`, and okf-god's `okf_read` as captures recorded before `okf` replaced it. */
const READ_TOOLS = new Set(["okf_read", "read"]);
/** The one okf-god lookup; a result of its `read` operation is a document read, its other operations are not. */
const OKF_TOOL = "okf";
const OKF_READ_OPERATIONS: ReadonlySet<string> = new Set(["read", "find"]);
const OKF_READ_OPERATION = "read";

export function emptyStats(): PiRunStats {
  return {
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
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Coerce an optional usage field to a non-negative integer; missing -> 0. */
function tokenCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/**
 * Concatenated text of the text blocks in a content value: a string is one
 * text block; an array contributes its `{type:"text"}` blocks (joined with a
 * newline) and skips image blocks; anything else contributes nothing.
 */
function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (isObject(block) && block["type"] === "text" && typeof block["text"] === "string") {
      parts.push(block["text"]);
    }
  }
  return parts.join("\n");
}

/** One well-formed JSON-object record of the capture, or null for any other line. */
function parseRecord(rawLine: string): Record<string, unknown> | null {
  // Strict LF framing per docs/json.md; strip an optional preceding CR.
  const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
  if (line.trim().length === 0) return null;
  let event: unknown;
  try {
    event = JSON.parse(line);
  } catch {
    return null; // Malformed or truncated line: ignore.
  }
  return isObject(event) ? event : null;
}

/**
 * Split a capture into segments at `agent_settled` records: each closes the
 * segment it belongs to; a capture with no `agent_settled` is one segment.
 */
function splitSegments(stdout: string): Record<string, unknown>[][] {
  const segments: Record<string, unknown>[][] = [[]];
  for (const rawLine of stdout.split("\n")) {
    const event = parseRecord(rawLine);
    if (event === null) continue;
    segments[segments.length - 1]!.push(event);
    if (event["type"] === "agent_settled") segments.push([]);
  }
  return segments;
}

/** Count one tool-result message under its `toolName`, and return the length of its text. */
function countToolResult(tools: Record<string, ToolStat>, message: Record<string, unknown>): number {
  const toolName = message["toolName"];
  const name = typeof toolName === "string" ? toolName : "";
  const chars = textOfContent(message["content"]).length;
  const stat = tools[name] ?? { calls: 0, chars: 0, tokens: 0 };
  tools[name] = stat;
  stat.calls += 1;
  stat.chars += chars;
  stat.tokens = Math.floor(stat.chars / 4);
  return chars;
}

/**
 * The arguments of every tool call an assistant message made, by call id: a
 * tool result carries the call's id but not its arguments, so an `okf`
 * result's `operation` is read from the message that made the call.
 */
function rememberToolCalls(calls: Map<string, unknown>, content: unknown): void {
  if (!Array.isArray(content)) return;
  for (const block of content) {
    if (isObject(block) && block["type"] === "toolCall" && typeof block["id"] === "string") {
      calls.set(block["id"], block["arguments"]);
    }
  }
}

/**
 * Whether an `okf` tool result is a document read: its call's `operation` is
 * `read`, or `find` — which returns whole document sections, the same content a
 * section read returns, one call earlier. A call that is unknown, or made with
 * another operation, is not a document read.
 */
function isOkfRead(toolName: unknown, message: Record<string, unknown>, calls: ReadonlyMap<string, unknown>): boolean {
  if (toolName !== OKF_TOOL) return false;
  const toolCallId = message["toolCallId"];
  const args = typeof toolCallId === "string" ? calls.get(toolCallId) : undefined;
  return isObject(args) && OKF_READ_OPERATIONS.has(String(args["operation"]));
}

/** Same entries with their keys in sorted order. */
function sortedTools(tools: Record<string, ToolStat>): Record<string, ToolStat> {
  const sorted: Record<string, ToolStat> = {};
  for (const name of Object.keys(tools).sort()) sorted[name] = tools[name]!;
  return sorted;
}

/** Stats of one segment's records (the body is the same for every regime). */
function statsOfSegment(events: readonly Record<string, unknown>[]): PiRunStats {
  const stats = emptyStats();
  const tools: Record<string, ToolStat> = {};
  // The calls this segment made, by id: an `okf` result's operation lives in the message that made it.
  const calls = new Map<string, unknown>();
  // The `okf` results that were reads, apart from the per-tool breakdown, which stays keyed by tool name.
  let okfReadCalls = 0;
  let okfReadChars = 0;
  let lastFinalText: string | null = null;
  let lastStopReason: string | null = null;

  for (const event of events) {
    const type = event["type"];
    if (type === "turn_end") {
      stats.rounds += 1;
      continue;
    }
    if (type !== "message_end") continue; // Unknown/other event types tolerated.

    const message = event["message"];
    if (!isObject(message)) continue;
    if (message["role"] === "toolResult") {
      // What the model received; `details` and a nested `usage` never count.
      const chars = countToolResult(tools, message);
      if (isOkfRead(message["toolName"], message, calls)) {
        okfReadCalls += 1;
        okfReadChars += chars;
      }
      continue;
    }
    if (message["role"] !== "assistant") continue;

    stats.modelCalls += 1;
    rememberToolCalls(calls, message["content"]);

    const usage = isObject(message["usage"]) ? message["usage"] : {};
    const input = tokenCount(usage["input"]);
    const output = tokenCount(usage["output"]);
    const cacheRead = tokenCount(usage["cacheRead"]);
    const cacheWrite = tokenCount(usage["cacheWrite"]);
    const reportedTotal = usage["totalTokens"];
    const total =
      typeof reportedTotal === "number" && Number.isFinite(reportedTotal) && reportedTotal > 0
        ? Math.floor(reportedTotal)
        : input + output + cacheRead + cacheWrite;

    stats.inputTokens += input;
    stats.outputTokens += output;
    stats.cacheReadTokens += cacheRead;
    stats.cacheWriteTokens += cacheWrite;
    stats.totalTokens += total;

    lastFinalText = textOfContent(message["content"]);
    lastStopReason = typeof message["stopReason"] === "string" ? message["stopReason"] : null;
  }

  stats.finalText = lastFinalText ?? "";
  stats.stopReason = lastStopReason;
  // Defined over `tools`, so a reader of the breakdown reproduces them: the read
  // tools whole, and the `okf` results whose call was a read, floored over their summed chars.
  stats.tools = sortedTools(tools);
  for (const [name, stat] of Object.entries(stats.tools)) {
    stats.toolCalls += stat.calls;
    if (READ_TOOLS.has(name)) {
      stats.readCalls += stat.calls;
      stats.contentTokens += stat.tokens;
    }
  }
  stats.readCalls += okfReadCalls;
  stats.contentTokens += Math.floor(okfReadChars / 4);
  return stats;
}

/**
 * Parse a `--mode json` stdout capture into the stats of its LAST segment
 * that holds at least one well-formed JSON-object record: a cold capture is
 * one segment, complete or cut by a kill; a `--warm` capture has the
 * warm-up prompt's segment first and the measured prompt's is returned. Only
 * `message_end` assistant messages contribute usage (authoritative completed
 * messages); `message_update` cumulative usage is ignored.
 */
export function parseEventStream(stdout: string): PiRunStats {
  const segments = splitSegments(stdout);
  for (let i = segments.length - 1; i >= 0; i--) {
    const events = segments[i]!;
    if (events.length > 0) return statsOfSegment(events);
  }
  return emptyStats();
}
