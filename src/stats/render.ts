import type { StatsReport } from "./compute.js";

const pct = (x: number) => `${Math.round(x * 100)}%`;
const usd = (x: number | null) => (x === null ? "n/a" : `$${x.toFixed(2)}`);

export function fmtTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}k`;
  return String(Math.round(n));
}

const row = (label: string, value: string) => `  ${label.padEnd(44)}${value}`;

const signed = (share: number) => (share >= 0 ? `−${pct(share)}` : `+${pct(-share)}`);

export function renderStats(r: StatsReport): string {
  if (r.sessions === 0) return "No Claude Code sessions found.\n";
  const v = r.verification;
  const out: string[] = [];
  out.push(
    `ShipPanda stats · ${r.sessions} sessions · ${r.projects} projects · ${r.apiCalls} API calls · ${usd(r.costUSD)}`,
    "",
    "WHERE YOUR SPEND GOES (approx., by token type)",
    row("Cache reads (context re-read on each call)", pct(r.costShare.cacheRead)),
    row("Cache writes", pct(r.costShare.cacheWrite)),
    row("Output", pct(r.costShare.output)),
    row("Uncached input", pct(r.costShare.input)),
    "",
    "CONTEXT CARRIED PER CALL",
    row(
      "Baseline (first call: system, tools, rules)",
      `${fmtTokens(r.context.baselineMedian)} tokens · ${pct(r.context.baselineShare)} of all context`,
    ),
    row(
      "Context per call",
      `median ${fmtTokens(r.context.perCallMedian)} · p90 ${fmtTokens(r.context.perCallP90)} · max ${fmtTokens(r.context.perCallMax)}`,
    ),
    row("Calls per session", `median ${r.context.callsPerSessionMedian} · p90 ${r.context.callsPerSessionP90}`),
    "",
    "CHECKPOINT & RESTART (replay estimate: counts the save, re-reads and a cold cache)",
    ...r.checkpoint.map((c) =>
      row(
        `Restart at ${fmtTokens(c.threshold)}`,
        `${signed(c.savedShare)} context tokens · ${signed(c.costSavedShare)} cost · ${c.restarts} restarts`,
      ),
    ),
    "",
    "RE-RAMP ACROSS SESSIONS",
    row(
      "Tasks (project + branch) with >1 session",
      `${r.reRamp.multiSessionTasks} of ${r.reRamp.tasks} · ${r.reRamp.followUpSessions} follow-up sessions`,
    ),
    row(
      "Spend before first edit (follow-ups)",
      `median ${usd(r.reRamp.followUpSpendBeforeFirstEditMedianUSD)} · total ${usd(r.reRamp.followUpSpendBeforeFirstEditTotalUSD)}`,
    ),
    "",
    "EXPLORATION BEFORE FIRST EDIT",
    row(
      "Read calls",
      `median ${r.exploration.readsBeforeFirstEditMedian} · p90 ${r.exploration.readsBeforeFirstEditP90} · ${pct(r.exploration.shareOfToolOutputTokens)} of tool-output tokens`,
    ),
    "",
    `VERIFICATION GAP (${v.editingSessions} sessions that edited code)`,
    row("No test / build / lint / typecheck at all", String(v.noChecks)),
    row("Checks only before the last edit", String(v.checksOnlyBeforeLastEdit)),
    row("Checked after the last edit", `${v.checkedAfterLastEdit} (${v.lastCheckFailed} with a failing last check)`),
    `  "Tests pass" claims: ${v.testsPassClaims}`,
    row("    full passing run after the last edit", String(v.testsPassBacked)),
    row("    no test run after the last edit", String(v.testsPassNoRunAfterEdit)),
    row("    only partial runs (one file / filter)", String(v.testsPassPartialOnly)),
    row("    failing or unknown result", String(v.testsPassFailedOrUnknown)),
    "",
    "Estimates from local logs with heuristic detection. Nothing left your machine.",
  );
  return out.join("\n") + "\n";
}
