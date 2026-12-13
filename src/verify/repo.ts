import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { Event } from "../session/types.js";
import { isCodePath } from "../project/project.js";

export const isInside = (p: string, root: string) => p === root || p.startsWith(root.endsWith("/") ? root : `${root}/`);

export function expand(p: string, base: string | null): string {
  let x = p.replace(/^["']|["']$/g, "");
  if (x === "~") x = homedir();
  else if (x.startsWith("~/")) x = join(homedir(), x.slice(2));
  return isAbsolute(x) ? resolve(x) : resolve(base ?? "/", x);
}

/** Where a shell command runs: a leading `cd <dir>` wins over the session's working directory. */
export function commandDir(cmd: string, cwd: string | null): string | null {
  const m = /^\s*cd\s+("[^"]+"|'[^']+'|[^\s;&|]+)\s*(?:&&|;|\n)/.exec(cmd);
  return m?.[1] ? expand(m[1], cwd) : cwd;
}

/** Whether an event touched the repository at `root` (sessions often work across several repos). */
export function eventInRepo(e: Event, root: string, exclude: string[] = []): boolean {
  const inside = (p: string) => isInside(p, root) && !exclude.some((x) => isInside(p, x));
  if (e.kind === "edit" && e.via === "tool" && e.files.length) return e.files.some((f) => inside(expand(f, e.cwd)));
  if (e.kind === "edit" && e.via === "shell" && e.files.length) {
    const base = commandDir(e.cmd ?? "", e.cwd);
    return e.files.some((f) => inside(expand(f, base)));
  }
  if (e.kind === "command" || (e.kind === "edit" && e.via === "shell")) {
    const dir = commandDir(e.kind === "command" ? e.cmd : (e.cmd ?? ""), e.cwd);
    return dir !== null && inside(dir);
  }
  if (e.kind === "read" && e.files.length) return e.files.some((f) => inside(expand(f, e.cwd)));
  return e.cwd !== null && inside(e.cwd);
}

/** A code edit (not docs/capsules), judged relative to the repo root when known. */
export function isCodeEdit(e: Event, root?: string, ignored: (path: string) => boolean = (p) => !isCodePath(p)): boolean {
  if (e.kind !== "edit") return false;
  // Unknown targets: assume code changed (never risk a false ✅).
  if (e.files.length === 0) return true;
  const base = e.via === "shell" ? commandDir(e.cmd ?? "", e.cwd) : e.cwd;
  return e.files.some((f) => {
    const abs = expand(f, base);
    if (root && !isInside(abs, root)) return false;
    return !ignored(root ? relative(root, abs) : f);
  });
}
