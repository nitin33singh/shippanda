/**
 * Which lines of a file changed, from git: against HEAD (default) or a base
 * ref. Untracked files, and files outside git, count as entirely new.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Ranges = Array<[number, number]>;

function git(root: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

/** Parses `git diff --unified=0` output into new-side line ranges per file. */
export function parseUnifiedZero(diff: string): Map<string, Ranges> {
  const out = new Map<string, Ranges>();
  let file: string | null = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      const p = line.slice(4).trim();
      file = p === "/dev/null" ? null : p.replace(/^b\//, "");
      if (file && !out.has(file)) out.set(file, []);
      continue;
    }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h && file) {
      const start = Number(h[1]);
      const count = h[2] === undefined ? 1 : Number(h[2]);
      if (count > 0) out.get(file)!.push([start, start + count - 1]);
    }
  }
  return out;
}

const wholeFile = (root: string, file: string): Ranges => {
  try {
    const n = readFileSync(join(root, file), "utf8").split("\n").length;
    return n > 0 ? [[1, n]] : [];
  } catch {
    return [];
  }
};

/** Default base for "what this branch changed": merge-base with origin's default branch, main or master. */
export function defaultBase(root: string): string {
  for (const ref of ["origin/HEAD", "origin/main", "origin/master", "main", "master"]) {
    const mb = git(root, ["merge-base", "HEAD", ref])?.trim();
    if (mb) return mb;
  }
  return "HEAD";
}

/** Changed line ranges for the given files (relative to root), against `base` (default HEAD). */
export function changedRanges(root: string, files: string[], base = "HEAD"): Map<string, Ranges> {
  const out = new Map<string, Ranges>();
  const inGit = git(root, ["rev-parse", "--verify", "-q", base]) !== null;
  const diff = inGit ? git(root, ["diff", "--unified=0", "--no-color", "--no-ext-diff", base, "--", ...files]) : null;
  const parsed = diff ? parseUnifiedZero(diff) : new Map<string, Ranges>();
  const untracked = new Set((git(root, ["ls-files", "--others", "--exclude-standard", "--", ...files]) ?? "").split("\n").filter(Boolean));
  for (const f of files) {
    if (!inGit || untracked.has(f)) out.set(f, wholeFile(root, f));
    else out.set(f, parsed.get(f) ?? []);
  }
  return out;
}

/** Files changed against `base`, including uncommitted and untracked ones. */
export function changedFiles(root: string, base: string): string[] {
  const tracked = (git(root, ["diff", "--name-only", "--diff-filter=ACMR", "--no-ext-diff", base]) ?? "").split("\n");
  const untracked = (git(root, ["ls-files", "--others", "--exclude-standard"]) ?? "").split("\n");
  return [...new Set([...tracked, ...untracked].filter(Boolean))];
}
