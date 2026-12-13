import { homedir } from "node:os";
import type { ApiCall, Session } from "../session/types.js";
import { CHECK_CLASSES, classifyCommand, isPartialTestRun } from "../verify/commands.js";
import { median, percentile, sum } from "../util/math.js";
import { isCodeEdit } from "../verify/repo.js";

/**
 * Relative price weights per token type, with base input = 1.
 * Cache writes blend the 5-minute (1.25x) and 1-hour (2x) rates. These give
 * cost *shares*; dollar figures are calibrated from the agent's own reported cost.
 */
export const WEIGHTS = { input: 1, cacheWrite: 1.6, cacheRead: 0.1, output: 5 } as const;

export const DEFAULT_THRESHOLDS = [100_000, 150_000, 200_000];
export const DEFAULT_CAPSULE_TOKENS = 2_000;

const TESTS_PASS = /\b(?:all )?tests? (?:now )?pass(?:es|ing)?\b|\bpassing tests\b/i;

export interface StatsReport {
  sessions: number;
  projects: number;
  apiCalls: number;
  costUSD: number | null;
  tokens: { input: number; cacheWrite: number; cacheRead: number; output: number };
  costShare: { input: number; cacheWrite: number; cacheRead: number; output: number };
  context: {
    baselineMedian: number;
    baselineShare: number;
    perCallMedian: number;
    perCallP90: number;
    perCallMax: number;
    callsPerSessionMedian: number;
    callsPerSessionP90: number;
  };
  checkpoint: Array<{ threshold: number; savedShare: number; costSavedShare: number; restarts: number; rereadTokens: number }>;
  exploration: {
    editingSessions: number;
    readsBeforeFirstEditMedian: number;
    readsBeforeFirstEditP90: number;
    shareOfToolOutputTokens: number;
  };
  reRamp: {
    tasks: number;
    multiSessionTasks: number;
    followUpSessions: number;
    followUpSpendBeforeFirstEditMedianUSD: number | null;
    followUpSpendBeforeFirstEditTotalUSD: number | null;
  };
  verification: {
    editingSessions: number;
    noChecks: number;
    checksOnlyBeforeLastEdit: number;
    checkedAfterLastEdit: number;
    lastCheckFailed: number;
    testsPassClaims: number;
    /** Claims with no test run after the last edit. */
    testsPassNoRunAfterEdit: number;
    /** Claims backed only by partial test runs (single files, filters). */
    testsPassPartialOnly: number;
    /** Claims where the test runs after the last edit failed or had unknown exit. */
    testsPassFailedOrUnknown: number;
    testsPassBacked: number;
  };
}

export interface StatsOptions {
  thresholds?: number[];
  capsuleTokens?: number;
  home?: string;
}

const effective = (c: ApiCall) =>
  c.usage.input * WEIGHTS.input + c.usage.cacheWrite * WEIGHTS.cacheWrite + c.usage.cacheRead * WEIGHTS.cacheRead + c.usage.output * WEIGHTS.output;

const firstEditIndex = (s: Session) => s.events.findIndex((e) => e.kind === "edit");

function lastIndex<T>(xs: T[], pred: (x: T) => boolean, end = xs.length): number {
  for (let i = Math.min(end, xs.length) - 1; i >= 0; i--) if (pred(xs[i] as T)) return i;
  return -1;
}

const isRead = (e: Session["events"][number]) => e.kind === "read" || (e.kind === "command" && classifyCommand(e.cmd) === "read");

const outputTokens = (e: Session["events"][number]) => ("outputTokens" in e ? e.outputTokens : 0);

/**
 * Replays each session as if it had been checkpointed and restarted whenever
 * its context passed `threshold`, and charges everything a restart costs:
 * - one extra call at full context, for the agent writing the capsule;
 * - the capsule itself in the new session;
 * - re-reading, once, every file read before the restart and touched again after it;
 * - a cold prompt cache: the restarted context is written to the cache again.
 * Calls then grow by the same increments as the real session. Token and cost
 * savings differ because cached context is cheap to re-send and dear to rebuild.
 * It can't capture quality changes from a restart, so it is an estimate.
 */
