/**
 * A brief for an independent reviewer: the task, the decisions, ShipPanda's
 * findings and the diff. It deliberately leaves out the coding agent's
 * conversation, so the reviewer judges the result fresh, and it costs a
 * fraction of the tokens. ShipPanda prints it, or pipes it to a command the
 * user chooses (for example their own agent CLI); it calls no model itself.
 */
import { execFileSync } from "node:child_process";
import type { CapsuleInfo } from "./receipt.js";

const LOCKFILES = [
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "composer.lock",
  "Cargo.lock",
  "poetry.lock",
  "Gemfile.lock",
  "go.sum",
  "uv.lock",
];

/** Unified diff against `base`, without lockfiles and capsules, cut to `maxLines`. */
export function reviewDiff(root: string, base: string, maxLines: number): { diff: string; truncated: boolean } {
  let diff = "";
  try {
    diff = execFileSync(
      "git",
      ["diff", "--no-color", "--no-ext-diff", "--unified=3", base, "--", ".", ":(exclude).capsule", ...LOCKFILES.map((f) => `:(exclude,glob)**/${f}`)],
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] },
    );
  } catch {
    return { diff: "", truncated: false };
  }
  const lines = diff.split("\n");
  if (lines.length <= maxLines) return { diff, truncated: false };
  return { diff: lines.slice(0, maxLines).join("\n"), truncated: true };
}

export function reviewBrief(o: { capsule: CapsuleInfo | null; receipt: string; diff: string; truncated: boolean }): string {
  const out = [
    "You are an independent code reviewer. A coding agent made the change below. You have not seen its conversation,",
    "only the task, its decisions, the automated findings and the diff. Judge the result on its own merits.",
    "",
    "Review for:",
    "1. Correctness against each acceptance criterion (say which are met, missed or untested).",
    "2. Security: injection, auth and permission checks, secrets, unsafe input handling.",
    "3. Error handling and edge cases.",
    "4. Missed reuse: new code that duplicates helpers the diff shows already exist.",
    "5. Unnecessary code or complexity the task didn't need.",
    "6. Missing or weak tests.",
    "",
    "Answer with findings only, most severe first, one per line:",
    "- [high|medium|low] path:line: the problem → the fix",
    "If nothing needs to change, answer with one line saying so. Don't restate the diff.",
    "",
    "---",
    "",
    o.receipt.replace(/^<!--.*-->\n/, ""),
  ];
  if (o.capsule?.next.length) out.push("### Next steps the agent planned", ...o.capsule.next, "");
  out.push("### Diff", "```diff", o.diff.trimEnd() || "(no changes)", "```");
  if (o.truncated) out.push("", "(The diff was cut to fit; review what is shown and say which files you could not see.)");
  return `${out.join("\n")}\n`;
}
