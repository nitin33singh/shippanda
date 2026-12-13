import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Diagnostic, lintCapsule } from "../format/lint.js";
import { changedFiles, defaultBase } from "../gate/changes.js";
import { auditFindings, runAudit } from "../gate/audit.js";
import { type GateResult, runGate } from "../gate/gate.js";
import { findCapsule } from "../memory/capsuleFile.js";
import type { Session } from "../session/types.js";
import type { VerifyReport } from "../verify/engine.js";
import type { ProjectInfo } from "../project/project.js";
import { verifyProject } from "../verify/sessions.js";
import { type CapsuleInfo, drift, readCapsuleInfo, renderReceipt } from "./receipt.js";
import { diffState, type StoredReview, storedReview } from "./reviewResult.js";

export interface Handoff {
  base: string;
  shortBase: string;
  changed: string[];
  capsulePath: string | null;
  capsule: CapsuleInfo | null;
  capsuleLint: Diagnostic[];
  report: VerifyReport;
  sessions: number;
  gate: GateResult;
  drift: string[] | null;
  /** The independent review on record, and whether it covers this exact diff. */
  review: { review: StoredReview; current: boolean } | null;
  diffHash: string;
  receipt: string;
}

/** Everything a reviewer (or a merge gate) needs, from local evidence. */
export async function buildHandoff(
  project: ProjectInfo,
  sessions: Session[],
  opts: { base?: string; noTools?: boolean; warnOnly?: boolean; audit?: boolean } = {},
): Promise<Handoff> {
  const base = opts.base ?? defaultBase(project.root);
  const shortBase = /^[0-9a-f]{40}$/.test(base) ? base.slice(0, 7) : base;
  const changed = changedFiles(project.root, base);
  const capsulePath = findCapsule(project.root, project.branch);
  const capsule = readCapsuleInfo(project.root, capsulePath);
  let capsuleLint: Diagnostic[] = [];
  if (capsulePath) {
    try {
      capsuleLint = lintCapsule(readFileSync(join(project.root, capsulePath), "utf8"));
    } catch {
      /* unreadable: readCapsuleInfo already returned null */
    }
  }
  const report = verifyProject(sessions, project, { capsulePath });
  const gate = await runGate({
    root: project.root,
    files: changed,
    base,
    config: { ...project.config.gate, ...(opts.warnOnly ? { warnOnly: true } : {}) },
    ignored: project.ignored,
    noTools: opts.noTools,
  });
  if (opts.audit) {
    const { advisories, toolsRun } = await runAudit(project.root);
    gate.findings.push(...auditFindings(advisories));
    gate.toolsRun.push(...toolsRun);
  }
  // Tests linked to an acceptance criterion are part of the task, not drift.
  if (capsule) for (const c of report.criteria) for (const t of c.criterion.tests) capsule.scope.add(t.file);
  const drifted = capsule ? drift(changed, capsule, project.ignored) : null;
  const { hash: diffHash } = diffState(project.root, base);
  const review = storedReview(project.root, diffHash);
  const receipt = renderReceipt({ branch: project.branch, base: shortBase, changed, capsule, report, sessions: sessions.length, gate, drift: drifted, review });
  return { base, shortBase, changed, capsulePath, capsule, capsuleLint, report, sessions: sessions.length, gate, drift: drifted, review, diffHash, receipt };
}
