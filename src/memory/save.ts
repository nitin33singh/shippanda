/**
 * Saving a capsule: ShipPanda fills the parts it can work out by rule
 * (Context, Evidence, Sessions). Intent, Next and Decisions are written by the
 * agent or a person; ShipPanda never copies prompts or transcripts into it.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { Session } from "../session/types.js";
import { redact } from "../util/redact.js";
import type { VerifyReport } from "../verify/engine.js";
import type { ProjectInfo } from "../project/project.js";
import { evidenceLines } from "../verify/render.js";
import { expand, isInside } from "../verify/repo.js";
import { checkClassesOf, CHECK_ORDER } from "../verify/scripts.js";
import { CAPSULE_DIR, replaceSection, sectionLines } from "./capsuleFile.js";
import { fileRef } from "./refs.js";

const MAX_REFS = 12;
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** Repo-relative files the sessions edited, most recent first. */
export function editedFiles(sessions: Session[], project: ProjectInfo): string[] {
  const root = real(project.root);
  const seen = new Map<string, number>();
  let n = 0;
  for (const s of sessions) {
    for (const e of s.events) {
      n++;
      if (e.kind !== "edit") continue;
      for (const f of e.files) {
        const abs = real(expand(f, e.cwd));
        if (!isInside(abs, root)) continue;
        const rel = relative(root, abs);
        if (!rel || rel.startsWith(CAPSULE_DIR) || project.ignored(rel) || !existsSync(abs)) continue;
        seen.set(rel, n);
      }
    }
  }
  return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([f]) => f);
}

/** The last command that ran each kind of check, e.g. `cmd test: npm test`. */
export function checkCommands(sessions: Session[], project: ProjectInfo): string[] {
  const last = new Map<string, string>();
  for (const s of sessions) {
    for (const e of s.events) {
      if (e.kind !== "command") continue;
      for (const c of checkClassesOf(e.cmd, project.scripts)) {
        const cmd = redact(e.cmd).replace(/\s+/g, " ").trim();
        if (cmd.length <= 160 && !cmd.includes("\n")) last.set(c, cmd);
      }
    }
  }
  return CHECK_ORDER.filter((c) => last.has(c)).map((c) => `- cmd ${c}: ${last.get(c)}`);
}

const shortId = (id: string) => id.replace(/^rollout-/, "").slice(0, 8);

export interface SaveResult {
  path: string;
  refs: number;
  evidence: number;
}

/**
 * Updates Context (file outlines with hashes, check commands; hand-written
 * items are kept), Evidence (from verify) and Sessions in the capsule at
 * `path` (relative to root).
 */
export function saveCapsule(project: ProjectInfo, path: string, sessions: Session[], report: VerifyReport | null, gate: string[] = []): SaveResult {
  const abs = join(project.root, path);
  let text = readFileSync(abs, "utf8");

  const files = editedFiles(sessions, project).slice(0, MAX_REFS);
  const auto = files
    .map((f) => fileRef(project.root, f))
    .filter((x): x is string => !!x)
    .map((r) => `- ${r}`);
  const cmds = checkCommands(sessions, project);
  const autoPaths = new Set(files);
  const autoKinds = new Set(cmds.map((c) => /^- cmd (\w+):/.exec(c)?.[1]));
  // Keep hand-written context; replace only what ShipPanda generates.
  const kept = sectionLines(text, "Context").filter((l) => {
    const ref = /^-\s+ref\s+([^#:@\s]+)@/.exec(l);
    if (ref && autoPaths.has(ref[1]!)) return false;
    const cmd = /^-\s+cmd\s+(\w+):/.exec(l);
    return !(cmd && autoKinds.has(cmd[1]));
  });
  text = replaceSection(text, "Context", [...kept, ...auto, ...cmds], "Decisions");

  const ev = [...(report ? evidenceLines(report) : []), ...gate];
  if (report || gate.length) text = replaceSection(text, "Evidence", ev.length ? ev : ["- (no evidence yet)"], "Sessions");

  const listed = sectionLines(text, "Sessions");
  const next = listed.length + 1;
  const add = sessions
    .filter((s) => !listed.some((l) => l.includes(shortId(s.id))))
    .map((s, i) => `- s${next + i} ${s.agent} ${shortId(s.id)} ${(s.startedAt ?? "").slice(0, 10)}`);
  if (add.length) text = replaceSection(text, "Sessions", [...listed, ...add]);

  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text.endsWith("\n") ? text : `${text}\n`);
  return { path, refs: auto.length, evidence: ev.length };
}

/** Rough token count of what loading the capsule costs. */
export const capsuleTokens = (text: string) => Math.ceil(text.length / 4);
