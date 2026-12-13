import { parseArgs } from "node:util";
import { runStopHook } from "../hooks/stop.js";
import { projectInfo } from "../project/project.js";
import { runPostEditHook } from "../hooks/postEdit.js";
import { DEFAULT_CHECKPOINT_TOKENS, autoCompactWindow, runPreCompactHook, runSessionStartHook } from "../hooks/memory.js";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export const HOOK_CONFIG = {
  hooks: {
    SessionStart: [{ hooks: [{ type: "command", command: "shippanda hook session-start" }] }],
    PostToolUse: [{ matcher: "Edit|Write|MultiEdit", hooks: [{ type: "command", command: "shippanda hook post-edit" }] }],
    PreCompact: [{ hooks: [{ type: "command", command: "shippanda hook pre-compact" }] }],
    Stop: [{ hooks: [{ type: "command", command: "shippanda hook stop" }] }],
  },
};

const HOOKS = ["session-start", "post-edit", "pre-compact", "stop"];

export async function cmdHook(args: string[]) {
  const [name, ...rest] = args;
  if (name === "config") {
    const project = projectInfo(process.cwd());
    const config = {
      env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(autoCompactWindow(project.config.memory.checkpointTokens ?? DEFAULT_CHECKPOINT_TOKENS)) },
      ...HOOK_CONFIG,
    };
    process.stdout.write(
      "Add this to .claude/settings.json (project) or ~/.claude/settings.json (all projects).\n" +
        "Requires `npm i -g shippanda`.\n" +
        "  session-start: reloads this branch's task capsule, so a fresh session starts small, and\n" +
        "                 after a session that broke off, says where it stopped (from its log).\n" +
        "  post-edit:     checks every edit for copied code, secrets and your linters' errors.\n" +
        "  pre-compact:   saves the capsule's facts before the context is compacted, and keeps\n" +
        "                 the compaction summary tiny, since the capsule holds the task.\n" +
        "  stop:          stops the agent from finishing with claims the log contradicts\n" +
        "                 (add --strict to also block on CI checks that didn't run), and asks it\n" +
        "                 to save the task to the capsule when the context gets large.\n" +
        `  env:           CLAUDE_CODE_AUTO_COMPACT_WINDOW makes Claude Code compact on its own\n` +
        `                 a little after the checkpoint, so the session restarts lean from the\n` +
        `                 capsule without you typing /clear. Remove it to keep Claude Code's default.\n\n` +
        JSON.stringify(config, null, 2) +
        "\n",
    );
    return;
  }
  if (!name || !HOOKS.includes(name)) {
    process.stderr.write(`Unknown hook "${name ?? ""}". Use: shippanda hook ${HOOKS.join(" | ")} | config\n`);
    process.exitCode = 2;
    return;
  }
  const { values } = parseArgs({ args: rest, options: { strict: { type: "boolean" } } });
  try {
    const input = JSON.parse((await readStdin()) || "{}");
    const out =
      name === "stop"
        ? await runStopHook(input, { strict: values.strict ?? false })
        : name === "post-edit"
          ? await runPostEditHook(input)
          : name === "session-start"
            ? await runSessionStartHook(input)
            : await runPreCompactHook(input);
    // PreCompact's plain output becomes the compaction summary's instructions; the others answer in JSON.
    if (out) process.stdout.write(typeof out === "string" ? `${out}\n` : `${JSON.stringify(out)}\n`);
  } catch (e) {
    // A hook must never break the agent: report and carry on.
    process.stderr.write(`shippanda hook ${name}: ${(e as Error).message}\n`);
  }
}
