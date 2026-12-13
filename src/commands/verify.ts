import { readFile, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { branchSessions, loadSessions, verifyProject } from "../verify/sessions.js";
import { replaceEvidence } from "../format/evidence.js";
import { type ProjectInfo, projectInfo } from "../project/project.js";
import { evidenceLines, renderVerify } from "../verify/render.js";
import { ciCommands } from "../verify/ci.js";
import type { VerifyReport } from "../verify/engine.js";
import { planRerun, rerunSession, runRerun, tagRerun } from "../verify/rerun.js";
import type { Session } from "../session/types.js";
import { onSkip, fullGateEvidence } from "./shared.js";

export async function cmdVerify(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: "string" },
      session: { type: "string" },
      capsule: { type: "string" },
      "fail-on": { type: "string" },
      json: { type: "boolean" },
      "no-ci": { type: "boolean" },
      since: { type: "string" },
      rerun: { type: "boolean" },
      "rerun-timeout": { type: "string" },
    },
  });
  const project = projectInfo(process.cwd());
  for (const e of project.configErrors) process.stderr.write(`.shippanda.json: ${e}\n`);
  const since = values.since ?? new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
  const sessions = branchSessions(await loadSessions({ dir: values.dir, since: values.session ? undefined : since, onSkip }), project, values.session);
  if (sessions.length === 0) {
    process.stderr.write(
      `No agent sessions found for ${project.root}${project.branch ? ` on branch ${project.branch}` : ""}.\n` +
        "Run this inside the repo the agent worked in, or pick one with --session <id-prefix>.\n",
    );
    process.exitCode = 1;
    return;
  }
  const capsulePath = values.capsule ? relative(project.root, resolve(values.capsule)) : undefined;
  let report = verifyProject(sessions, project, { noCi: values["no-ci"], capsulePath });
  if (values.rerun)
    report = await withRerun(report, sessions, project, { noCi: values["no-ci"], capsulePath, timeoutMin: values["rerun-timeout"], quiet: values.json });

  if (values.capsule) {
    const text = await readFile(values.capsule, "utf8");
    await writeFile(values.capsule, replaceEvidence(text, [...evidenceLines(report), ...(await fullGateEvidence(project))]));
  }
  const { claimSource: _omit, ...publicReport } = report;
  process.stdout.write(values.json ? `${JSON.stringify(publicReport, null, 2)}\n` : renderVerify(report, project));
  if (values.capsule && !values.json) process.stdout.write(`Evidence written to ${values.capsule}\n`);
  const failOn = values["fail-on"];
  if (failOn === "contradicted" && report.summary.contradicted > 0) process.exitCode = 1;
  if (failOn === "unverified" && report.summary.contradicted + report.summary.unverified > 0) process.exitCode = 1;
}

/** Runs the repo's own commands for checks the log can't prove, and judges again with those results. */
async function withRerun(
  report: VerifyReport,
  sessions: Session[],
  project: ProjectInfo,
  opts: { noCi?: boolean; capsulePath?: string; timeoutMin?: string; quiet?: boolean },
): Promise<VerifyReport> {
  const ci = opts.noCi ? [] : ciCommands(project.root, project.scripts, project.config.ci);
  const steps = planRerun(report, project, ci);
  if (steps.length === 0) {
    if (!opts.quiet)
      process.stderr.write("Nothing to re-run: every check a claim or CI depends on is already settled, or the repo defines no command for it.\n");
    return report;
  }
  const minutes = Number(opts.timeoutMin ?? 10);
  const results = await runRerun(steps, project.root, {
    timeoutMs: (Number.isFinite(minutes) && minutes > 0 ? minutes : 10) * 60_000,
    onStep: (s) => !opts.quiet && process.stderr.write(`Re-running ${s.checks.join(" + ")}: ${s.cmd}\n`),
  });
  if (!opts.quiet)
    for (const r of results)
      process.stderr.write(`  ${r.timedOut ? "timed out" : r.exit === 0 ? "exit 0" : `exit ${r.exit}`} after ${Math.round(r.ms / 1000)}s\n`);
  const again = verifyProject([...sessions, rerunSession(results, project.root)], project, {
    noCi: opts.noCi,
    capsulePath: opts.capsulePath,
    claimText: report.claimSource,
  });
  return tagRerun(again, results);
}
