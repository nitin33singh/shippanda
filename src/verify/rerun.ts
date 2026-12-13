/**
 * Re-run mode: when the session log can't prove a check (it never ran, ran
 * before the last edit, ran partly, or its result is unknown), ShipPanda runs
 * the project's own command for it now and judges the result like any other
 * run. Commands come only from the repo's own config (CI files, package
 * scripts, task runners, `.shippanda.json`), never from the agent's log.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Session } from "../session/types.js";
import type { CiCommand } from "./ci.js";
import { type CheckState, type VerifyReport, fmtTime } from "./engine.js";
import type { ProjectInfo } from "../project/project.js";
import { CHECK_ORDER, type CheckClass, checkClassesOf, classOfTaskName, customKey } from "./scripts.js";

export interface RerunStep {
  cmd: string;
  checks: CheckClass[];
  source: "ci" | "script" | "config";
}

export interface RerunResult extends RerunStep {
  exit: number | null;
  timedOut: boolean;
  t: string;
  ms: number;
  outputTail: string;
}

/** States the log can't settle; a failure after the last edit is already settled. */
const UNSETTLED: CheckState[] = ["stale", "partial", "unknown", "not-run"];
const TAIL = 4000;

/** The package manager this repo uses, from its lockfile. */
function packageManager(root: string): string {
  if (existsSync(join(root, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(root, "yarn.lock"))) return "yarn";
  if (existsSync(join(root, "bun.lockb")) || existsSync(join(root, "bun.lock"))) return "bun";
  return "npm";
}

/** A repo-defined command for one check class, best first: CI, then project tasks, then `.shippanda.json`. */
function commandFor(check: CheckClass, project: ProjectInfo, ci: CiCommand[]): RerunStep | null {
  const scripts = project.scripts;
  // CI commands that run in a plain shell (no CI-only variables), fewest extra checks first.
  const fromCi = ci
    .filter((c) => c.checks.includes(check) && !/\$\{\{|\$[A-Z_]{2,}|^\s*docker\b/.test(c.command))
    .sort((a, b) => a.checks.length - b.checks.length || a.command.length - b.command.length)[0];
  if (fromCi) return { cmd: fromCi.command, checks: [...checkClassesOf(fromCi.command, scripts)].filter(isCheck), source: "ci" };

  const pm = packageManager(project.root);
  const tasks: Array<[string, (name: string) => string]> = [
    ["", (n) => (n === "test" ? `${pm} test` : `${pm} run ${n}`)],
    ["make:", (n) => `make ${n}`],
    ["just:", (n) => `just ${n}`],
    ["task:", (n) => `task ${n}`],
    ["composer:", (n) => `composer run-script ${n}`],
  ];
  for (const [prefix, cmd] of tasks) {
    const names = Object.keys(scripts)
      .filter((k) => (prefix ? k.startsWith(prefix) : !/^(make|just|task|composer|deno|pdm|poe|hatch|shippanda):/.test(k)))
      .map((k) => (prefix ? k.slice(prefix.length) : k))
      .filter((n) => classOfTaskName(n) === check)
      .sort((a, b) => a.length - b.length);
    if (names[0]) {
      const c = cmd(names[0]);
      return { cmd: c, checks: [...checkClassesOf(c, scripts)].filter(isCheck), source: "script" };
    }
  }
  const custom = scripts[customKey(check)]?.split("\n").find((l) => l.trim());
  return custom ? { cmd: custom.trim(), checks: [check], source: "config" } : null;
}

const isCheck = (c: string): c is CheckClass => (CHECK_ORDER as string[]).includes(c);

/** What to re-run: unsettled checks that a claim, a CI command or an acceptance criterion depends on. */
export function planRerun(report: VerifyReport, project: ProjectInfo, ci: CiCommand[]): RerunStep[] {
  const wanted = new Set<CheckClass>();
  for (const c of report.claims) if (c.status !== "verified") wanted.add(c.claim.check as CheckClass);
  for (const c of report.ci) if (c.status !== "verified") c.ci.checks.forEach((k) => wanted.add(k));
  if (report.criteria.some((c) => c.status === "unverified" && c.criterion.tests.length > 0)) wanted.add("test");
  const unsettled = new Set(report.checks.filter((c) => UNSETTLED.includes(c.state)).map((c) => c.check));
  return stepsFor(
    CHECK_ORDER.filter((c) => wanted.has(c) && unsettled.has(c)),
    project,
    ci,
  );
}

/** One command per check, in CHECK_ORDER, skipping checks an earlier command already covers. */
function stepsFor(checks: CheckClass[], project: ProjectInfo, ci: CiCommand[]): RerunStep[] {
  const steps: RerunStep[] = [];
  const covered = new Set<CheckClass>();
  for (const check of checks) {
    if (covered.has(check)) continue;
    const step = commandFor(check, project, ci);
    if (!step) continue;
    if (!step.checks.includes(check)) step.checks.push(check);
    step.checks.forEach((k) => covered.add(k));
    if (!steps.some((s) => s.cmd === step.cmd)) steps.push(step);
  }
  return steps;
}

/**
 * Makes a failing step inside a pipeline fail the command, where the shell
 * supports it. Tested in a subshell first: in shells without it (dash), a
 * failed `set` would end the whole command before it ran.
 */
const PIPEFAIL = "if (set -o pipefail) 2>/dev/null; then set -o pipefail; fi; ";

function runShell(cmd: string, cwd: string, timeoutMs: number): Promise<{ exit: number | null; timedOut: boolean; tail: string }> {
  return new Promise((resolve) => {
    let tail = "";
    let timedOut = false;
    const keep = (d: Buffer) => {
      tail = (tail + d.toString()).slice(-TAIL);
    };
    const child = spawn("sh", ["-c", `${PIPEFAIL}${cmd}`], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, CI: process.env.CI ?? "1", NO_COLOR: "1", FORCE_COLOR: "0" },
      detached: true,
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutMs);
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ exit: null, timedOut, tail });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exit: timedOut ? null : code, timedOut, tail });
    });
  });
}

