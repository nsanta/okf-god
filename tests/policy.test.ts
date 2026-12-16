import { describe, expect, it } from "vitest";
import { buildEntry, type CatalogEntry } from "../src/catalog.ts";
import { replacementFor } from "../src/policy.ts";

const ROOT = "/bundle/docs";

function entry(name: string, data: Record<string, unknown>): CatalogEntry {
  return buildEntry("doc", `${ROOT}/${name}.md`, ROOT, undefined, data);
}

describe("replacementFor (OKF v0.3 §5.4)", () => {
  const current = entry("gross-margin", { type: "Metric" });
  const legacy = entry("gross-margin-legacy", {
    type: "Metric",
    status: "deprecated",
    superseded_by: "/gross-margin.md",
  });
  const entries = [legacy, current];

  it("follows superseded_by to the replacing concept, bundle-relative", () => {
    const result = replacementFor(legacy, entries);
    expect(result).toEqual({ declared: "/gross-margin.md", resolved: true, entry: current });
  });

  it("follows a relative superseded_by from the concept's own directory", () => {
    const nested = buildEntry("doc", `${ROOT}/metrics/old.md`, ROOT, "metrics", {
      type: "Metric",
      status: "deprecated",
      superseded_by: "../gross-margin.md",
    });
    expect(replacementFor(nested, [...entries, nested])?.entry).toBe(current);
  });

  it("probes .md/.html for an extension-less value and prefers .html (OKF-HTML rule 6)", () => {
    const html = buildEntry("doc", `${ROOT}/new.html`, ROOT, undefined, { type: "Metric" });
    const old = entry("old", { type: "Metric", status: "deprecated", superseded_by: "/new" });
    expect(replacementFor(old, [old, html])?.entry).toBe(html);
  });

  it("probes .md for an extension-less value when no .html exists", () => {
    const old = entry("old", {
      type: "Metric",
      status: "deprecated",
      superseded_by: "/gross-margin",
    });
    expect(replacementFor(old, [...entries, old])?.entry).toBe(current);
  });

  it("reports a declared replacement that is not in the catalog as unresolved", () => {
    const dangling = entry("dangling", {
      type: "Metric",
      status: "deprecated",
      superseded_by: "/nowhere.md",
    });
    expect(replacementFor(dangling, entries)).toEqual({
      declared: "/nowhere.md",
      resolved: false,
      entry: undefined,
    });
  });

  it("returns undefined when nothing is declared, whatever the status", () => {
    expect(replacementFor(current, entries)).toBeUndefined();
    const deprecated = entry("deprecated", { type: "Metric", status: "deprecated" });
    expect(replacementFor(deprecated, entries)).toBeUndefined();
  });

  it("never throws on odd values", () => {
    const odd = entry("odd", { type: "Metric", superseded_by: 42 });
    expect(replacementFor(odd, [odd])).toBeUndefined();
  });
});