export function simulateCheckpoint(sessions: Session[], threshold: number, capsuleTokens: number) {
  let actualTokens = 0;
  let simTokens = 0;
  let actualCost = 0;
  let simCost = 0;
  let restarts = 0;
  let rereadTokens = 0;
  for (const s of sessions) {
    const calls = s.calls;
    if (calls.length === 0) continue;
    const base = calls[0]!.context;
    // Files read (with their size) and touched, by call index.
    const reads = new Map<number, Array<{ file: string; tokens: number }>>();
    const touches: Array<{ call: number; file: string }> = [];
    for (const e of s.events) {
      const files = "files" in e ? e.files : [];
      for (const f of files) {
        touches.push({ call: e.call, file: f });
        if (e.kind === "read")
          (reads.get(e.call) ?? reads.set(e.call, []).get(e.call)!).push({ file: f, tokens: Math.round(e.outputTokens / Math.max(files.length, 1)) });
      }
    }
    let cur = base;
    let segmentReads = new Map<string, number>();
    for (let i = 0; i < calls.length; i++) {
      const c = calls[i]!;
      const prev = i > 0 ? calls[i - 1]!.context : base;
      const grow = i > 0 ? Math.max(c.context - prev, 0) : 0;
      actualTokens += c.context;
      actualCost += effective(c);
      for (const r of reads.get(i) ?? []) segmentReads.set(r.file, r.tokens);
      if (i > 0) cur += grow;
      let fresh = i === 0 ? c.context : grow;
      if (cur > threshold) {
        // The save turn: one more call at full context, writing ~capsuleTokens/2 of output.
        simTokens += cur;
        simCost += (cur - grow) * WEIGHTS.cacheRead + grow * WEIGHTS.cacheWrite + (capsuleTokens / 2) * WEIGHTS.output;
        const later = new Set(touches.filter((t) => t.call > i).map((t) => t.file));
        const reread = [...segmentReads].filter(([f]) => later.has(f)).reduce((n, [, t]) => n + t, 0);
        rereadTokens += reread;
        cur = base + capsuleTokens + reread;
        fresh = cur; // cold cache: the whole restarted context is written again
        segmentReads = new Map();
        restarts++;
      }
      simTokens += cur;
      simCost += (cur - fresh) * WEIGHTS.cacheRead + fresh * WEIGHTS.cacheWrite + c.usage.output * WEIGHTS.output;
    }
  }
  return {
    savedShare: actualTokens ? 1 - simTokens / actualTokens : 0,
    costSavedShare: actualCost ? 1 - simCost / actualCost : 0,
    restarts,
    rereadTokens,
  };
}

