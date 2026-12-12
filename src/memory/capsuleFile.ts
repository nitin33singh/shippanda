/** Locating, creating and editing a branch's capsule file. */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCapsule } from "../format/capsule.js";

export const CAPSULE_DIR = ".capsule";

/** feat/Rate-Limit → feat-rate-limit (a valid capsule id). */
export function branchSlug(branch: string): string {
  const s = branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return /^[a-z0-9]/.test(s) ? s : `task-${s || "main"}`.slice(0, 64);
}

/** The capsule for a branch: one whose front matter names the branch, else `.capsule/<slug>.capsule.md`. */
export function findCapsule(root: string, branch: string | null): string | null {
  const dir = join(root, CAPSULE_DIR);
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".capsule.md"));
  } catch {
    return null;
  }
  if (branch) {
    for (const f of files) {
      try {
        const cap = parseCapsule(readFileSync(join(dir, f), "utf8"));
        if (cap.frontMatter?.branch === branch) return join(CAPSULE_DIR, f);
      } catch {
        /* unreadable: skip */
      }
    }
  }
  const def = defaultCapsulePath(branch);
  return existsSync(join(root, def)) ? def : null;
}

export const defaultCapsulePath = (branch: string | null) => join(CAPSULE_DIR, `${branchSlug(branch ?? "main")}.capsule.md`);

export function headCommit(root: string): string | null {
  try {
    return execFileSync("git", ["rev-parse", "--short=9", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

/** A new capsule with the sections the agent fills in (Intent, Next, Decisions) and the ones ShipPanda fills. */
export function newCapsule(o: { id: string; task: string; branch: string | null; base: string | null }): string {
  const fm = [
    "---",
    "capsule: 1",
    `id: ${o.id}`,
    `task: ${JSON.stringify(o.task.slice(0, 200))}`,
    ...(o.branch ? [`branch: ${JSON.stringify(o.branch)}`] : []),
    ...(o.base && /^[0-9a-f]{7,40}$/.test(o.base) ? [`base: ${o.base}`] : []),
    "budget: 1500",
    "status: in-progress",
    "---",
  ];
  return [
    ...fm,
    "",
    "## Intent",
    "Goal: (what this task is for, in a sentence or two)",
    "- [AC1] (a testable acceptance criterion)",
    "",
    "## Next",
    "- (the next concrete step)",
    "",
    "## Context",
    "",
    "## Decisions",
    "",
    "## Evidence",
    "- (no evidence yet)",
    "",
    "## Sessions",
    "",
  ].join("\n");
}

/** True while Intent still has the template's placeholder text. */
export const isUnfilled = (text: string) => /^Goal: \(what this task is for/m.test(text) || /^- \[AC1\] \(a testable/m.test(text);

/**
 * Replaces the body of `## <name>` (or inserts the section before `before`,
 * or at the end), leaving everything else untouched.
 */
export function replaceSection(text: string, name: string, lines: string[], before?: string): string {
  const src = text.split(/\r?\n/);
  const rx = new RegExp(`^##\\s+${name}\\s*$`);
  const start = src.findIndex((l) => rx.test(l));
  if (start >= 0) {
    let end = src.findIndex((l, i) => i > start && /^##\s+/.test(l));
    if (end < 0) end = src.length;
    while (end > start + 1 && !src[end - 1]?.trim()) end--;
    return [...src.slice(0, start + 1), ...lines, ...src.slice(end)].join("\n");
  }
  const block = [`## ${name}`, ...lines, ""];
  const at = before ? src.findIndex((l) => new RegExp(`^##\\s+${before}\\s*$`).test(l)) : -1;
  if (at >= 0) return [...src.slice(0, at), ...block, ...src.slice(at)].join("\n");
  return `${text.replace(/\s*$/, "")}\n\n${block.join("\n")}`;
}

/** Body lines of `## <name>`, without trailing blanks. */
export function sectionLines(text: string, name: string): string[] {
  const src = text.split(/\r?\n/);
  const start = src.findIndex((l) => new RegExp(`^##\\s+${name}\\s*$`).test(l));
  if (start < 0) return [];
  let end = src.findIndex((l, i) => i > start && /^##\s+/.test(l));
  if (end < 0) end = src.length;
  const body = src.slice(start + 1, end);
  while (body.length && !body[body.length - 1]!.trim()) body.pop();
  while (body.length && !body[0]!.trim()) body.shift();
  return body;
}
