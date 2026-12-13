import { readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

const json = (p: string) => JSON.parse(readFileSync(p, "utf8"));

describe("Claude Code plugin", () => {
  const pkg = json("package.json");
  const plugin = json("plugin/.claude-plugin/plugin.json");
  const market = json(".claude-plugin/marketplace.json");

  it("ships the same version as the package", () => {
    expect(plugin.version).toBe(pkg.version);
    expect(market.plugins[0].version).toBe(pkg.version);
    expect(market.plugins[0]).toMatchObject({ name: plugin.name, source: "./plugin" });
  });

  it("runs every hook through the bundled wrapper", () => {
    const hooks = json("plugin/hooks/hooks.json").hooks;
    expect(Object.keys(hooks).sort()).toEqual(["PostToolUse", "PreCompact", "SessionStart", "Stop"]);
    const cmds = Object.values(hooks).flatMap((e) => (e as { hooks: { command: string }[] }[]).flatMap((x) => x.hooks.map((h) => h.command)));
    for (const c of cmds) expect(c).toMatch(/^"\$\{CLAUDE_PLUGIN_ROOT\}"\/bin\/shippanda hook (session-start|post-edit|pre-compact|stop)$/);
    expect(statSync("plugin/bin/shippanda").mode & 0o111).not.toBe(0);
  });

  it("has a skill with a name and a description that says when to use it", () => {
    const text = readFileSync("plugin/skills/workflow/SKILL.md", "utf8");
    const front = text.split("---")[1]!;
    expect(front).toMatch(/^name: workflow$/m);
    const desc = /^description: (.+)$/m.exec(front)![1]!;
    expect(desc.length).toBeLessThan(1536);
    expect(desc).toMatch(/done/);
    expect(text).toContain("shippanda verify");
    expect(text).toContain("shippanda prove");
  });
});

describe("init --skill", () => {
  it("finds the bundled skill and names it for a project's own skills folder", async () => {
    const { skillText } = await import("../src/commands/init.js");
    const text = skillText();
    expect(text).toMatch(/^name: shippanda$/m);
    expect(text).toContain("shippanda verify");
  });
});
