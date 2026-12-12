import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { runGate, type Finding } from "../gate/gate.js";
import { agentMessage } from "../gate/render.js";
import { cacheDir } from "../gate/repoIndex.js";
import { projectInfo } from "../verify/project.js";

/** Input Claude Code sends to a PostToolUse hook. */
export interface PostEditInput {
  session_id?: string;
  cwd?: string;
  tool_name?: string;
  tool_input?: { file_path?: string; notebook_path?: string };
}

export type PostEditOutput =
  | { decision: "block"; reason: string }
  | { hookSpecificOutput: { hookEventName: "PostToolUse"; additionalContext: string } };

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit"]);
const key = (f: Finding) => `${f.check}|${f.file}|${f.rule}|${f.message}`;

/** Warnings are shown once per session; must-fix findings every time until fixed. */
function unseen(root: string, session: string | undefined, findings: Finding[]): Finding[] {
  if (!session) return findings;
  const dir = join(cacheDir(root), "sessions");
  const file = join(dir, `${session.replace(/[^\w-]/g, "")}.json`);
  let seen: string[] = [];
  try {
    seen = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    /* first time */
  }
  const fresh = findings.filter((f) => f.level === "fail" || !seen.includes(key(f)));
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify([...new Set([...seen, ...findings.filter((f) => f.level === "warn").map(key)])].slice(-500)));
  } catch {
    /* best effort */
  }
  return fresh;
}

/** Resolves symlinks (e.g. /var → /private/var on macOS) so paths compare equal. */
function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** Checks the file the agent just edited; returns feedback for the agent, or null. */
export async function runPostEditHook(input: PostEditInput): Promise<PostEditOutput | null> {
  if (!input.tool_name || !EDIT_TOOLS.has(input.tool_name)) return null;
  const raw = input.tool_input?.file_path;
  if (!raw) return null;
  const cwd = input.cwd ?? process.cwd();
  const abs = real(isAbsolute(raw) ? raw : resolve(cwd, raw));
  const project = projectInfo(cwd);
  const file = relative(real(project.root), abs);
  if (file.startsWith("..") || isAbsolute(file)) return null;
  const result = await runGate({
    root: project.root,
    files: [file],
    config: project.config.gate,
    ignored: project.ignored,
    indexBudgetMs: 1500,
    toolTimeoutMs: 15_000,
    fast: true,
  });
  const findings = unseen(project.root, input.session_id, result.findings);
  if (findings.length === 0) return null;
  const message = agentMessage(findings);
  return findings.some((f) => f.level === "fail")
    ? { decision: "block", reason: message }
    : { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: message } };
}
