import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RULES, RULES_END, RULES_START, mergeSettings, readSettings, rulesTargets, withRules, writeRules } from "../src/setup/init.js";

const HOOKS = {
  Stop: [{ hooks: [{ type: "command", command: "shippanda hook stop" }] }],
  PostToolUse: [{ matcher: "Edit|Write|MultiEdit", hooks: [{ type: "command", command: "shippanda hook post-edit" }] }],
};

describe("init: rules", () => {
  it("appends once, then updates the block in place", () => {
    const first = withRules("# Project\n\nUse pnpm.\n");
    expect(first).toBe(`# Project\n\nUse pnpm.\n\n${RULES_START}\n${RULES}\n${RULES_END}\n`);
    expect(withRules(first)).toBe(first);
    const old = `${first.replace("## ShipPanda", "## ShipPanda (old)")}\n## Mine\n- keep me\n`;
    const updated = withRules(old);
    expect(updated).toContain("## ShipPanda\n");
    expect(updated).not.toContain("(old)");
    expect(updated).toContain("## Mine\n- keep me");
    expect(updated.match(new RegExp(RULES_START, "g"))).toHaveLength(1);
  });

  it("stays short, since it's sent with every call", () => {
    expect(RULES.length).toBeLessThan(800);
  });

  it("writes the instruction files that exist, or creates CLAUDE.md", () => {
    const root = mkdtempSync(join(tmpdir(), "shippanda-init-"));
    expect(rulesTargets(root)).toEqual(["CLAUDE.md"]);
    writeFileSync(join(root, "AGENTS.md"), "# Agents\n");
    expect(rulesTargets(root)).toEqual(["AGENTS.md"]);
    expect(writeRules(root, "AGENTS.md")).toBe("updated");
    expect(writeRules(root, "AGENTS.md")).toBe("unchanged");
    expect(writeRules(root, "CLAUDE.md")).toBe("created");
    expect(readFileSync(join(root, "CLAUDE.md"), "utf8")).toContain("shippanda verify");
  });
});

describe("init: settings", () => {
  it("adds hooks and the restart window, keeping the user's own settings", () => {
    const current = { permissions: { allow: ["Bash(npm test)"] }, env: { FOO: "1" }, hooks: { Stop: [{ hooks: [{ type: "command", command: "echo bye" }] }] } };
    const { settings, added } = mergeSettings(current, { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "180000" }, hooks: HOOKS });
    expect(added).toEqual(["CLAUDE_CODE_AUTO_COMPACT_WINDOW", "Stop", "PostToolUse"]);
    expect(settings.permissions).toEqual(current.permissions);
    expect(settings.env).toEqual({ FOO: "1", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "180000" });
    expect(settings.hooks!.Stop).toHaveLength(2);
    expect(current.hooks.Stop).toHaveLength(1); // input untouched
  });

  it("never adds a hook twice, and leaves a window the user chose", () => {
    const current = {
      env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "250000" },
      hooks: { Stop: [{ hooks: [{ type: "command", command: "shippanda hook stop --strict" }] }] },
    };
    const { settings, added } = mergeSettings(current, { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "180000" }, hooks: HOOKS });
    expect(added).toEqual(["PostToolUse"]);
    expect(settings.env!.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("250000");
    expect(settings.hooks!.Stop).toHaveLength(1);
  });

  it("refuses to overwrite a settings file that isn't JSON", () => {
    const root = mkdtempSync(join(tmpdir(), "shippanda-init-"));
    const path = join(root, "settings.json");
    expect(readSettings(path)).toEqual({});
    writeFileSync(path, "{ not json");
    expect(() => readSettings(path)).toThrow(/isn't valid JSON/);
  });
});

describe("init: auto-restart only", () => {
  it("sets just the window, with no empty hooks block", () => {
    const { settings, added } = mergeSettings({ model: "x" }, { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "180000" }, hooks: {} });
    expect(added).toEqual(["CLAUDE_CODE_AUTO_COMPACT_WINDOW"]);
    expect(settings).toEqual({ model: "x", env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "180000" } });
  });
});
