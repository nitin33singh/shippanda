/**
 * Optional: when the agent stops, run the user's reviewer command on the diff
 * (once per diff, only above a size threshold) and hand high-severity findings
 * back to the agent. Never runs without onStop and a command, and never runs a
 * command from the repo's own files that the user hasn't approved.
 */
import { defaultBase } from "../gate/changes.js";
import { buildHandoff } from "../handoff/build.js";
import { reviewBrief, reviewDiff } from "../handoff/review.js";
import { diffState, parseReview, reviewLine, runReviewerSync, storedReview, storeReview } from "../handoff/reviewResult.js";
import type { ProjectInfo } from "../project/project.js";
import { resolveReviewer } from "../project/trust.js";

const DEFAULT_MIN_LINES = 20;
const TIMEOUT_MS = 5 * 60_000;

export async function reviewOnStop(project: ProjectInfo): Promise<string | null> {
  const cfg = resolveReviewer(project.root, project.config.review);
  if (!cfg?.onStop || !cfg.trusted) return null;
  const base = defaultBase(project.root);
  const { hash, changedLines } = diffState(project.root, base);
  if (changedLines < (cfg.minChangedLines ?? DEFAULT_MIN_LINES)) return null;
  if (storedReview(project.root, hash)?.current) return null; // already reviewed this exact diff
  const h = await buildHandoff(project, [], { base, noTools: true });
  const { diff, truncated } = reviewDiff(project.root, base, 1500);
  const r = runReviewerSync(cfg.command, reviewBrief({ capsule: h.capsule, receipt: h.receipt, diff, truncated }), project.root, TIMEOUT_MS);
  if (r.code !== 0) return null; // a broken reviewer never blocks the agent
  const findings = parseReview(r.output);
  storeReview(project.root, { diffHash: hash, at: new Date().toISOString(), command: cfg.command, findings });
  const high = findings.filter((f) => f.severity === "high");
  if (high.length === 0) return null;
  return [
    "ShipPanda: an independent review of your change found problems to fix before you finish:",
    ...high.slice(0, 10).map((f) => `- ${reviewLine(f)}`),
    "Fix them (or explain in your final message why one doesn't apply), then run the checks again.",
  ].join("\n");
}
