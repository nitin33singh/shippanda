/**
 * Capsule memory hooks. When a session's context grows large, the agent is
 * asked (once) to write the task's intent, next steps and decisions into the
 * branch capsule; ShipPanda adds file outlines, check commands and evidence.
 * The user can then /clear, and SessionStart reloads the capsule: the next
 * calls carry about a thousand tokens instead of the whole history.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readClaudeSession } from "../adapters/claude-code.js";
import { cacheDir } from "../gate/repoIndex.js";
import { branchSlug, defaultCapsulePath, findCapsule, headCommit, isUnfilled, newCapsule } from "../memory/capsuleFile.js";
import { loadCapsule } from "../memory/load.js";
import { changedFiles, defaultBase } from "../gate/changes.js";
import { runGate } from "../gate/gate.js";
import { gateEvidence } from "../gate/render.js";
import { currentReviewEvidence } from "../handoff/reviewResult.js";
import { saveCapsule } from "../memory/save.js";
import type { Session } from "../session/types.js";
import { projectInfo, type ProjectInfo } from "../verify/project.js";
import { expand } from "../verify/repo.js";
import { verifyProject } from "../verify/sessions.js";

export const DEFAULT_CHECKPOINT_TOKENS = 150_000;
/** Ask or remind again only after the context grew this much more. */
const STEP = 50_000;

export interface HookInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  source?: string;
  stop_hook_active?: boolean;
}

export type MemoryOutput =
  | { decision: "block"; reason: string }
  | { systemMessage: string }
  | { hookSpecificOutput: { hookEventName: "SessionStart"; additionalContext: string } };

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

const k = (n: number) => `${Math.round(n / 1000)}k`;

interface State {
  asked?: number;
  notified?: number;
}

function stateFile(root: string, session: string) {
  return join(cacheDir(root), "sessions", `${session.replace(/[^\w-]/g, "")}.memory.json`);
}
function readState(root: string, session: string): State {
  try {
    return JSON.parse(readFileSync(stateFile(root, session), "utf8"));
  } catch {
    return {};
  }
}
function writeState(root: string, session: string, s: State) {
  try {
    const f = stateFile(root, session);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, JSON.stringify(s));
  } catch {
    /* best effort */
  }
}

/** Capsule path for the project's branch, creating a template if there is none yet. */
function ensureCapsule(project: ProjectInfo): string {
  const found = findCapsule(project.root, project.branch);
  if (found) return found;
  const path = defaultCapsulePath(project.branch);
  const abs = join(project.root, path);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, newCapsule({ id: branchSlug(project.branch ?? "main"), task: project.branch ?? "task", branch: project.branch, base: headCommit(project.root) }));
  return path;
}

/** Called from the Stop hook after claim checks. */
export async function checkpointOnStop(input: HookInput, session: Session, project: ProjectInfo): Promise<MemoryOutput | null> {
  const cfg = project.config.memory;
  if (cfg.enabled === false || !session.calls.length) return null;
  const threshold = cfg.checkpointTokens ?? DEFAULT_CHECKPOINT_TOKENS;
  const context = session.calls[session.calls.length - 1]!.context;
  if (context < threshold) return null;
  const id = input.session_id ?? session.id;
  const state = readState(project.root, id);

  const path = ensureCapsule(project);
  const abs = real(join(project.root, path));
  const crossed = session.calls.findIndex((c) => c.context >= threshold);
  const updated = session.events.some(
    (e) => e.kind === "edit" && e.call >= crossed && e.files.some((f) => real(expand(f, e.cwd)) === abs),
  );
  const report = verifyProject([session], project);
  saveCapsule(project, path, [session], report, await quickGateEvidence(project));

  if (!updated || isUnfilled(readFileSync(abs, "utf8"))) {
    if (input.stop_hook_active || (state.asked && context < state.asked + STEP)) return null;
    writeState(project.root, id, { ...state, asked: context });
    return {
      decision: "block",
      reason: [
        `ShipPanda: this session's context is ${k(context)} tokens, and every call re-sends all of it.`,
        `Save the task so the user can continue in a fresh, small session: edit ${path} and fill in`,
        "- `task:` in the front matter: a one-line title,",
        "- `## Intent`: the goal, and acceptance criteria as `- [AC1] …`,",
        "- `## Next`: the concrete next steps, in order,",
        "- `## Decisions`: `- D1 <decision> — <why>` for choices that matter (keep existing ones).",
        "Keep it under about 400 words. No secrets, no pasted output, no transcript. ShipPanda fills Context and Evidence itself. Then finish your reply.",
      ].join("\n"),
    };
  }
  if (state.notified && context < state.notified + STEP) return null;
  writeState(project.root, id, { ...state, notified: context });
  const loaded = loadCapsule(project.root, path);
  return {
    systemMessage:
      `🐼 ShipPanda saved this task to ${path}. This session sends ${k(context)} tokens of context with every call; ` +
      `the capsule is about ${loaded && loaded.tokens < 1000 ? loaded.tokens : k(loaded?.tokens ?? 1000)} tokens. ` +
      "Type /clear to continue lean: the capsule reloads automatically.",
  };
}

/** SessionStart: loads the branch capsule into the new session. */
export function runSessionStartHook(input: HookInput): MemoryOutput | null {
  const project = projectInfo(input.cwd ?? process.cwd());
  if (project.config.memory.enabled === false) return null;
  const path = findCapsule(project.root, project.branch);
  if (!path || !existsSync(join(project.root, path))) return null;
  const loaded = loadCapsule(project.root, path);
  if (!loaded || loaded.status === "shipped") return null;
  return { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: loaded.text } };
}

/** PreCompact: refreshes the capsule's facts before the agent's context is compacted. */
/** Built-in checks only (copied code, secrets): fast enough for a hook. */
async function quickGateEvidence(project: ProjectInfo): Promise<string[]> {
  try {
    const base = defaultBase(project.root);
    const r = await runGate({ root: project.root, files: changedFiles(project.root, base), base, config: project.config.gate, ignored: project.ignored, noTools: true, indexBudgetMs: 1500 });
    return [
      ...gateEvidence(r, { duplicatesChecked: project.config.gate.duplicates !== "off" }).filter((l) => !l.startsWith("- quality")),
      ...currentReviewEvidence(project.root, base),
    ];
  } catch {
    return [];
  }
}

export async function runPreCompactHook(input: HookInput): Promise<null> {
  if (!input.transcript_path) return null;
  const session = await readClaudeSession(input.transcript_path);
  if (!session) return null;
  const project = projectInfo(input.cwd ?? session.cwd ?? process.cwd());
  if (project.config.memory.enabled === false) return null;
  const path = findCapsule(project.root, project.branch);
  if (path) saveCapsule(project, path, [session], verifyProject([session], project), await quickGateEvidence(project));
  return null;
}
