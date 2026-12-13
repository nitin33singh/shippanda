/**
 * Capsule memory hooks. When a session's context grows large, the agent is
 * asked (once) to write the task's intent, next steps and decisions into the
 * branch capsule; ShipPanda adds file outlines, check commands and evidence.
 * The user can then /clear, and SessionStart reloads the capsule: the next
 * calls carry about a thousand tokens instead of the whole history.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readClaudeSession } from "../adapters/claude-code.js";
import { cacheDir } from "../gate/repoIndex.js";
import { branchSlug, defaultCapsulePath, findCapsule, headCommit, isUnfilled, newCapsule } from "../memory/capsuleFile.js";
import { loadCapsule } from "../memory/load.js";
import { recoverPrevious } from "../memory/recover.js";
import { changedFiles, defaultBase } from "../gate/changes.js";
import { runGate } from "../gate/gate.js";
import { gateEvidence } from "../gate/render.js";
import { currentReviewEvidence } from "../handoff/reviewResult.js";
import { saveCapsule } from "../memory/save.js";
import type { Session } from "../session/types.js";
import { projectInfo, type ProjectInfo } from "../project/project.js";
import { expand } from "../verify/repo.js";
import { verifyProject } from "../verify/sessions.js";

export const DEFAULT_CHECKPOINT_TOKENS = 150_000;

/**
 * The auto-compact window that makes Claude Code restart lean by itself: a
 * little above the checkpoint, so the agent saves the task first and the
 * compaction (which ShipPanda keeps tiny) follows. Claude Code's minimum is 100k.
 */
export function autoCompactWindow(checkpointTokens = DEFAULT_CHECKPOINT_TOKENS): number {
  return Math.max(100_000, Math.ceil((checkpointTokens * 1.2) / 10_000) * 10_000);
}

/** Whether Claude Code was set up to compact (and so restart lean) on its own. */
export const autoRestartOn = () => Number(process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW) >= 100_000;

/** Instructions for the compaction summary: the capsule carries the task, so the summary only bridges the gap. */
export function compactInstructions(path: string): string {
  return [
    `The task, acceptance criteria, next steps and decisions are saved in ${path}, which is loaded again right after this compaction.`,
    "So keep this summary very short, under about 150 words, and don't repeat what the capsule holds.",
    "Include only what it can't: the exact step in progress, any error still unresolved (one line, no pasted output), and files open mid-edit.",
    "Don't include the task description, file contents, code, command output or the conversation history.",
  ].join(" ");
}
/** Ask or remind again only after the context grew this much more. */
const STEP = 50_000;

export interface HookInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  source?: string;
  stop_hook_active?: boolean;
  /** PreCompact: "manual" (/compact) or "auto". */
  trigger?: string;
  /** PreCompact: what the user typed after /compact, if anything. */
  custom_instructions?: string | null;
}

export type MemoryOutput =
  { decision: "block"; reason: string } | { systemMessage: string } | { hookSpecificOutput: { hookEventName: "SessionStart"; additionalContext: string } };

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
  writeFileSync(
    abs,
    newCapsule({ id: branchSlug(project.branch ?? "main"), task: project.branch ?? "task", branch: project.branch, base: headCommit(project.root) }),
  );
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
  const updated = session.events.some((e) => e.kind === "edit" && e.call >= crossed && e.files.some((f) => real(expand(f, e.cwd)) === abs));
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
      (autoRestartOn()
        ? "The session will restart lean on its own at the next compaction, from the capsule. You don't need to do anything (or type /clear to do it now)."
        : "Type /clear to continue lean: the capsule reloads automatically. (To make this automatic, see `shippanda hook config`.)"),
  };
}

/**
 * SessionStart: loads the branch capsule into the new session and, after a
 * session that ended without saving (crash, closed terminal, usage limit), a
 * few lines on where it stopped. After a compaction the session continues, so
 * only the capsule loads.
 */
export async function runSessionStartHook(input: HookInput): Promise<MemoryOutput | null> {
  const project = projectInfo(input.cwd ?? process.cwd());
  if (project.config.memory.enabled === false) return null;
  const path = findCapsule(project.root, project.branch);
  const abs = path ? join(project.root, path) : null;
  const loaded = path && abs && existsSync(abs) ? loadCapsule(project.root, path) : null;
  if (loaded?.status === "shipped") return null;
  let recap: string | null = null;
  if (input.source !== "compact") {
    try {
      const savedAt = abs && existsSync(abs) ? statSync(abs).mtimeMs : null;
      recap = (await recoverPrevious(input.transcript_path, input.session_id, project, savedAt))?.text ?? null;
    } catch {
      recap = null; // recovery is a bonus: never let it break the session start
    }
  }
  const parts = [loaded?.text, recap].filter((x): x is string => Boolean(x));
  if (parts.length === 0) return null;
  return { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: parts.join("\n\n") } };
}

/** PreCompact: refreshes the capsule's facts before the agent's context is compacted. */
/** Built-in checks only (copied code, secrets): fast enough for a hook. */
async function quickGateEvidence(project: ProjectInfo): Promise<string[]> {
  try {
    const base = defaultBase(project.root);
    const r = await runGate({
      root: project.root,
      files: changedFiles(project.root, base),
      base,
      config: project.config.gate,
      ignored: project.ignored,
      noTools: true,
      indexBudgetMs: 1500,
    });
    return [
      ...gateEvidence(r, { duplicatesChecked: project.config.gate.duplicates !== "off" }).filter((l) => !l.startsWith("- quality")),
      ...currentReviewEvidence(project.root, base),
    ];
  } catch {
    return [];
  }
}

/**
 * PreCompact: refreshes the capsule's facts, and returns instructions for the
 * compaction summary (Claude Code uses the hook's plain output for that), so
 * the compacted session is the capsule plus a few lines, not a long summary.
 */
export async function runPreCompactHook(input: HookInput): Promise<string | null> {
  if (!input.transcript_path) return null;
  const session = await readClaudeSession(input.transcript_path);
  if (!session) return null;
  const project = projectInfo(input.cwd ?? session.cwd ?? process.cwd());
  if (project.config.memory.enabled === false) return null;
  const path = findCapsule(project.root, project.branch);
  if (!path) return null;
  saveCapsule(project, path, [session], verifyProject([session], project), await quickGateEvidence(project));
  // A user's own /compact instructions win.
  if (input.trigger === "manual" && input.custom_instructions) return null;
  const loaded = loadCapsule(project.root, path);
  return loaded && !isUnfilled(readFileSync(join(project.root, path), "utf8")) ? compactInstructions(path) : null;
}
