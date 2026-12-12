import { CHECK_CLASSES, type CommandClass, isPartialTestRun, segmentsOf, unwrap } from "./commands.js";
import type { Scripts } from "./project.js";

export type CheckClass = "test" | "typecheck" | "lint" | "build";
export const CHECK_ORDER: CheckClass[] = ["test", "typecheck", "lint", "build"];

const RUN_SCRIPT = /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([\w:.-]+)(?=\s|$)/;

/**
 * The check classes a command covers, resolving package scripts:
 * `npm run check` with `"check": "tsc --noEmit && eslint ."` covers typecheck and lint.
 */
export function checkClassesOf(cmd: string, scripts: Scripts = {}, depth = 0): Set<CheckClass> {
  const out = new Set<CheckClass>();
  for (const seg of segmentsOf(cmd)) {
    if (CHECK_CLASSES.has(seg.cls as CommandClass)) out.add(seg.cls as CheckClass);
    const name = RUN_SCRIPT.exec(unwrap(seg.text))?.[1];
    const body = name ? scripts[name] : undefined;
    if (body && depth < 3) for (const c of checkClassesOf(body, scripts, depth + 1)) out.add(c);
  }
  return out;
}

/** Whether a test run is partial, also looking through a resolved test script. */
export function isPartialTest(cmd: string, scripts: Scripts = {}): boolean {
  if (isPartialTestRun(cmd)) return true;
  for (const seg of segmentsOf(cmd)) {
    const name = RUN_SCRIPT.exec(unwrap(seg.text))?.[1];
    const body = name ? scripts[name] : undefined;
    if (body && isPartialTestRun(body)) return true;
  }
  return false;
}
