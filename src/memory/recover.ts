/**
 * Crash-safe recovery: when a session starts, find the previous session on this
 * repo and branch that ended without saving the task (a crash, a closed
 * terminal, a usage limit, or just a short session), and hand the new session a
 * few lines on where it stopped. Built from the log on this machine, without any
 * model call. Never includes prompts, command output or secrets: only file
 * names, check results and failed command lines (redacted).
 */
import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { readClaudeSession } from "../adapters/claude-code.js";
import { changedFiles } from "../gate/changes.js";
import type { ProjectInfo } from "../project/project.js";
import type { Session } from "../session/types.js";
import { redact } from "../util/redact.js";
import { evidenceLines } from "../verify/render.js";
import { branchSessions, verifyProject } from "../verify/sessions.js";
import { editedFiles } from "./save.js";

/** How many recent logs to look at, and how old a session may be to still matter. */
const LOOK_AT = 4;
const MAX_AGE_DAYS = 14;
const MAX_FILES = 12;
const MAX_OPEN = 6;

export interface Recap {
  sessionId: string;
  endedAt: string | null;
  text: string;
}

/** The newest session logs next to this one (same project folder), newest first, without the current one. */
function recentLogs(transcriptPath: string, currentId: string | undefined): string[] {
  const dir = dirname(transcriptPath);
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".jsonl"));
  } catch {
    return [];
  }
  const current = currentId ? `${currentId}.jsonl` : basename(transcriptPath);
  return names
    .filter((n) => n !== current)
    .map((n) => {
      try {
        return { path: join(dir, n), mtime: statSync(join(dir, n)).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((x): x is { path: string; mtime: number } => x !== null && Date.now() - x.mtime < MAX_AGE_DAYS * 86_400_000)
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, LOOK_AT)
    .map((x) => x.path);
}

function ago(iso: string | null): string {
  if (!iso) return "earlier";
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(min) || min < 0) return "earlier";
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

const one = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** The last command that failed, unless the same command passed afterwards. */
function lastFailure(s: Session): { cmd: string; exit: number } | null {
  for (let i = s.events.length - 1; i >= 0; i--) {
    const e = s.events[i]!;
    if (e.kind !== "command" || e.exit === null || e.exit === 0) continue;
    const passedLater = s.events.slice(i + 1).some((x) => x.kind === "command" && x.cmd === e.cmd && x.exit === 0);
    return passedLater ? null : { cmd: e.cmd, exit: e.exit };
  }
  return null;
}

/** The recap for one session, or null when it left nothing unfinished. */
export function recapFor(session: Session, project: ProjectInfo, capsuleSavedAt: number | null): Recap | null {
  const ended = session.endedAt ? Date.parse(session.endedAt) : Number.NaN;
  // The capsule was saved after this session's last step: it already holds the task.
  if (capsuleSavedAt !== null && Number.isFinite(ended) && capsuleSavedAt >= ended) return null;
  const edited = new Set(editedFiles([session], project));
  if (edited.size === 0) return null;
  const open = changedFiles(project.root, "HEAD").filter((f) => edited.has(f));
  const failure = lastFailure(session);
  const report = verifyProject([session], project);
  const notProven = evidenceLines(report).filter((l) => !l.includes("✅"));
  if (open.length === 0 && !failure && notProven.length === 0) return null;

  const lines = [
    "## Where you left off",
    `The previous session (${session.id.slice(0, 8)}, last active ${ago(session.endedAt)}) ended before the task was saved. From its log:`,
  ];
  if (open.length) {
    const shown = open.slice(0, MAX_FILES).map((f) => `\`${f}\``);
    lines.push(`- Changed and not committed: ${shown.join(", ")}${open.length > MAX_FILES ? ` (+${open.length - MAX_FILES} more)` : ""}`);
  }
  if (failure) lines.push(`- Last failing command: \`${one(redact(failure.cmd), 100)}\` (exit ${failure.exit})`);
  if (notProven.length) {
    lines.push("- Not proven or failing when it stopped:");
    for (const l of notProven.slice(0, MAX_OPEN)) lines.push(`  ${one(redact(l), 160)}`);
    if (notProven.length > MAX_OPEN) lines.push(`  (+${notProven.length - MAX_OPEN} more)`);
  }
  lines.push(
    "Continue from here: read these files and re-run the failing checks, instead of exploring the repo again or asking to reload the old conversation.",
  );
  return { sessionId: session.id, endedAt: session.endedAt, text: lines.join("\n") };
}

/** Recap of the most recent unfinished session on this repo and branch, if any. */
export async function recoverPrevious(
  transcriptPath: string | undefined,
  currentId: string | undefined,
  project: ProjectInfo,
  capsuleSavedAt: number | null,
): Promise<Recap | null> {
  if (!transcriptPath) return null;
  for (const path of recentLogs(transcriptPath, currentId)) {
    let s: Session | null = null;
    try {
      s = await readClaudeSession(path);
    } catch {
      continue;
    }
    if (!s || branchSessions([s], project).length === 0) continue;
    if (!s.events.some((e) => e.kind === "edit")) continue; // look further back past sessions that only read
    return recapFor(s, project, capsuleSavedAt);
  }
  return null;
}
