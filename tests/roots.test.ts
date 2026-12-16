import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultRoots, resolveRoots } from "../src/roots.ts";

describe("defaultRoots", () => {
  it("uses pi-native skill roots (project .pi/skills, user .pi/agent/skills, Agent Skills spec dirs)", () => {
    const cwd = "/proj";
    const roots = defaultRoots(cwd);
    expect(roots.skill).toEqual([
      "/proj/.pi/skills",
      "/proj/.agents/skills",
      `${homedir()}/.pi/agent/skills`,
      `${homedir()}/.agents/skills`,
    ]);
    expect(roots.skill.some((p) => p.includes(".opencode"))).toBe(false);
  });

  it("keeps docs at <cwd>/docs and uses pi-subagents agent roots", () => {
    const cwd = "/proj";
    const roots = defaultRoots(cwd);
    expect(roots.doc).toEqual(["/proj/docs"]);
    expect(roots.agent).toEqual([
      "/proj/.pi/agents",
      `${homedir()}/.pi/agent/agents`,
      `${homedir()}/.agents`,
    ]);
  });
});

describe("resolveRoots confinement", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("accepts project config roots inside cwd, relative or absolute", () => {
    const cwd = "/proj";
    const roots = resolveRoots(cwd, {
      docs: ["handbook", "/proj/notes"],
      skills: ["./my-skills"],
      source: "project",
    });
    expect(roots.doc).toEqual(["/proj/handbook", "/proj/notes"]);
    expect(roots.skill).toEqual(["/proj/my-skills"]);
    // A kind the config does not override keeps its defaults.
    expect(roots.agent).toEqual(defaultRoots(cwd).agent);
  });

  it("drops project config roots outside cwd (absolute, .., and ~)", () => {
    const cwd = "/proj";
    const roots = resolveRoots(cwd, {
      docs: ["/etc"],
      skills: ["../outside", "~/secrets"],
      agents: ["../escape", "agents-inside"],
      source: "project",
    });
    // The override was dropped entirely, so the default root stays.
    expect(roots.doc).toEqual(["/proj/docs"]);
    expect(roots.skill).toEqual(defaultRoots(cwd).skill);
    expect(roots.agent).toEqual(["/proj/agents-inside"]);
  });

  it("treats a config without a source as project (confined)", () => {
    const roots = resolveRoots("/proj", { docs: ["/etc"] });
    expect(roots.doc).toEqual(["/proj/docs"]);
  });

  it("allows absolute roots from the user-level config", () => {
    const roots = resolveRoots("/proj", { docs: ["/shared/handbook"], source: "user" });
    expect(roots.doc).toEqual(["/shared/handbook"]);
  });

  it("allows outside roots for project configs when OKF_ALLOW_OUTSIDE_ROOTS=1", () => {
    vi.stubEnv("OKF_ALLOW_OUTSIDE_ROOTS", "1");
    const roots = resolveRoots("/proj", { docs: ["/shared/handbook"], source: "project" });
    expect(roots.doc).toEqual(["/shared/handbook"]);
  });

  it("drops a symlink inside cwd that points outside it", () => {
    const base = mkdtempSync(join(tmpdir(), "okf-roots-"));
    try {
      const cwd = join(base, "repo");
      const outside = join(base, "outside");
      mkdirSync(cwd, { recursive: true });
      mkdirSync(outside, { recursive: true });
      symlinkSync(outside, join(cwd, "docs-link"));
      const roots = resolveRoots(cwd, { docs: ["docs-link"], source: "project" });
      expect(roots.doc).toEqual([join(cwd, "docs")]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("keeps an existing in-cwd root when cwd itself is reached through a symlink", () => {
    const base = mkdtempSync(join(tmpdir(), "okf-roots-"));
    try {
      const real = join(base, "real");
      const link = join(base, "link");
      mkdirSync(join(real, "docs"), { recursive: true });
      symlinkSync(real, link);
      const roots = resolveRoots(link, { docs: [join(real, "docs")], source: "project" });
      expect(roots.doc).toContain(join(real, "docs"));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
