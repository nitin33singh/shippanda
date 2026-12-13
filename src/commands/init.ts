import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { projectInfo } from "../project/project.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { RULES, mergeSettings, readSettings, rulesBlock, rulesTargets, writeRules } from "../setup/init.js";
import { DEFAULT_CHECKPOINT_TOKENS, autoCompactWindow } from "../hooks/memory.js";
import { HOOK_CONFIG } from "./hook.js";

/** The workflow skill shipped with the package, named for a project's own skills folder. */
export function skillText(): string {
  const src = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "plugin", "skills", "workflow", "SKILL.md");
  return readFileSync(src, "utf8").replace(/^name: workflow$/m, "name: shippanda");
}

export async function cmdInit(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      file: { type: "string" },
      hooks: { type: "boolean" },
      "auto-restart": { type: "boolean" },
      skill: { type: "boolean" },
      user: { type: "boolean" },
      print: { type: "boolean" },
    },
  });
  if (values.print) {
    process.stdout.write(rulesBlock());
    return;
  }
  const project = projectInfo(process.cwd());
  for (const file of rulesTargets(project.root, values.file)) {
    const r = writeRules(project.root, file);
    process.stdout.write(
      r === "unchanged"
        ? `${file}: ShipPanda's rules are already up to date.\n`
        : `${file}: ${r} ShipPanda's rules (${RULES.split("\n").length - 1} lines, between the shippanda markers).\n`,
    );
  }
  const claudeDir = values.user ? join(homedir(), ".claude") : join(project.root, ".claude");
  if (values.skill) {
    const dest = join(claudeDir, "skills", "shippanda", "SKILL.md");
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, skillText());
    process.stdout.write(`${dest}: wrote the ShipPanda workflow skill (/shippanda).\n`);
  }
  if (!values.hooks && !values["auto-restart"]) {
    if (!values.skill)
      process.stdout.write("Add --hooks to also install the Claude Code hooks, or install the ShipPanda plugin and run `shippanda init --auto-restart`.\n");
    return;
  }
  const path = join(claudeDir, "settings.json");
  const { settings, added } = mergeSettings(readSettings(path), {
    env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(autoCompactWindow(project.config.memory.checkpointTokens ?? DEFAULT_CHECKPOINT_TOKENS)) },
    // A plugin can't set env, so --auto-restart sets only the window; the plugin brings the hooks.
    hooks: values.hooks ? HOOK_CONFIG.hooks : {},
  });
  if (added.length === 0) {
    process.stdout.write(`${path}: already set up for ShipPanda.\n`);
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
  process.stdout.write(
    `${path}: added ${added.join(", ")}. Other settings were kept.\n` +
      (values.hooks ? "The hooks run `shippanda`, so install it with `npm i -g shippanda`.\n" : ""),
  );
}
