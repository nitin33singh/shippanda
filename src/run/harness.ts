/**
 * `shippanda run`: works on a task with a coding agent until ShipPanda's own
 * checks say it's done, within a hard budget.
 *
 * Each attempt is a fresh, small session that starts from the task capsule
 * (never from the previous transcript). After each one, ShipPanda judges the
 * result itself: it re-runs the project's checks, verifies the agent's claims
 * and runs the quality gate. Anything still failing goes into the next
 * attempt's prompt. Crashes and usage limits restart from the capsule too.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { defaultClaudeDir, listClaudeSessionFiles, readClaudeSession } from "../adapters/claude-code.js";
import { createCapsule } from "../commands/capsule.js";
import { changedFiles, defaultBase } from "../gate/changes.js";
import { runGate } from "../gate/gate.js";
import { gateEvidence } from "../gate/render.js";
import { cacheDir } from "../gate/repoIndex.js";
import { findCapsule } from "../memory/capsuleFile.js";
import { loadCapsule } from "../memory/load.js";
import { saveCapsule } from "../memory/save.js";
import type { ProjectInfo } from "../project/project.js";
import type { Session } from "../session/types.js";
import { redact } from "../util/redact.js";
import { ciCommands } from "../verify/ci.js";
import type { VerifyReport } from "../verify/engine.js";
import { planFullRerun, rerunSession, runRerun } from "../verify/rerun.js";
import { verifyProject } from "../verify/sessions.js";
import { type AgentRun, type AgentTokens, type Outcome, runAgent } from "./agent.js";

export interface RunOptions {
  task: string;
  /** Hard limit in dollars for the whole run. */
  budgetUsd: number;
  attempts: number;
  agent: string[];
  model?: string;
  permissionMode?: string;
  extraArgs?: string[];
  attemptTimeoutMs: number;
  checkTimeoutMs: number;
  /** Minutes to wait after a usage limit before trying again; 0 = stop. */
  waitOnLimitMin: number;
  /** Where the agent writes its session logs (default ~/.claude/projects). */
  claudeDir?: string;
  signal?: AbortSignal;
  log?: (line: string) => void;
  /** For tests: skip real waiting. */
  sleep?: (ms: number) => Promise<void>;
}

export interface Assessment {
  done: boolean;
  /** What still fails, one line each, for the next attempt's prompt. */
  problems: string[];
  report: VerifyReport;
  gate: string[];
}

export interface AttemptRecord {
  n: number;
  sessionId: string;
  outcome: Outcome;
  /** Reported cost, or the attempt's whole cap when the agent stopped without reporting one. */
  costUsd: number;
  costKnown: boolean;
  tokens: AgentTokens | null;
  ms: number;
  problems: string[];
}

export interface RunResult {
  done: boolean;
  /** Why the run stopped. */
  reason: "done" | "attempts" | "budget" | "limit" | "aborted";
  capsule: string;
  spentUsd: number;
  attempts: AttemptRecord[];
  recordPath: string | null;
}

const MIN_ATTEMPT_USD = 0.05;
const MAX_PROBLEMS = 12;

/** The share of the remaining budget one attempt may use: half while more attempts remain, so a crash can't take it all. */
export function attemptCap(remaining: number, attemptsLeft: number): number {
  return attemptsLeft > 1 ? remaining / 2 : remaining;
}

/** True when ShipPanda's hooks (settings or plugin) will load the capsule into each session by themselves. */
export function hooksInstalled(root: string): boolean {
  const files = [join(homedir(), ".claude", "settings.json"), join(root, ".claude", "settings.json"), join(root, ".claude", "settings.local.json")];
  for (const f of files) {
    try {
      const text = readFileSync(f, "utf8");
      if (text.includes("hook session-start")) return true;
      const plugins = JSON.parse(text)?.enabledPlugins;
      if (plugins && Object.entries(plugins).some(([k, v]) => k.startsWith("shippanda@") && v === true)) return true;
    } catch {
      /* missing or invalid: not installed there */
    }
  }
  return false;
}