export function computeStats(all: Session[], opts: StatsOptions = {}): StatsReport {
  const sessions = all.filter((s) => s.calls.length > 0);
  const home = opts.home ?? homedir();
  const calls = sessions.flatMap((s) => s.calls);

  const tokens = {
    input: sum(calls.map((c) => c.usage.input)),
    cacheWrite: sum(calls.map((c) => c.usage.cacheWrite)),
    cacheRead: sum(calls.map((c) => c.usage.cacheRead)),
    output: sum(calls.map((c) => c.usage.output)),
  };
  const weighted = {
    input: tokens.input * WEIGHTS.input,
    cacheWrite: tokens.cacheWrite * WEIGHTS.cacheWrite,
    cacheRead: tokens.cacheRead * WEIGHTS.cacheRead,
    output: tokens.output * WEIGHTS.output,
  };
  const weightedTotal = sum(Object.values(weighted)) || 1;

  // Dollar calibration from sessions that report their own cost.
  const priced = sessions.filter((s) => s.costUSD !== null);
  const pricedCost = sum(priced.map((s) => s.costUSD ?? 0));
  const pricedEff = sum(priced.flatMap((s) => s.calls.map(effective)));
  const usdPerEff = pricedCost > 0 && pricedEff > 0 ? pricedCost / pricedEff : null;

  // Context.
  const firstCtx = sessions.map((s) => s.calls[0]?.context ?? 0);
  const baseline = median(firstCtx);
  const allCtx = calls.map((c) => c.context);
  const perSession = sessions.map((s) => s.calls.length);

  // Exploration before the first edit.
  const editing = sessions.filter((s) => firstEditIndex(s) >= 0);
  const readsBefore = editing.map((s) => s.events.slice(0, firstEditIndex(s)).filter(isRead).length);
  const preEditOut = sum(
    editing.flatMap((s) =>
      s.events
        .slice(0, firstEditIndex(s))
        .filter((e) => e.kind !== "edit")
        .map(outputTokens),
    ),
  );
  const allOut = sum(sessions.flatMap((s) => s.events.map(outputTokens)));

  // Re-ramp: several sessions on the same project + branch.
  const groups = new Map<string, Session[]>();
  for (const s of editing) {
    if (!s.branch || !s.cwd || s.cwd === home) continue;
    const k = `${s.cwd}\u0000${s.branch}`;
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  const followUps: Session[] = [];
  for (const g of groups.values()) {
    g.sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? ""));
    followUps.push(...g.slice(1));
  }
  const preEditUSD = followUps.map((s) => {
    const fe = s.events[firstEditIndex(s)];
    const before = s.calls.slice(0, fe ? fe.call : 0);
    return usdPerEff === null ? 0 : sum(before.map(effective)) * usdPerEff;
  });

  // Verification gap.
  let noChecks = 0;
  let stale = 0;
  let fresh = 0;
  let freshFailed = 0;
  for (const s of editing) {
    const lastEdit = lastIndex(s.events, (e) => isCodeEdit(e));
    const checks = s.events.map((e, i) => ({ e, i })).filter(({ e }) => e.kind === "command" && CHECK_CLASSES.has(classifyCommand(e.cmd)));
    if (checks.length === 0) noChecks++;
    else {
      const after = checks.filter(({ i }) => i > lastEdit);
      if (after.length === 0) stale++;
      else {
        fresh++;
        const last = after[after.length - 1]?.e;
        if (last?.kind === "command" && last.exit !== 0) freshFailed++;
      }
    }
  }

  // "Tests pass" claims without a passing, full test run after the last edit.
  const claims = { total: 0, noRun: 0, partial: 0, failed: 0, backed: 0 };
  for (const s of sessions) {
    s.turns.forEach((turn, ti) => {
      if (!TESTS_PASS.test(turn.finalText)) return;
      claims.total++;
      const end = s.turns[ti + 1]?.startEvent ?? s.events.length;
      const lastEdit = lastIndex(s.events, (e) => isCodeEdit(e), end);
      const runs = s.events.slice(lastEdit + 1, end).filter((e) => e.kind === "command" && classifyCommand(e.cmd) === "test");
      const full = runs.filter((e) => e.kind === "command" && !isPartialTestRun(e.cmd));
      if (runs.length === 0) claims.noRun++;
      else if (full.some((e) => e.kind === "command" && e.exit === 0)) claims.backed++;
      else if (full.length === 0 && runs.some((e) => e.kind === "command" && e.exit === 0)) claims.partial++;
      else claims.failed++;
    });
  }

  const thresholds = opts.thresholds ?? DEFAULT_THRESHOLDS;
  const capsuleTokens = opts.capsuleTokens ?? DEFAULT_CAPSULE_TOKENS;

  return {
    sessions: sessions.length,
    projects: new Set(sessions.map((s) => s.cwd)).size,
    apiCalls: calls.length,
    costUSD: priced.length ? pricedCost : null,
    tokens,
    costShare: {
      input: weighted.input / weightedTotal,
      cacheWrite: weighted.cacheWrite / weightedTotal,
      cacheRead: weighted.cacheRead / weightedTotal,
      output: weighted.output / weightedTotal,
    },
    context: {
      baselineMedian: baseline,
      baselineShare: sum(allCtx) ? sum(allCtx.map((c) => Math.min(baseline, c))) / sum(allCtx) : 0,
      perCallMedian: median(allCtx),
      perCallP90: percentile(allCtx, 0.9),
      perCallMax: allCtx.length ? Math.max(...allCtx) : 0,
      callsPerSessionMedian: median(perSession),
      callsPerSessionP90: percentile(perSession, 0.9),
    },
    checkpoint: thresholds.map((threshold) => ({
      threshold,
      ...simulateCheckpoint(sessions, threshold, capsuleTokens),
    })),
    exploration: {
      editingSessions: editing.length,
      readsBeforeFirstEditMedian: median(readsBefore),
      readsBeforeFirstEditP90: percentile(readsBefore, 0.9),
      shareOfToolOutputTokens: allOut ? preEditOut / allOut : 0,
    },
    reRamp: {
      tasks: groups.size,
      multiSessionTasks: [...groups.values()].filter((g) => g.length > 1).length,
      followUpSessions: followUps.length,
      followUpSpendBeforeFirstEditMedianUSD: usdPerEff === null ? null : median(preEditUSD),
      followUpSpendBeforeFirstEditTotalUSD: usdPerEff === null ? null : sum(preEditUSD),
    },
    verification: {
      editingSessions: editing.length,
      noChecks,
      checksOnlyBeforeLastEdit: stale,
      checkedAfterLastEdit: fresh,
      lastCheckFailed: freshFailed,
      testsPassClaims: claims.total,
      testsPassNoRunAfterEdit: claims.noRun,
      testsPassPartialOnly: claims.partial,
      testsPassFailedOrUnknown: claims.failed,
      testsPassBacked: claims.backed,
    },
  };
}
