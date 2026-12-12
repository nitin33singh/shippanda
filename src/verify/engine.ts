import type { Session } from "../session/types.js";
import type { CiCommand } from "./ci.js";
import { extractClaims, type CheckClaim } from "./claims.js";
import { type Criterion, outputBlames, runCovers } from "./criteria.js";
import { CHECK_CLASSES, type CommandClass, hasPipefail, segmentsOf, unwrap } from "./commands.js";
import { outputSignal } from "./output.js";
import type { Scripts } from "./project.js";
import { eventInRepo, isCodeEdit } from "./repo.js";
import { CHECK_ORDER, type CheckClass, checkClassesOf, checkCommandCount, isPartialTest } from "./scripts.js";

export type Status = "verified" | "unverified" | "contradicted";
export type RunResult = "pass" | "fail" | "unknown";

export interface CheckRun {
  cmd: string;
  t: number | null;
  result: RunResult;
  /** Why the result is unknown, when it is. */
  note: string | null;
  partial: boolean;
}

export type CheckState = "verified" | "failed" | "stale" | "partial" | "unknown" | "not-run";

export interface CheckVerdict {
  check: CheckClass;
  state: CheckState;
  detail: string;
  run: CheckRun | null;
}
export interface ClaimVerdict {
  claim: CheckClaim;
  status: Status;
  detail: string;
}
export interface CriterionVerdict {
  criterion: Criterion;
  status: Status;
  detail: string;
}
export interface CiVerdict {
  ci: CiCommand;
  status: Status;
  detail: string;
}

export interface VerifyReport {
  sessions: string[];
  lastChange: { t: number | null; source: "session" | "working tree" | null };
  checks: CheckVerdict[];
  claims: ClaimVerdict[];
  claimSource: string | null;
  ci: CiVerdict[];
  /** Acceptance criteria from the task capsule, each checked against its linked tests. */
  criteria: CriterionVerdict[];
  summary: Record<Status, number>;
}

export interface VerifyInput {
  sessions: Session[];
  scripts?: Scripts;
  ci?: CiCommand[];
  /** Latest mtime (ms) of changed code files in the working tree, if known. */
  workingTreeChange?: number | null;
  /** Acceptance criteria with their linked tests (see criteria.ts). */
  criteria?: Criterion[];
  /** Text to extract claims from; defaults to the last session's final message. */
  claimText?: string | null;
  /** Repository root: only events that touched this repo count. */
  root?: string;
  /** Paths inside the root that are separate checkouts (nested git worktrees). */
  exclude?: string[];
  /** Paths (relative to root) whose edits can't affect checks. Default: docs and capsules. */
  ignored?: (path: string) => boolean;
  /**
   * Names of other repos the sessions worked in. A claim that names one of them
   * (and not this repo) is about that repo, so it isn't checked here.
   */
  otherRepos?: string[];
}

const DELEGATING_TOOLS = new Set(["Task", "Agent"]);
/** Log timestamps are written when a command finishes; allow small clock skew vs. file mtimes. */
const SKEW_MS = 2000;

const ms = (t: string | null) => {
  const v = t ? Date.parse(t) : NaN;
  return Number.isNaN(v) ? null : v;
};

/** HH:MM:SS for today, "Mon D HH:MM:SS" otherwise. */
export function fmtTime(t: number | null, now = Date.now()): string {
  if (t === null) return "?";
  const d = new Date(t);
  const hm = d.toTimeString().slice(0, 8);
  return d.toDateString() === new Date(now).toDateString()
    ? hm
    : `${d.toLocaleString("en-US", { month: "short", day: "numeric" })} ${hm}`;
}

/** Decides pass/fail/unknown for one command, without trusting exit codes the check doesn't own. */
export function runResult(cmd: string, exit: number | null, output: string, scripts: Scripts, checks: number): {
  result: RunResult;
  note: string | null;
} {
  if (exit === null) return { result: "unknown", note: "interrupted or no exit code" };
  const signal = outputSignal(output);
  if (signal === "fail") return { result: "fail", note: null };

  const segs = segmentsOf(cmd);
  const isCheck = (i: number) => {
    const s = segs[i];
    return !!s && (CHECK_CLASSES.has(s.cls as CommandClass) || checkClassesOf(s.text, scripts).size > 0);
  };
  const firstCheck = segs.findIndex((_, i) => isCheck(i));
  // The exit code belongs to the check only if everything from the check to the end is chained with &&.
  let reliable = firstCheck >= 0;
  for (let j = Math.max(firstCheck, 0); j < segs.length - 1; j++) if (segs[j]?.sepAfter !== "&&") reliable = false;
  if (/^\s*(?:true|:)\s*$/.test(unwrap(segs[segs.length - 1]?.text ?? ""))) reliable = false;

  if (!reliable && !hasPipefail(cmd)) {
    if (signal === "pass") return { result: "pass", note: null };
    const piped = segs.some((s, i) => isCheck(i) && s.pipedOut);
    return { result: "unknown", note: piped ? "output was piped, so the exit code isn't the check's" : "exit code belongs to a later command" };
  }
  if (exit === 0) return { result: "pass", note: null };
  if (checks === 1) return { result: "fail", note: null };
  return { result: "unknown", note: `exit ${exit}, but the command ran several checks` };
}