/** Runs the steps one at a time (test suites often can't share ports or databases). */
export async function runRerun(steps: RerunStep[], root: string, opts: { timeoutMs?: number; onStep?: (s: RerunStep) => void } = {}): Promise<RerunResult[]> {
  const out: RerunResult[] = [];
  for (const s of steps) {
    opts.onStep?.(s);
    const start = Date.now();
    const r = await runShell(s.cmd, root, opts.timeoutMs ?? 600_000);
    out.push({ ...s, exit: r.exit, timedOut: r.timedOut, t: new Date().toISOString(), ms: Date.now() - start, outputTail: r.tail });
  }
  return out;
}

/** The re-runs as one extra session, after all others, so the normal verdict rules judge them. */
export function rerunSession(results: RerunResult[], root: string): Session {
  const t0 = results[0]?.t ?? new Date().toISOString();
  return {
    agent: "shippanda",
    id: "re-run",
    path: "",
    cwd: root,
    cwds: [root],
    branch: null,
    branches: [],
    // Sorts after every agent session, so its runs count as the latest evidence.
    startedAt: "9999-12-31T23:59:59.999Z",
    endedAt: results[results.length - 1]?.t ?? t0,
    costUSD: null,
    calls: [],
    events: results.map((r) => ({ kind: "command" as const, t: r.t, cwd: root, call: 0, cmd: r.cmd, exit: r.exit, outputTokens: 0, outputTail: r.outputTail })),
    turns: [],
  };
}

/** Marks verdicts that rest on a re-run, so nobody mistakes them for the agent's own evidence. */
export function tagRerun(report: VerifyReport, results: RerunResult[]): VerifyReport {
  const times = results.map((r) => fmtTime(Date.parse(r.t)));
  const tag = (d: string) => (times.some((t) => d.includes(t)) && !d.includes("re-run") ? `${d} (re-run by ShipPanda)` : d);
  return {
    ...report,
    checks: report.checks.map((c) => ({ ...c, detail: tag(c.detail) })),
    claims: report.claims.map((c) => ({ ...c, detail: tag(c.detail) })),
    ci: report.ci.map((c) => ({ ...c, detail: tag(c.detail) })),
    criteria: report.criteria.map((c) => ({ ...c, detail: tag(c.detail) })),
  };
}

/**
 * Every check the project has a command for and that isn't proven after the
 * last change, whether or not anyone claimed it. Used by `shippanda run`, which
 * decides "done" itself instead of trusting the agent's summary.
 */
export function planFullRerun(report: VerifyReport, project: ProjectInfo, ci: CiCommand[]): RerunStep[] {
  const verified = new Set(report.checks.filter((c) => c.state === "verified").map((c) => c.check));
  return stepsFor(
    CHECK_ORDER.filter((c) => !verified.has(c)),
    project,
    ci,
  );
}
