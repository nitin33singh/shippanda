import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { Scripts } from "./project.js";
import { type CheckClass, checkClassesOf } from "./scripts.js";

export interface CiCommand {
  file: string;
  job: string;
  command: string;
  checks: CheckClass[];
}

/** Commands from `run:` steps, joining `\` line continuations and skipping comments. */
function commandsOf(run: string): string[] {
  const joined = run.replace(/\s*\\\n\s*/g, " ");
  return joined
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

/** Check commands (test/typecheck/lint/build) that GitHub Actions workflows run. */
export function githubCiCommands(root: string, scripts: Scripts = {}): CiCommand[] {
  const dir = join(root, ".github", "workflows");
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  } catch {
    return [];
  }
  const out: CiCommand[] = [];
  const seen = new Set<string>();
  for (const f of files.sort()) {
    let doc: any;
    try {
      doc = parseYaml(readFileSync(join(dir, f), "utf8"));
    } catch {
      continue;
    }
    for (const [job, spec] of Object.entries<any>(doc?.jobs ?? {})) {
      for (const step of Array.isArray(spec?.steps) ? spec.steps : []) {
        if (typeof step?.run !== "string") continue;
        for (const command of commandsOf(step.run)) {
          const checks = [...checkClassesOf(command, scripts)];
          if (checks.length === 0 || seen.has(command)) continue;
          seen.add(command);
          out.push({ file: join(".github", "workflows", f), job, command, checks });
        }
      }
    }
  }
  return out;
}