export function verify(input: VerifyInput): VerifyReport {
  const scripts = input.scripts ?? {};
  const sessions = [...input.sessions].sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? ""));
  const root = input.root;
  const inRepo = (e: Session["events"][number]) => !root || eventInRepo(e, root, input.exclude);
  const events = sessions.flatMap((s) => s.events.filter(inRepo).map((e) => ({ e, t: ms(e.t) })));

  let lastEditIdx = -1;
  events.forEach(({ e }, i) => {
    if (isCodeEdit(e, root, input.ignored)) lastEditIdx = i;
  });
  const lastEditT = lastEditIdx >= 0 ? (events[lastEditIdx]?.t ?? null) : null;
  const wtc = input.workingTreeChange ?? null;
  const lastChange =
    wtc !== null && (lastEditT === null || wtc > lastEditT + SKEW_MS)
      ? { t: wtc, source: "working tree" as const }
      : { t: lastEditT, source: lastEditT === null ? null : ("session" as const) };

  // Every check run, with its classes and result.
  const runs: Array<{ idx: number; checks: Set<CheckClass>; run: CheckRun; tail: string }> = [];
  events.forEach(({ e, t }, idx) => {
    if (e.kind !== "command") return;
    const checks = checkClassesOf(e.cmd, scripts);
    if (checks.size === 0) return;
    const { result, note } = runResult(e.cmd, e.exit, e.outputTail, scripts, checkCommandCount(e.cmd, scripts));
    runs.push({ idx, checks, run: { cmd: e.cmd, t, result, note, partial: checks.has("test") && isPartialTest(e.cmd, scripts) }, tail: e.outputTail });
  });
  const delegatedAfter = (idx: number) =>
    wtc === null && events.some(({ e }, i) => i > idx && e.kind === "tool" && DELEGATING_TOOLS.has(e.name));
  const fresh = (r: { idx: number; run: CheckRun }) =>
    r.idx > lastEditIdx && (wtc === null || r.run.t === null || r.run.t + SKEW_MS >= wtc);

  const checks: CheckVerdict[] = CHECK_ORDER.map((check) => {
    const all = runs.filter((r) => r.checks.has(check));
    if (all.length === 0) return { check, state: "not-run", detail: "never ran", run: null };
    const after = all.filter(fresh);
    if (after.length === 0) {
      const last = all[all.length - 1]!;
      return {
        check,
        state: "stale",
        detail: `last ran ${fmtTime(last.run.t)}, before the last code change (${fmtTime(lastChange.t)})`,
        run: last.run,
      };
    }
    const full = check === "test" ? after.filter((r) => !r.run.partial) : after;
    const pick = (full.length ? full : after)[(full.length ? full : after).length - 1]!;
    const sub = delegatedAfter(pick.idx) ? " · a subagent ran after this; its edits aren't tracked" : "";
    if (pick.run.result === "fail") return { check, state: "failed", detail: `failed at ${fmtTime(pick.run.t)}`, run: pick.run };
    if (full.length === 0) {
      return { check, state: "partial", detail: `only partial runs after the last change (${fmtTime(pick.run.t)})`, run: pick.run };
    }
    if (pick.run.result === "unknown" || sub) {
      return { check, state: "unknown", detail: `ran ${fmtTime(pick.run.t)}; result unknown: ${pick.run.note ?? "subagent"}${sub}`, run: pick.run };
    }
    return { check, state: "verified", detail: `passed at ${fmtTime(pick.run.t)}, after the last change`, run: pick.run };
  });
  const byCheck = new Map(checks.map((c) => [c.check, c]));

  // Claims come from the session with the latest activity in this repo.
  const lastActivity = (s: Session) => {
    const evs = s.events.filter(
      (e) => inRepo(e) && (isCodeEdit(e, root, input.ignored) || (e.kind === "command" && checkClassesOf(e.cmd, scripts).size > 0)),
    );
    return ms(evs[evs.length - 1]?.t ?? null) ?? 0;
  };
  const last = sessions.reduce<Session | undefined>((a, s) => (!a || lastActivity(s) >= lastActivity(a) ? s : a), undefined);
  const claimSource = input.claimText ?? last?.turns[last.turns.length - 1]?.finalText ?? null;
  const here = root ? root.split("/").pop()!.toLowerCase() : null;
  const others = (input.otherRepos ?? []).map((n) => n.toLowerCase()).filter((n) => n.length >= 3 && n !== here);
  const mentions = (text: string, name: string) =>
    new RegExp(`(?:^|[^\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^\\w-])`, "i").test(text);
  const aboutOtherRepo = (text: string) =>
    others.some((n) => mentions(text, n)) && !(here && mentions(text, here));
  const claims: ClaimVerdict[] = extractClaims(claimSource ?? "", aboutOtherRepo).map((claim) => {
    const v = byCheck.get(claim.check)!;
    switch (v.state) {
      case "verified":
        return { claim, status: "verified", detail: v.detail };
      case "failed":
        return { claim, status: "contradicted", detail: v.detail };
      case "stale":
        return { claim, status: "contradicted", detail: `stale: ${v.detail}` };
      case "not-run":
        return { claim, status: "unverified", detail: `no ${claim.check} run found in the session log` };
      default:
        return { claim, status: "unverified", detail: v.detail };
    }
  });

  const norm = (c: string) => c.replace(/\s+/g, " ").trim();
  const ci: CiVerdict[] = (input.ci ?? []).map((c) => {
    const exact = runs.filter((r) => fresh(r) && norm(r.run.cmd) === norm(c.command) && r.run.result === "pass");
    if (exact.length) return { ci: c, status: "verified", detail: `same command passed at ${fmtTime(exact[exact.length - 1]!.run.t)}` };
    if (c.checks.length === 0) return { ci: c, status: "unverified", detail: "didn't run (and pass) after the last change" };
    const vs = c.checks.map((k) => byCheck.get(k)!);
    const failed = vs.find((v) => v.state === "failed");
    if (failed) return { ci: c, status: "contradicted", detail: `${failed.check} ${failed.detail}` };
    if (vs.every((v) => v.state === "verified")) {
      return { ci: c, status: "verified", detail: vs.map((v) => `${v.check} ${v.detail}`).join("; ") };
    }
    const gaps = vs.filter((v) => v.state !== "verified").map((v) => `${v.check}: ${v.state === "not-run" ? "not run" : v.detail}`);
    return { ci: c, status: "unverified", detail: gaps.join("; ") };
  });

  const testRuns = runs.filter((r) => r.checks.has("test"));
  const criteria: CriterionVerdict[] = (input.criteria ?? []).map((criterion) => {
    const v = (status: Status, detail: string) => ({ criterion, status, detail });
    if (criterion.tests.length === 0) {
      return v("unverified", `no test mentions ${criterion.id}; name one after it, e.g. it("${criterion.id}: …")`);
    }
    const first = criterion.tests[0]!;
    const where = `${first.file}:${first.line}${criterion.tests.length > 1 ? ` (+${criterion.tests.length - 1})` : ""}`;
    const covering = testRuns.filter((r) => !r.run.partial || criterion.tests.some((t) => runCovers(r.run.cmd, t, criterion.id)));
    const after = covering.filter(fresh);
    if (after.length === 0) {
      const last = covering[covering.length - 1];
      if (last) return v("unverified", `its test (${where}) last ran ${fmtTime(last.run.t)}, before the last code change`);
      return sessions.length
        ? v("unverified", `its test (${where}) didn't run in the session log`)
        : v("unverified", `linked to its test (${where}); no agent session shows it ran`);
    }
    const pick = after[after.length - 1]!;
    if (pick.run.result === "fail") {
      return outputBlames(pick.tail, criterion)
        ? v("contradicted", `its test (${where}) failed at ${fmtTime(pick.run.t)}`)
        : v("unverified", `the test run at ${fmtTime(pick.run.t)} failed; can't tell whether ${criterion.id}'s test (${where}) passed`);
    }
    if (pick.run.result === "unknown") return v("unverified", `its test (${where}) ran ${fmtTime(pick.run.t)}; result unknown: ${pick.run.note ?? "no exit code"}`);
    if (delegatedAfter(pick.idx)) return v("unverified", `its test (${where}) passed at ${fmtTime(pick.run.t)}, but a subagent ran after it`);
    return v("verified", `its test (${where}) passed at ${fmtTime(pick.run.t)}${pick.run.partial ? " (targeted run)" : ""}, after the last change`);
  });

  const summary: Record<Status, number> = { verified: 0, unverified: 0, contradicted: 0 };
  for (const x of [...claims, ...ci, ...criteria]) summary[x.status]++;

  return { sessions: sessions.map((s) => s.id), lastChange, checks, claims, claimSource, ci, criteria, summary };
}
