import { CHECK_CLASSES, type CommandClass, isPartialTestRun, segmentsOf, unwrap } from "./commands.js";
import type { Scripts } from "../project/project.js";

export type CheckClass = "test" | "typecheck" | "lint" | "build";
export const CHECK_ORDER: CheckClass[] = ["test", "typecheck", "lint", "build"];

/** Key under which `.shippanda.json` check commands are stored in `Scripts` (newline-separated). */
export const customKey = (c: CheckClass) => `shippanda:${c}`;

/**
 * Task runners whose tasks can be resolved to their commands. `key` is the
 * prefix used in `Scripts` (from package.json, Makefile, justfile, …).
 */
const RUNNERS: Array<{ key: string; rx: RegExp }> = [
  { key: "npm", rx: /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([\w:.-]+)(?=\s|$)/ },
  { key: "make", rx: /^make(?:\s+-\S+)*\s+([\w.-]+)(?=\s|$)/ },
  { key: "just", rx: /^just\s+([\w-]+)(?=\s|$)/ },
  { key: "task", rx: /^task\s+([\w:.-]+)(?=\s|$)/ },
  { key: "composer", rx: /^composer\s+(?:run-script\s+|run\s+)?([\w:.-]+)(?=\s|$)/ },
  { key: "deno", rx: /^deno\s+task\s+([\w:.-]+)(?=\s|$)/ },
  { key: "pdm", rx: /^pdm\s+run\s+([\w:.-]+)(?=\s|$)/ },
  { key: "poe", rx: /^(?:poetry\s+)?poe\s+([\w:.-]+)(?=\s|$)/ },
  { key: "hatch", rx: /^hatch\s+run\s+([\w:.-]+)(?=\s|$)/ },
  // Monorepo runners run the same-named script in each package.
  { key: "npm", rx: /^(?:turbo(?:\s+run)?|lerna\s+run|nx)\s+([\w:.-]+)(?=\s|$)/ },
];

/** Built-in task names: `make lint`, `just test`, `turbo run typecheck`. */
export function classOfTaskName(name: string): CheckClass | null {
  const n = name.toLowerCase();
  if (/^(?:tests?|e2e|spec|specs|unit|integration)(?:[:_.-]\S*)?$|^test[:_-]/.test(n)) return "test";
  if (/^(?:typecheck|type-check|check-types|types|tsc|mypy|pyright|phpstan)(?:[:_.-]\S*)?$/.test(n)) return "typecheck";
  if (/^(?:lint|linter|eslint|ruff|rubocop|clippy)(?:[:_.-]\S*)?$/.test(n)) return "lint";
  if (/^(?:build|compile)(?:[:_.-]\S*)?$/.test(n)) return "build";
  return null;
}

/** Resolves a runner invocation to the task's command(s), if the project defines it. */
function taskOf(seg: string, scripts: Scripts): { name: string; body: string | undefined } | null {
  for (const r of RUNNERS) {
    const name = r.rx.exec(seg)?.[1];
    if (!name) continue;
    const body = scripts[`${r.key}:${name}`] ?? (r.key === "npm" ? scripts[name] : undefined);
    return { name, body };
  }
  return null;
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** `.shippanda.json` commands match a segment, or the whole command, by prefix. */
function customMatches(entry: string, seg: string, whole: string): boolean {
  const e = norm(entry);
  if (!e) return false;
  return [norm(unwrap(seg)), norm(whole)].some((x) => x === e || x.startsWith(`${e} `));
}

/**
 * The check classes a command covers, resolving task runners:
 * `npm run check` with `"check": "tsc --noEmit && eslint ."` covers typecheck and lint;
 * `make ci` resolves through the Makefile; `.shippanda.json` adds project commands.
 */
export function checkClassesOf(cmd: string, scripts: Scripts = {}, depth = 0): Set<CheckClass> {
  const out = new Set<CheckClass>();
  const segs = segmentsOf(cmd);
  for (const seg of segs) {
    const task = taskOf(unwrap(seg.text), scripts);
    // A task the project defines is resolved to what it really runs.
    if (task?.body !== undefined && depth < 4) {
      for (const c of checkClassesOf(task.body, scripts, depth + 1)) out.add(c);
      // `npm run build` is a build even when its script is just `tsc -p …`.
      const named = classOfTaskName(task.name);
      if (named && (named === "build" || out.size === 0)) out.add(named);
      continue;
    }
    if (CHECK_CLASSES.has(seg.cls as CommandClass)) out.add(seg.cls as CheckClass);
    else if (task) {
      const c = classOfTaskName(task.name);
      if (c) out.add(c);
    }
  }
  for (const c of CHECK_ORDER) {
    const entries = scripts[customKey(c)]?.split("\n") ?? [];
    if (entries.some((e) => segs.some((s) => customMatches(e, s.text, cmd)) || customMatches(e, cmd, cmd))) out.add(c);
  }
  return out;
}

/**
 * How many separate check commands a command line runs, looking through
 * project tasks: `npm run build` (just `tsc -p .`) is one, however many check
 * kinds it counts as; `npm test && npm run lint` is two.
 */
export function checkCommandCount(cmd: string, scripts: Scripts = {}, depth = 0): number {
  let n = 0;
  for (const seg of segmentsOf(cmd)) {
    const task = taskOf(unwrap(seg.text), scripts);
    if (task?.body !== undefined && depth < 4) {
      n += Math.max(checkCommandCount(task.body, scripts, depth + 1), classOfTaskName(task.name) ? 1 : 0);
    } else if (CHECK_CLASSES.has(seg.cls as CommandClass) || (task && classOfTaskName(task.name))) n++;
  }
  return n;
}

/** Whether a test run is partial, also looking through a resolved task. */
export function isPartialTest(cmd: string, scripts: Scripts = {}, depth = 0): boolean {
  if (isPartialTestRun(cmd)) return true;
  if (depth >= 4) return false;
  for (const seg of segmentsOf(cmd)) {
    const body = taskOf(unwrap(seg.text), scripts)?.body;
    if (body && isPartialTest(body, scripts, depth + 1)) return true;
  }
  return false;
}