const WORKING_RULES = [
  "How to work:",
  "- Keep the capsule's Intent, Next and Decisions current as you go: if this session stops, the next one starts from it.",
  "- Reuse the functions and libraries listed in the capsule's Context before writing new code.",
  "- When you're done, run the project's checks after your last edit (tests, typecheck, lint, build, as the project has them), without piping them through head or tail.",
  "- ShipPanda re-runs the checks itself afterwards. The task is done only when they pass.",
];

export function buildPrompt(o: { task: string; capsule: string; capsuleText: string | null; previous: AttemptRecord | null }): string {
  const parts: string[] = [];
  if (!o.previous) {
    parts.push(o.task, "", `The task capsule is ${o.capsule}.`);
  } else {
    const why =
      o.previous.outcome === "finished" || o.previous.outcome === "turns"
        ? "finished, and ShipPanda checked the result"
        : o.previous.outcome === "budget"
          ? "ran out of its share of the budget"
          : o.previous.outcome === "limit"
            ? "hit a usage limit"
            : o.previous.outcome === "timeout"
              ? "ran out of time"
              : "stopped unexpectedly";
    parts.push(`Continue this task: ${o.task}`, "", `The previous session ${why}. Still to do:`);
    for (const p of o.previous.problems) parts.push(`- ${p}`);
    if (o.previous.problems.length === 0) parts.push("- finish the task; nothing was verified yet");
    parts.push("", `The task capsule is ${o.capsule}. Fix these first, then finish.`);
  }
  parts.push("", ...WORKING_RULES);
  if (o.capsuleText) parts.push("", "The capsule:", "", o.capsuleText);
  return parts.join("\n");
}

/** Judges the work the way `ship` would, but re-running the checks itself instead of trusting the agent. */
export async function assess(project: ProjectInfo, sessions: Session[], opts: { checkTimeoutMs: number; log?: (l: string) => void }): Promise<Assessment> {
  const ci = ciCommands(project.root, project.scripts, project.config.ci);
  const first = verifyProject(sessions, project);
  const steps = planFullRerun(first, project, ci);
  let report = first;
  if (steps.length) {
    const results = await runRerun(steps, project.root, {
      timeoutMs: opts.checkTimeoutMs,
      onStep: (s) => opts.log?.(`  ShipPanda runs ${s.checks.join(" + ")}: ${s.cmd}`),
    });
    report = verifyProject([...sessions, rerunSession(results, project.root)], project);
  }
  const problems: string[] = [];
  for (const c of report.checks) {
    if (c.state === "not-run" || c.state === "verified") continue;
    problems.push(`${c.check}: ${c.state === "failed" ? "fails" : c.state} (${c.detail})`);
  }
  for (const c of report.claims) if (c.status === "contradicted") problems.push(`claim "${c.claim.text.slice(0, 80)}" is contradicted: ${c.detail}`);
  for (const c of report.criteria) if (c.status === "contradicted") problems.push(`${c.criterion.id}: ${c.detail}`);
  const base = defaultBase(project.root);
  const gate = await runGate({
    root: project.root,
    files: changedFiles(project.root, base),
    base,
    config: project.config.gate,
    ignored: project.ignored,
    noTools: false,
  });
  for (const f of gate.findings) if (f.level === "fail") problems.push(`${f.file}:${f.line} ${f.check}: ${f.message}`);
  return {
    done: problems.length === 0,
    problems: problems.slice(0, MAX_PROBLEMS).map((p) => redact(p)),
    report,
    gate: gateEvidence(gate, { duplicatesChecked: project.config.gate.duplicates !== "off" }),
  };
}

async function sessionLog(claudeDir: string, id: string): Promise<Session | null> {
  try {
    const file = (await listClaudeSessionFiles(claudeDir)).find((f) => basename(f) === `${id}.jsonl`);
    return file ? await readClaudeSession(file) : null;
  } catch {
    return null;
  }
}

function writeRecord(project: ProjectInfo, record: object): string | null {
  try {
    const dir = join(cacheDir(project.root), "runs");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
    return path;
  } catch {
    return null;
  }
}

