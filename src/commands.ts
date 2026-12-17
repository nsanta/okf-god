/**
 * The okf slash commands: option and completion wiring over the session's
 * command handlers (list, links, graph, usage, reload, types, doctor, check,
 * export, sync).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { readArcadeConfig, syncToArcade } from "./arcadedb.ts";
import { describeDoctor, doctorBundle, DOCTOR_SECTIONS } from "./doctor.ts";
import type { DoctorSection } from "./doctor.ts";
import { toAsciiGraph } from "./graph-ascii.ts";
import { describeDiagnostics, describeOntology, diagnose } from "./ontology.ts";
import { GraphPopupComponent } from "./graph-popup.ts";
import { EXPORT_FILE_NAMES, EXPORT_FORMATS, exportGraph } from "./export.ts";
import type { ExportFormat, ExportInput } from "./export.ts";
import { buildUsageRows, UsagePopupComponent } from "./usage-popup.ts";
import { ledgerLine } from "./usage.ts";
import { boundText, countByKind } from "./view.ts";
import type { OkfSession } from "./session.ts";

export function registerCommands(pi: ExtensionAPI, session: OkfSession): void {
  pi.registerCommand("okf-list", {
    description: "List OKF catalog resources (optionally: skill | doc | agent)",
    getArgumentCompletions: session.kindCompletions,
    handler: async (args, ctx) => {
      try {
        ctx.ui.notify(await session.listText(args.trim() || undefined), "info");
      } catch (error) {
        session.warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-links", {
    description: "Show graph links around an OKF resource: /okf-links <name>",
    handler: async (args, ctx) => {
      try {
        const name = args.trim();
        if (!name) {
          ctx.ui.notify("Usage: /okf-links <resource-name>", "warning");
          return;
        }
        const state = await session.ensureCatalog();
        const matches = state.entries.filter((entry) => entry.name === name);
        if (matches.length !== 1) {
          ctx.ui.notify(
            matches.length === 0
              ? `No OKF resource named "${name}".`
              : `"${name}" is ambiguous (${matches.map((entry) => entry.kind).join(", ")}).`,
            "warning",
          );
          return;
        }
        const entry = matches[0]!;
        const graph = await session.ensureGraph();
        const out = graph.outgoing(entry.path).map(session.describeEdge);
        const back = graph.backlinks(entry.path).map((edge) => {
          const source = graph.entryAt(edge.sourcePath);
          return source
            ? `← ${source.kind}/${source.name}${edge.kind ? ` · ${edge.kind}` : ""}`
            : `← (unknown) ${edge.sourcePath}`;
        });
        const lines = [`${entry.kind}/${entry.name}:`, ...out, ...back];
        ctx.ui.notify(boundText(lines.join("\n")), "info");
      } catch (error) {
        session.warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-graph", {
    description:
      "Render the OKF link graph in a scrollable overlay (--mermaid exports Mermaid text)",
    handler: async (args, ctx) => {
      try {
        const graph = await session.ensureGraph();
        if (args.trim() === "--mermaid") {
          // Text export for Mermaid renderers (the pre-overlay behavior), typed.
          ctx.ui.notify(boundText(graph.toMermaid(40, { typed: true })), "info");
          return;
        }
        const result = toAsciiGraph(graph);
        if (!ctx.hasUI) {
          // No TUI: fall back to a bounded notification with the ASCII lines.
          ctx.ui.notify(boundText(result.lines.join("\n")), "info");
          return;
        }
        await ctx.ui.custom<void>(
          (_tui, theme, _kb, done) => new GraphPopupComponent(result, theme, done),
          {
            overlay: true,
            overlayOptions: { anchor: "center", width: 72, maxHeight: 20 },
          },
        );
      } catch (error) {
        session.warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-usage", {
    description: "Show OKF resource usage for this session",
    handler: async (_args, ctx) => {
      try {
        const counts = session.usage.counts();
        const total = counts.skill + counts.doc + counts.agent;
        if (total === 0) {
          ctx.ui.notify("No OKF resources used this session yet.", "info");
          return;
        }
        // Catalog failure must not break the popup: rows fall back to names.
        let titles = new Map<string, string>();
        try {
          const state = await session.ensureCatalog();
          titles = new Map(state.entries.map((entry) => [entry.path, entry.title || entry.name]));
        } catch {
          // catalog unavailable — names only
        }
        const events = session.usage.events();
        // Empty when nothing is booked: the popup then takes no line.
        const summaryLine = ledgerLine(session.usage.ledger()) || undefined;
        if (!ctx.hasUI) {
          const recent = events
            .slice(0, 8)
            .map((event) => `${event.kind}/${event.name} (${event.source})`);
          // The ledger line sits under the counts, ahead of the events the cap can cut.
          ctx.ui.notify(
            boundText(
              `OKF usage — ${counts.skill} skills · ${counts.doc} docs · ${counts.agent} agents\n` +
                (summaryLine ? `${summaryLine}\n` : "") +
                recent.join("\n"),
            ),
            "info",
          );
          return;
        }
        const rows = buildUsageRows(events, {
          cwd: session.cwd,
          titleFor: (event) => titles.get(event.path),
        });
        await ctx.ui.custom<void>(
          (_tui, theme, _kb, done) => new UsagePopupComponent(rows, theme, done, summaryLine),
          {
            overlay: true,
            overlayOptions: { anchor: "center", width: 72, maxHeight: 20 },
          },
        );
      } catch (error) {
        session.warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-reload", {
    description: "Rescan the OKF catalog and rebuild the link graph",
    handler: async (_args, ctx) => {
      try {
        session.invalidateCaches();
        const state = await session.ensureCatalog();
        await session.ensureGraph();
        const byKind = countByKind(state.entries);
        ctx.ui.notify(
          `OKF catalog reloaded: ${byKind.skill} skills · ${byKind.doc} docs · ${byKind.agent} agents`,
          "info",
        );
      } catch (error) {
        session.warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-types", {
    description:
      "Show the OKF schema (types, predicates, hubs); /okf-types <name> describes one; --check adds diagnostics",
    handler: async (args, ctx) => {
      try {
        const ontology = await session.ensureOntology();
        const trimmed = args.trim();
        if (trimmed === "--check") {
          const diagnostics = diagnose({ vocabulary: ontology.vocabulary, ontology });
          const section = describeDiagnostics(diagnostics);
          ctx.ui.notify(
            boundText(section || "OKF diagnostics: none."),
            section ? "warning" : "info",
          );
          return;
        }
        ctx.ui.notify(
          boundText(describeOntology(ontology, { type: trimmed || undefined })),
          "info",
        );
      } catch (error) {
        session.warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-doctor", {
    description: "Report what the bundle asserts but does not declare: /okf-doctor [section]",
    getArgumentCompletions: session.doctorCompletions,
    handler: async (args, ctx) => {
      const arg = args.trim() as DoctorSection | "";
      if (arg && !DOCTOR_SECTIONS.includes(arg)) {
        ctx.ui.notify(
          `Unknown doctor section "${arg}". Known: ${DOCTOR_SECTIONS.join(", ")}.`,
          "warning",
        );
        return;
      }
      const section = arg || undefined;
      try {
        // The text is not passed through boundText: its note names the okf_*
        // tools, which hold no doctor data. The whole view is bounded here (five
        // items per section) and a section view is meant to be complete.
        const [ontology, graph] = await Promise.all([
          session.ensureOntology(),
          session.ensureGraph(),
        ]);
        const report = doctorBundle(graph, ontology);
        const sections = section ? [section] : [...DOCTOR_SECTIONS];
        const reported = sections.some((name) => report[name].length > 0);
        ctx.ui.notify(describeDoctor(report, section), reported ? "warning" : "info");
      } catch (error) {
        session.warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-check", {
    description: "Check a documentation draft before it enters the bundle: /okf-check <file>",
    handler: async (args, ctx) => {
      const target = args.trim();
      if (!target) {
        ctx.ui.notify("Usage: /okf-check <file>", "warning");
        return;
      }
      try {
        const result = await session.checkText(target);
        ctx.ui.notify(boundText(result.text), result.needsAttention ? "warning" : "info");
      } catch (error) {
        session.warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-export", {
    description:
      "Write the knowledge graph to a file: /okf-export [json|mermaid|jsonld|ntriples|arcadedb] [--force] [file]",
    handler: async (args, ctx) => {
      try {
        const tokens = args.trim().split(/\s+/).filter(Boolean);
        const force = tokens.includes("--force");
        const rest = tokens.filter((token) => token !== "--force");
        const [formatArg, ...pathParts] = rest;
        const format = (formatArg || "json") as ExportFormat;
        if (!EXPORT_FORMATS.includes(format)) {
          ctx.ui.notify(
            `Unknown export format "${format}". Known: ${EXPORT_FORMATS.join(", ")}.`,
            "warning",
          );
          return;
        }
        const state = await session.ensureCatalog();
        const ontology = await session.ensureOntology();
        const input: ExportInput = { graph: await session.ensureGraph(), ontology };
        const target =
          pathParts.length > 0 ? pathParts.join(" ") : join(session.cwd, EXPORT_FILE_NAMES[format]);
        const file = isAbsolute(target) ? target : resolve(session.cwd, target);
        if (!force && existsSync(file)) {
          ctx.ui.notify(`Refusing to overwrite ${file}: pass --force to replace it.`, "warning");
          return;
        }
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, exportGraph(input, format), "utf8");
        ctx.ui.notify(
          `Exported ${format} to ${file} (${state.entries.length} concepts, ${input.graph.graphStats().edges} edges).`,
          "info",
        );
      } catch (error) {
        session.warn(ctx, error);
      }
    },
  });

  pi.registerCommand("okf-sync", {
    description:
      "Project the knowledge graph into the configured ArcadeDB server (.pi/okf.json graph.backend)",
    handler: async (_args, ctx) => {
      try {
        const [state, ontology, graph] = await Promise.all([
          session.ensureCatalog(),
          session.ensureOntology(),
          session.ensureGraph(),
        ]);
        const arcade = readArcadeConfig(state.config);
        if (!arcade) {
          ctx.ui.notify(
            'No ArcadeDB backend configured: set graph.backend to "arcadedb" in .pi/okf.json, e.g. {"graph": {"backend": "arcadedb", "url": "http://localhost:2480", "database": "okf"}} (API token via OKF_ARCADEDB_TOKEN).',
            "warning",
          );
          return;
        }
        const result = await syncToArcade({ graph, ontology }, arcade);
        ctx.ui.notify(
          `ArcadeDB "${result.database}": ${result.vertices} concepts, ${result.edges} edges projected${result.created ? " (database created)" : ""}.`,
          "info",
        );
      } catch (error) {
        session.warn(ctx, error);
      }
    },
  });
}
