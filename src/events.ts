/**
 * The okf event handlers: session restore, native-activity detection and
 * usage booking, write-time checks, and the one-shot adoption hints.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type {
  SessionStartEvent,
  ToolCallEvent,
  ToolResultEvent,
  ToolResultEventResult,
} from "@earendil-works/pi-coding-agent";
import { extractCatalogPaths } from "./bash-paths.ts";
import { readPathFrom } from "./view.ts";
import type { OkfSession } from "./session.ts";

export function registerEvents(pi: ExtensionAPI, session: OkfSession): void {
  pi.on("session_start", (_event: SessionStartEvent, ctx) => {
    try {
      session.cwd = ctx.cwd || process.cwd();
      // Reconstruct branch-sensitive usage from the active branch (never from
      // every file entry — abandoned branches are alternative histories).
      session.usageRestoreFromBranch(ctx);
      session.updateUsageWidget(ctx);
    } catch (error) {
      session.warn(ctx, error);
    }
  });

  pi.on("tool_call", async (event: ToolCallEvent, ctx) => {
    try {
      const input = (event.input ?? {}) as Record<string, unknown>;

      // Agent spawns: subagent-ish tools carrying an agent name parameter.
      if (/subagent|agent/i.test(event.toolName)) {
        const agentName = typeof input["agent"] === "string" ? input["agent"].trim() : "";
        if (agentName) {
          try {
            const state = await session.ensureCatalog();
            const match = state.entries.find(
              (entry) =>
                entry.kind === "agent" && (entry.name === agentName || entry.path === agentName),
            );
            session.recordUsage(
              [
                {
                  kind: "agent",
                  name: match?.name ?? agentName,
                  path: match?.path ?? "",
                  source: "agent_spawn",
                  ts: Date.now(),
                },
              ],
              ctx,
            );
          } catch {
            // catalog unavailable: record without resolution
            session.recordUsage(
              [
                {
                  kind: "agent",
                  name: agentName,
                  path: "",
                  source: "agent_spawn",
                  ts: Date.now(),
                },
              ],
              ctx,
            );
          }
        }
      }

      // Read-shaped tools reading a cataloged skill, doc, or agent file. Awaited so
      // pendingReads is settled before the matching tool_result can fire. `okf` matches
      // none of the detection shapes above or below: its reads are booked by its handler.
      if (/read/i.test(event.toolName)) {
        const pathValue = readPathFrom(input);
        if (pathValue) {
          try {
            const state = await session.ensureCatalog();
            const match = state.entries.find(
              (entry) =>
                entry.path === pathValue || entry.path === session.resolveMaybeRelative(pathValue),
            );
            if (match)
              session.pendingReads.set(event.toolCallId, { via: "read", entries: [match] });
          } catch {
            // catalog unavailable: skip detection silently
          }
        }
      }

      // Bash-shaped tools: heuristic path extraction from the command string,
      // exact catalog matches only (read-access heuristic; see bash-paths.ts).
      if (/bash|shell|exec/i.test(event.toolName) && !event.toolName.startsWith("okf_")) {
        try {
          const state = await session.ensureCatalog();
          const matches = extractCatalogPaths(
            String(input["command"] ?? input["script"] ?? ""),
            state.entries,
            session.resolveMaybeRelative,
          );
          if (matches.length > 0)
            session.pendingReads.set(event.toolCallId, { via: "bash", entries: matches });
        } catch {
          // catalog unavailable: skip detection silently
        }
      }
    } catch (error) {
      session.warn(ctx, error);
    }
  });

  pi.on("before_agent_start", async () => {
    const hint = await session.okfHint();
    if (hint === undefined) return;
    return { message: { customType: "okf-god:hint", content: hint, display: false } };
  });

  pi.on("tool_result", (event: ToolResultEvent, ctx) => {
    session.bookPendingRead(event, ctx);
    if (event.toolName === "okf") session.okfUsedThisSession = true;
    return session.checkAfterWrite(event, ctx).then(async (written) => {
      const note = (await session.hintAfterRead(event)) ?? (await session.hintAfterGrep(event));
      if (note === undefined) return written;
      const result: ToolResultEventResult = written ?? {};
      const content =
        result.content ?? (event.content as NonNullable<ToolResultEventResult["content"]>);
      return { ...result, content: [...content, { type: "text" as const, text: note }] };
    });
  });
}
