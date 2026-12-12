/** Finding the agent sessions that belong to a repo and branch. */
import { defaultClaudeDir, listClaudeSessionFiles, readClaudeSession } from "../adapters/claude-code.js";
import { defaultCodexDir, listCodexSessionFiles, readCodexSession } from "../adapters/codex.js";
import type { Session } from "../session/types.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findCapsule } from "../memory/capsuleFile.js";
import { ciCommands } from "./ci.js";
import { type Criterion, linkCriteria } from "./criteria.js";
import { verify, type VerifyReport } from "./engine.js";
import { latestWorkingTreeChange, nestedWorktrees, otherRepoNames, type ProjectInfo } from "./project.js";
import { commandDir, eventInRepo, isInside } from "./repo.js";

export const MAIN_BRANCHES = new Set(["main", "master", "trunk", "develop"]);

export interface LoadOptions {
  /** Claude Code projects folder (default ~/.claude/projects). */
  dir?: string;
  /** Codex sessions folder (default ~/.codex/sessions). */
  codexDir?: string;
  project?: string;
  since?: string;
  onSkip?: (file: string, err: Error) => void;
}

/** All sessions from every supported agent, optionally filtered by cwd text and end date. */
export async function loadSessions(opts: LoadOptions = {}): Promise<Session[]> {
  const sources: Array<[string[], (f: string) => Promise<Session | null>]> = [
    [await listClaudeSessionFiles(opts.dir ?? defaultClaudeDir()), readClaudeSession],
    [opts.dir ? [] : await listCodexSessionFiles(opts.codexDir ?? defaultCodexDir()), readCodexSession],
  ];
  const sessions: Session[] = [];
  for (const [files, read] of sources) {
    for (const f of files) {
      try {
        const s = await read(f);
        if (!s) continue;
        if (opts.project && !s.cwds.some((d) => d.includes(opts.project!))) continue;
        if (opts.since && (s.endedAt ?? "") < opts.since) continue;
        sessions.push(s);
      } catch (e) {
        opts.onSkip?.(f, e as Error);
      }
    }
  }
  return sessions;
}

export function sessionDirs(sessions: Session[]): string[] {
  const dirs = new Set<string>();
  for (const s of sessions) {
    for (const d of s.cwds) dirs.add(d);
    for (const e of s.events) {
      const d = e.kind === "command" ? commandDir(e.cmd, e.cwd) : e.kind === "edit" && e.cmd ? commandDir(e.cmd, e.cwd) : null;
      if (d) dirs.add(d);
    }
  }
  return [...dirs];
}

/**
 * Sessions that worked in this repo on its current branch. On a long-lived
 * branch (main, master…) only the latest one, since the rest are other tasks.
 */
export function branchSessions(all: Session[], project: ProjectInfo, sessionPrefix?: string): Session[] {
  const exclude = nestedWorktrees(project.root);
  let sessions = all.filter(
    (s) =>
      s.cwds.some((d) => isInside(d, project.root) && !exclude.some((x) => isInside(d, x))) ||
      s.events.some((e) => eventInRepo(e, project.root, exclude)),
  );
  if (sessionPrefix) return sessions.filter((s) => s.id.startsWith(sessionPrefix));
  // Branch is only known for sessions that ran inside this repo; cross-repo sessions are kept.
  sessions = sessions.filter(
    (s) => !project.branch || !s.cwds.some((d) => isInside(d, project.root)) || s.branches.length === 0 || s.branches.includes(project.branch),
  );
  sessions.sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? ""));
  if (project.branch && MAIN_BRANCHES.has(project.branch)) sessions = sessions.slice(-1);
  return sessions;
}

/** Runs verify for these sessions against the project. */
/** Acceptance criteria of this branch's capsule (or `capsulePath`), linked to their tests. */
export function projectCriteria(project: ProjectInfo, capsulePath?: string | null): Criterion[] {
  const path = capsulePath ?? findCapsule(project.root, project.branch);
  if (!path) return [];
  try {
    return linkCriteria(project.root, readFileSync(join(project.root, path), "utf8"));
  } catch {
    return [];
  }
}

export function verifyProject(
  sessions: Session[],
  project: ProjectInfo,
  opts: { noCi?: boolean; claimText?: string | null; capsulePath?: string | null } = {},
): VerifyReport {
  return verify({
    criteria: projectCriteria(project, opts.capsulePath),
    sessions,
    scripts: project.scripts,
    ci: opts.noCi ? [] : ciCommands(project.root, project.scripts, project.config.ci),
    workingTreeChange: latestWorkingTreeChange(project.root, undefined, project.ignored),
    claimText: opts.claimText ?? null,
    root: project.root,
    ignored: project.ignored,
    exclude: nestedWorktrees(project.root),
    otherRepos: otherRepoNames(sessionDirs(sessions), project.root),
  });
}