export async function runTask(project: ProjectInfo, o: RunOptions): Promise<RunResult> {
  const log = o.log ?? (() => {});
  const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const claudeDir = o.claudeDir ?? defaultClaudeDir();
  const capsule = findCapsule(project.root, project.branch) ?? (await createCapsule(project, o.task));
  const injectCapsule = !hooksInstalled(project.root);
  const attempts: AttemptRecord[] = [];
  const sessions: Session[] = [];
  let spent = 0;
  let reason: RunResult["reason"] = "attempts";

  for (let n = 1; n <= o.attempts; n++) {
    if (o.signal?.aborted) {
      reason = "aborted";
      break;
    }
    const remaining = o.budgetUsd - spent;
    if (remaining < MIN_ATTEMPT_USD) {
      reason = "budget";
      break;
    }
    const cap = attemptCap(remaining, o.attempts - n + 1);
    const sessionId = randomUUID();
    const capsuleText = injectCapsule ? (loadCapsule(project.root, capsule)?.text ?? null) : null;
    const prompt = buildPrompt({ task: o.task, capsule, capsuleText, previous: attempts[attempts.length - 1] ?? null });
    log(`Attempt ${n}/${o.attempts}: a fresh session from the capsule, up to $${cap.toFixed(2)}…`);
    const run: AgentRun = await runAgent({
      command: o.agent,
      prompt,
      cwd: project.root,
      sessionId,
      maxBudgetUsd: cap,
      model: o.model,
      permissionMode: o.permissionMode,
      extraArgs: o.extraArgs,
      timeoutMs: o.attemptTimeoutMs,
      signal: o.signal,
    });
    const costKnown = run.costUsd !== null;
    const cost = run.costUsd ?? cap;
    spent += cost;
    const s = await sessionLog(claudeDir, sessionId);
    if (s) sessions.push(s);
    log(
      `  ${describe(run.outcome)} · ${costKnown ? `$${cost.toFixed(2)}` : `cost not reported, counted as $${cost.toFixed(2)}`} · ${Math.round(run.ms / 1000)}s`,
    );

    if (run.outcome === "aborted") {
      attempts.push({ n, sessionId, outcome: run.outcome, costUsd: cost, costKnown, tokens: run.tokens, ms: run.ms, problems: [] });
      reason = "aborted";
      break;
    }
    log("  Checking the result…");
    const a = await assess(project, sessions, { checkTimeoutMs: o.checkTimeoutMs, log });
    try {
      saveCapsule(project, capsule, sessions, a.report, a.gate);
    } catch {
      /* the capsule is a bonus here; the run goes on */
    }
    attempts.push({ n, sessionId, outcome: run.outcome, costUsd: cost, costKnown, tokens: run.tokens, ms: run.ms, problems: a.problems });
    if (a.done) {
      log("  ✔ All checks pass.");
      reason = "done";
      break;
    }
    log(`  ${a.problems.length} problem(s) left:`);
    for (const p of a.problems.slice(0, 5)) log(`   - ${p}`);
    if (run.outcome === "limit") {
      if (o.waitOnLimitMin <= 0 || n === o.attempts) {
        reason = "limit";
        break;
      }
      log(`  Usage limit: waiting ${o.waitOnLimitMin} min before the next attempt…`);
      await sleep(o.waitOnLimitMin * 60_000);
    }
  }

  // Both ran out together: the budget is what to raise.
  if (reason === "attempts" && o.budgetUsd - spent < MIN_ATTEMPT_USD) reason = "budget";
  const done = reason === "done";
  const record = {
    task: o.task,
    capsule,
    done,
    reason,
    budgetUsd: o.budgetUsd,
    spentUsd: Number(spent.toFixed(4)),
    attempts,
  };
  const recordPath = writeRecord(project, record);
  return { done, reason, capsule, spentUsd: spent, attempts, recordPath };
}

function describe(o: Outcome): string {
  return {
    finished: "the agent finished",
    turns: "the agent hit its turn limit",
    budget: "the agent reached its budget share",
    limit: "usage limit reached",
    crashed: "the agent stopped unexpectedly",
    timeout: "the attempt ran out of time",
    aborted: "stopped by you",
  }[o];
}
