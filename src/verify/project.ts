import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

export type Scripts = Record<string, string>;

export interface ProjectInfo {
  root: string;
  branch: string | null;
  scripts: Scripts;
}

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/** Other git worktrees located inside `root` (e.g. `.wt/feature-x`): separate checkouts to ignore. */
export function nestedWorktrees(root: string): string[] {
  const out = git(root, ["worktree", "list", "--porcelain"]);
  if (!out) return [];
  return out
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice(9).trim())
    .filter((p) => p !== root && p.startsWith(root + "/"));
}

export function readScripts(root: string): Scripts {
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const s = pkg?.scripts;
    return s && typeof s === "object" ? (s as Scripts) : {};
  } catch {
    return {};
  }
}

export function projectInfo(cwd: string): ProjectInfo {
  const root = git(cwd, ["rev-parse", "--show-toplevel"]) ?? cwd;
  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return { root, branch: branch && branch !== "HEAD" ? branch : null, scripts: readScripts(root) };
}

const NOT_CODE = /(?:^|\/)(?:\.capsule\/|docs?\/)|\.(?:md|mdx|txt|rst)$/i;

/** True if an edited path can affect checks (docs and capsules can't). */
export const isCodePath = (path: string) => !NOT_CODE.test(path);

/**
 * Latest modification time (ms) of changed or untracked code files in the
 * working tree. Catches edits the session log can't see: subagents, other
 * tools, or the user. Returns null when git isn't available.
 */
export function latestWorkingTreeChange(root: string, limit = 5000): number | null {
  const out = git(root, ["status", "--porcelain", "-uall"]);
  if (out === null) return null;
  let latest = 0;
  for (const line of out.split("\n").slice(0, limit)) {
    if (line.length < 4 || line.startsWith(" D") || line.startsWith("D ")) continue;
    let path = line.slice(3);
    if (path.includes(" -> ")) path = path.split(" -> ")[1] ?? path;
    path = path.replace(/^"|"$/g, "");
    if (!isCodePath(path)) continue;
    try {
      latest = Math.max(latest, statSync(join(root, path)).mtimeMs);
    } catch {
      /* gone */
    }
  }
  return latest || null;
}

const repoRootCache = new Map<string, string | null>();
function repoRootOf(dir: string): string | null {
  if (!repoRootCache.has(dir)) repoRootCache.set(dir, existsSync(dir) ? git(dir, ["rev-parse", "--show-toplevel"]) : null);
  return repoRootCache.get(dir) ?? null;
}

/** Names of other git repos the given directories belong to (for sessions that worked across repos). */
export function otherRepoNames(dirs: Iterable<string>, root: string): string[] {
  const names = new Set<string>();
  for (const d of new Set(dirs)) {
    if (d === root || d.startsWith(root + "/")) continue;
    const r = repoRootOf(d);
    if (r && r !== root) names.add(basename(r));
  }
  names.delete(basename(root));
  return [...names];
}
