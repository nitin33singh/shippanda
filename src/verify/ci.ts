/**
 * The check commands a project's CI runs, so verify can tell whether the agent
 * ran the same checks after its last change. Reads GitHub Actions, GitLab CI,
 * CircleCI, Bitbucket Pipelines, Azure Pipelines, Buildkite, Drone, Woodpecker
 * and Jenkinsfiles, plus `ci` commands from `.shippanda.json`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { Scripts } from "../project/project.js";
import { type CheckClass, checkClassesOf } from "./scripts.js";

export interface CiCommand {
  file: string;
  job: string;
  command: string;
  /** Check classes the command covers; empty for a `.shippanda.json` command ShipPanda can't classify. */
  checks: CheckClass[];
}

/** Commands from a script block, joining `\` line continuations and skipping comments. */
function commandsOf(run: string): string[] {
  const joined = run.replace(/\s*\\\n\s*/g, " ");
  return joined
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

/** YAML keys that hold shell commands, across CI systems. */
const SCRIPT_KEYS = new Set(["run", "script", "scripts", "before_script", "after_script", "command", "commands", "bash", "sh"]);
/** Keys whose children are named jobs, so the job name can be reported. */
const JOB_CONTAINERS = new Set(["jobs", "pipelines", "default", "branches", "pull-requests", "custom", "tags"]);

function jobOf(path: string[]): string {
  for (let i = 1; i < path.length; i++) {
    const p = path[i] ?? "";
    if (JOB_CONTAINERS.has(path[i - 1] ?? "") && !/^\d+$/.test(p)) return p;
  }
  return path.find((p) => !/^\d+$/.test(p)) ?? "";
}

function walk(node: unknown, path: string[], emit: (cmd: string, job: string) => void) {
  if (Array.isArray(node)) {
    node.forEach((n, i) => walk(n, [...path, String(i)], emit));
    return;
  }
  if (!node || typeof node !== "object") return;
  for (const [k, v] of Object.entries(node)) {
    if (SCRIPT_KEYS.has(k)) {
      if (typeof v === "string") {
        for (const c of commandsOf(v)) emit(c, jobOf(path));
        continue;
      }
      if (Array.isArray(v)) for (const s of v) if (typeof s === "string") for (const c of commandsOf(s)) emit(c, jobOf(path));
    }
    walk(v, [...path, k], emit);
  }
}

const CI_DIRS = [".github/workflows", ".woodpecker"];
const CI_FILES = [
  ".gitlab-ci.yml",
  ".circleci/config.yml",
  "bitbucket-pipelines.yml",
  "azure-pipelines.yml",
  ".buildkite/pipeline.yml",
  ".drone.yml",
  ".woodpecker.yml",
];

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function yamlFiles(root: string): string[] {
  const out: string[] = [];
  for (const d of CI_DIRS) {
    try {
      for (const f of readdirSync(join(root, d))
        .filter((f) => /\.ya?ml$/.test(f))
        .sort())
        out.push(join(d, f));
    } catch {
      /* no such dir */
    }
  }
  for (const f of CI_FILES) if (readOrNull(join(root, f)) !== null) out.push(f);
  return out;
}

/** `sh 'cmd'`, `sh "cmd"`, `sh '''…'''` and `sh(script: '…')` steps in a Jenkinsfile. */
export function jenkinsCommands(text: string): string[] {
  const out: string[] = [];
  const rx = /\b(?:sh|bat)\s*\(?\s*(?:script\s*:\s*)?(?:'''([\s\S]*?)'''|"""([\s\S]*?)"""|'([^'\n]*)'|"([^"\n]*)")/g;
  for (const m of text.matchAll(rx)) out.push(...commandsOf(m[1] ?? m[2] ?? m[3] ?? m[4] ?? ""));
  return out;
}

/** Check commands (test/typecheck/lint/build) that the project's CI runs. */
export function ciCommands(root: string, scripts: Scripts = {}, extra: string[] = []): CiCommand[] {
  const out: CiCommand[] = [];
  const seen = new Set<string>();
  const add = (file: string, job: string, command: string, keepUnclassified = false) => {
    const checks = [...checkClassesOf(command, scripts)];
    if ((checks.length === 0 && !keepUnclassified) || seen.has(command)) return;
    seen.add(command);
    out.push({ file, job, command, checks });
  };
  for (const f of yamlFiles(root)) {
    let doc: unknown;
    try {
      doc = parseYaml(readFileSync(join(root, f), "utf8"));
    } catch {
      continue;
    }
    walk(doc, [], (cmd, job) => add(f, job, cmd));
  }
  const jenkins = readOrNull(join(root, "Jenkinsfile"));
  if (jenkins) for (const c of jenkinsCommands(jenkins)) add("Jenkinsfile", "", c);
  for (const c of extra) add(".shippanda.json", "ci", c, true);
  return out;
}
