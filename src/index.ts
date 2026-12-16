/**
 * okf-god: a pi extension indexing Open Knowledge Format v0.2 resources
 * (skills, docs, agents) with requirement-based lazy loading, §6 graph
 * navigation, and per-session usage tracking.
 *
 * Everything heavy is lazy: the factory body registers tools, commands, and
 * event handlers only; the catalog and link graph are built on first use or
 * after session_start, never in the factory body.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerCommands } from "./commands.ts";
import { registerEvents } from "./events.ts";
import { createSession } from "./session.ts";
import { registerTools } from "./tools.ts";

/** Default export: the extension factory (sync, no heavy work). */
export default function okfGodExtension(pi: ExtensionAPI): void {
  const session = createSession(pi);
  registerTools(pi, session);
  registerCommands(pi, session);
  registerEvents(pi, session);
}
