import { readClaudeSession } from "../adapters/claude-code.js";
import { ciCommands } from "../verify/ci.js";
import { verify, type VerifyReport } from "../verify/engine.js";
import { latestWorkingTreeChange, nestedWorktrees, otherRepoNames, projectInfo } from "../verify/project.js";

/** Input Claude Code sends to a Stop hook on stdin. */
export interface StopHookInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  stop_hook_active?: boolean;
  /** If the host sends the final message directly, it is used instead of reading the transcript. */
  last_assistant_message?: string;
}

export interface StopDecision {
  decision: "block";
  reason: string;
}

export interface StopOptions {
  /** Also block on CI checks that didn't run (or ran stale) after the last change. */
  strict?: boolean;
}

const LABEL = { test: "the tests", typecheck: "the typecheck", lint: "lint", build: "the build" } as const;

/** Turns a verify report into a reason to keep working, or null to let the agent stop. */
export function stopReason(r: VerifyReport, opts: StopOptions = {}): string | null {
  const problems: string[] = [];
  for (const c of r.claims.filter((x) => x.status === "contradicted")) {
    problems.push(`- You said "${c.claim.text}", but ${LABEL[c.claim.check]} ${c.detail.replace(/^stale: /, "")}.`);
  }
  for (const c of r.ci.filter((x) => x.status === "contradicted" || (opts.strict && x.status === "unverified"))) {
    problems.push(`- CI will run \`${c.ci.command}\`: ${c.detail}.`);
  }
  if (problems.length === 0) return null;
  return [
    "ShipPanda: your final message doesn't match what actually ran after your last code change.",
    ...problems,
    "Run the full checks now (not a single file, and don't pipe them into tail/head without pipefail), fix any failures, then report the real results.",
  ].join("\n");
}

/**
 * Stop hook: blocks the agent from finishing when it claims checks pass that
 * didn't (or ran before later edits). Never blocks twice in a row
 * (`stop_hook_active`), so it can't trap the agent in a loop.
 */
export async function runStopHook(input: StopHookInput, opts: StopOptions = {}): Promise<StopDecision | null> {
  if (input.stop_hook_active || !input.transcript_path) return null;
  const session = await readClaudeSession(input.transcript_path);
  if (!session) return null;
  const project = projectInfo(input.cwd ?? session.cwd ?? process.cwd());
  const report = verify({
    sessions: [session],
    scripts: project.scripts,
    ci: ciCommands(project.root, project.scripts, project.config.ci),
    workingTreeChange: latestWorkingTreeChange(project.root, undefined, project.ignored),
    claimText: input.last_assistant_message ?? null,
    root: project.root,
    ignored: project.ignored,
    exclude: nestedWorktrees(project.root),
    otherRepos: otherRepoNames(session.cwds, project.root),
  });
  const reason = stopReason(report, opts);
  return reason ? { decision: "block", reason } : null;
}
