import type { ProjectInfo } from "../project/project.js";
import { changedFiles, defaultBase } from "../gate/changes.js";
import { runGate } from "../gate/gate.js";
import { gateEvidence } from "../gate/render.js";
import { currentReviewEvidence } from "../handoff/reviewResult.js";

export const onSkip = (f: string, e: Error) => process.stderr.write(`skipped ${f}: ${e.message}\n`);

/** Quality, security and reuse evidence from a full gate run on the branch's changes. */
export async function fullGateEvidence(project: ProjectInfo): Promise<string[]> {
  const base = defaultBase(project.root);
  const r = await runGate({ root: project.root, files: changedFiles(project.root, base), base, config: project.config.gate, ignored: project.ignored });
  return [...gateEvidence(r, { duplicatesChecked: project.config.gate.duplicates !== "off" }), ...currentReviewEvidence(project.root, base)];
}
