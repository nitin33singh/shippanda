import { changedFiles, defaultBase } from "../gate/changes.js";
import { runGate } from "../gate/gate.js";
import { findCapsule } from "../memory/capsuleFile.js";
import type { Session } from "../session/types.js";
import type { ProjectInfo } from "../verify/project.js";
import { verifyProject } from "../verify/sessions.js";
import { type CapsuleInfo, drift, readCapsuleInfo, renderReceipt } from "./receipt.js";

export interface Handoff {
  base: string;
  shortBase: string;
  capsule: CapsuleInfo | null;
  receipt: string;
}

/** Everything a reviewer needs, from local evidence. */
export async function buildHandoff(project: ProjectInfo, sessions: Session[], opts: { base?: string; noTools?: boolean } = {}): Promise<Handoff> {
  const base = opts.base ?? defaultBase(project.root);
  const shortBase = /^[0-9a-f]{40}$/.test(base) ? base.slice(0, 7) : base;
  const changed = changedFiles(project.root, base);
  const capsule = readCapsuleInfo(project.root, findCapsule(project.root, project.branch));
  const report = sessions.length ? verifyProject(sessions, project) : null;
  const gate = await runGate({ root: project.root, files: changed, base, config: project.config.gate, ignored: project.ignored, noTools: opts.noTools });
  const receipt = renderReceipt({
    branch: project.branch,
    base: shortBase,
    changed,
    capsule,
    report,
    gate,
    drift: capsule ? drift(changed, capsule, project.ignored) : null,
  });
  return { base, shortBase, capsule, receipt };
}
