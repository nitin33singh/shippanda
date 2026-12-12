/**
 * Rendering a capsule for an agent at session start: compact, checked for
 * staleness, and cut to the capsule's token budget.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCapsule } from "../format/capsule.js";
import { isUnfilled, sectionLines } from "./capsuleFile.js";
import { refState, type RefState } from "./refs.js";

export interface LoadedCapsule {
  text: string;
  tokens: number;
  refs: number;
  changed: number;
  missing: number;
  status: string | null;
}

const NOTE: Record<RefState, string> = {
  current: "",
  changed: "  [changed since the capsule was saved: re-read before relying on this]",
  missing: "  [no longer exists]",
};

const tokens = (s: string) => Math.ceil(s.length / 4);

export function loadCapsule(root: string, path: string): LoadedCapsule | null {
  let src: string;
  try {
    src = readFileSync(join(root, path), "utf8");
  } catch {
    return null;
  }
  const cap = parseCapsule(src);
  const fm = cap.frontMatter ?? {};
  const budget = typeof fm.budget === "number" && fm.budget > 0 ? fm.budget : 800;
  const status = typeof fm.status === "string" ? fm.status : null;

  const lines = src.split(/\r?\n/);
  let changed = 0;
  let missing = 0;
  const context = sectionLines(src, "Context").map((l) => {
    const ref = cap.refs.find((r) => (lines[r.line - 1] ?? "").trim() === l.trim());
    if (!ref) return l;
    const state = refState(root, ref);
    if (state === "changed") changed++;
    if (state === "missing") missing++;
    return l + NOTE[state];
  });
  const open = sectionLines(src, "Evidence").filter((l) => /^-/.test(l) && !/\s✅\s/.test(l) && !/no evidence yet/.test(l));
  const decisions = sectionLines(src, "Decisions");

  const head = [
    `ShipPanda restored the task capsule for this branch (${path}). Continue from it instead of re-exploring the repo.`,
    "Context lists the files this task touched, with their functions; read a file only when you need its details.",
    ...(src.includes("candidate for reuse")
      ? ["Lines marked \"candidate for reuse\" are existing code and installed libraries that match the task: check them before writing anything new."]
      : []),
    ...(changed || missing ? [`${changed + missing} file(s) changed since it was saved; re-read those before relying on the outline.`] : []),
    ...(isUnfilled(src) ? ["Intent and Next are still the template: fill them in from what you learn, and keep them current."] : []),
    "",
    `Task: ${String(fm.task ?? cap.frontMatter?.id ?? path)}`,
  ];
  const block = (name: string, body: string[]) => (body.length ? ["", `## ${name}`, ...body] : []);
  const render = (dec: string[], ctx: string[], droppedDec: number, droppedCtx: number) =>
    [
      ...head,
      ...block("Intent", sectionLines(src, "Intent")),
      ...block("Next", sectionLines(src, "Next")),
      ...block("Decisions", [...(droppedDec ? [`- (${droppedDec} older decisions are in the file)`] : []), ...dec]),
      ...block("Context", [...ctx, ...(droppedCtx ? [`- (+${droppedCtx} more in the file)`] : [])]),
      ...block("Open evidence", open),
    ].join("\n");

  // Over budget: drop oldest decisions first, then the last context items.
  let dec = decisions;
  let ctx = context;
  let text = render(dec, ctx, 0, 0);
  while (tokens(text) > budget && dec.length > 3) {
    dec = dec.slice(1);
    text = render(dec, ctx, decisions.length - dec.length, 0);
  }
  while (tokens(text) > budget && ctx.length > 3) {
    ctx = ctx.slice(0, -1);
    text = render(dec, ctx, decisions.length - dec.length, context.length - ctx.length);
  }
  return { text, tokens: tokens(text), refs: cap.refs.length, changed, missing, status };
}
