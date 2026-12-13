import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { pathMatcher, readConfig, type ShipPandaConfig } from "./config.js";
import { type CheckClass, customKey } from "../verify/scripts.js";
import { readTasks } from "../verify/tasks.js";

export type Scripts = Record<string, string>;

export interface ProjectInfo {
  root: string;
  branch: string | null;
  /** Task definitions (package.json, Makefile, justfile, …) plus `.shippanda.json` checks. */
  scripts: Scripts;
  config: ShipPandaConfig;
  configErrors: string[];
  /** True for paths whose edits can't affect checks (docs, capsules, `ignorePaths`). */
  ignored: (path: string) => boolean;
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
    .filter((p) => p !== root && p.startsWith(`${root}/`));
}

/** Task definitions from the repo, plus `.shippanda.json` check commands. */
export function readScripts(root: string, config?: ShipPandaConfig): Scripts {
  const scripts = readTasks(root);
  for (const [c, cmds] of Object.entries(config?.checks ?? {})) {
    if (cmds?.length) scripts[customKey(c as CheckClass)] = cmds.join("\n");
  }
  return scripts;
}

export function projectInfo(cwd: string): ProjectInfo {
  const root = git(cwd, ["rev-parse", "--show-toplevel"]) ?? cwd;
  // symbolic-ref also works on a branch with no commits yet; rev-parse covers the rest.
  const branch = git(root, ["symbolic-ref", "--short", "-q", "HEAD"]) ?? git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const { config, errors } = readConfig(root);
  const extra = pathMatcher(config.ignorePaths);
  return {
    root,
    branch: branch && branch !== "HEAD" ? branch : null,
    scripts: readScripts(root, config),
    config,
    configErrors: errors,
    ignored: (path) => !isCodePath(path) || extra(path),
  };
}

const NOT_CODE = /(?:^|\/)(?:\.capsule\/|docs?\/)|\.(?:md|mdx|txt|rst)$/i;

/** True if an edited path can affect checks (docs and capsules can't). */
export const isCodePath = (path: string) => !NOT_CODE.test(path);

/**
 * Latest modification time (ms) of changed or untracked code files in the
 * working tree. Catches edits the session log can't see: subagents, other
 * tools, or the user. Returns null when git isn't available.
 */
export function latestWorkingTreeChange(root: string, limit = 5000, ignored: (path: string) => boolean = (p) => !isCodePath(p)): number | null {
  const out = git(root, ["status", "--porcelain", "-uall"]);
  if (out === null) return null;
  let latest = 0;
  for (const line of out.split("\n").slice(0, limit)) {
    if (line.length < 4 || line.startsWith(" D") || line.startsWith("D ")) continue;
    let path = line.slice(3);
    if (path.includes(" -> ")) path = path.split(" -> ")[1] ?? path;
    path = path.replace(/^"|"$/g, "");
    if (ignored(path)) continue;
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
    if (d === root || d.startsWith(`${root}/`)) continue;
    const r = repoRootOf(d);
    if (r && r !== root) names.add(basename(r));
  }
  names.delete(basename(root));
  return [...names];
}

/** Every file git knows in the repo, tracked or untracked but not ignored. Empty outside a git repo. */
export function repoFiles(root: string): string[] {
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.split("\0").filter(Boolean);
  } catch {
    return [];
  }
}
