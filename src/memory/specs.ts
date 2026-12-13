/**
 * Spec readers: turn an existing spec into the capsule's acceptance criteria,
 * so `verify` and `ship` check the code against what the spec asked for.
 * - Spec Kit: specs/<feature>/spec.md: FR-xxx, SC-xxx, and acceptance scenarios (US<n>.<k>)
 * - OpenSpec: openspec/changes/<change>/specs/<area>/spec.md: requirements and scenarios (R<n>.S<k>)
 * - Kiro: .kiro/specs/<feature>/requirements.md: EARS "… SHALL …" lines (R<n>.<k>), best effort
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { estimateLoadTokens, parseCapsule } from "../format/capsule.js";
import { replaceSection, sectionLines } from "./capsuleFile.js";

export type SpecKind = "spec-kit" | "openspec" | "kiro";

export interface SpecCriterion {
  id: string;
  text: string;
}

export interface Spec {
  kind: SpecKind;
  /** Spec file(s), relative to the repo root. */
  files: string[];
  title: string | null;
  criteria: SpecCriterion[];
}

const MAX_TEXT = 200;
const clean = (s: string) => {
  const t = s.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
  if (t.length <= MAX_TEXT) return t;
  const cut = t.slice(0, MAX_TEXT);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), MAX_TEXT - 30))}…`;
};
const read = (p: string) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
};
const dirs = (p: string) => {
  try {
    return readdirSync(p).filter((d) => statSync(join(p, d)).isDirectory());
  } catch {
    return [];
  }
};
const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !/^\d+$/.test(w));

/** Picks the folder for this branch: exact match, then shared words; a lone folder wins by default. */
function pickFolder(names: string[], branch: string | null): string | null {
  if (names.length === 0) return null;
  if (branch) {
    const b = branch.toLowerCase();
    const exact = names.find((n) => b === n.toLowerCase() || b.endsWith(`/${n.toLowerCase()}`));
    if (exact) return exact;
    const bw = new Set(words(branch));
    const scored = names.map((n) => ({ n, s: words(n).filter((w) => bw.has(w)).length })).sort((x, y) => y.s - x.s);
    if (scored[0]!.s > 0 && (scored.length === 1 || scored[0]!.s > scored[1]!.s)) return scored[0]!.n;
  }
  return names.length === 1 ? names[0]! : null;
}

// ---- Spec Kit ---------------------------------------------------------------

export function parseSpecKit(text: string): Pick<Spec, "title" | "criteria"> {
  const criteria: SpecCriterion[] = [];
  let story = 0;
  let scenario = 0;
  let inScenarios = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const us = /^###\s+User Story\s+(\d+)/i.exec(line);
    if (us) {
      story = Number(us[1]);
      scenario = 0;
      inScenarios = false;
      continue;
    }
    if (/^#{1,3}\s/.test(line)) inScenarios = false;
    if (/^\*\*Acceptance Scenarios\*\*/i.test(line)) {
      inScenarios = true;
      continue;
    }
    const req = /^-\s+\*\*((?:FR|SC|NFR)-\d+)\*\*:?\s*(.+)$/.exec(line);
    if (req) {
      criteria.push({ id: req[1]!, text: clean(req[2]!) });
      continue;
    }
    const sc = /^\d+\.\s+(.*\bGiven\b.+)$/i.exec(line);
    if (inScenarios && story > 0 && sc) criteria.push({ id: `US${story}.${++scenario}`, text: clean(sc[1]!) });
  }
  const title = /^#\s+Feature Specification:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? null;
  return { title, criteria: criteria.filter((c) => !/^\[.*\]$/.test(c.text)) };
}

function findSpecKit(root: string, branch: string | null): Spec | null {
  for (const base of ["specs", ".specify/specs"]) {
    const names = dirs(join(root, base)).filter((d) => existsSync(join(root, base, d, "spec.md")));
    if (names.length === 0) continue;
    // A spec names its branch in a "**Feature Branch**: `…`" line: trust that first.
    const byBranch = branch
      ? names.find((d) =>
          new RegExp(`\\*\\*Feature Branch\\*\\*:\\s*\`?${branch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\`?\\s*$`, "m").test(
            read(join(root, base, d, "spec.md")),
          ),
        )
      : undefined;
    const name = byBranch ?? pickFolder(names, branch);
    if (!name) continue;
    const file = join(base, name, "spec.md");
    return { kind: "spec-kit", files: [file], ...parseSpecKit(read(join(root, file))) };
  }
  return null;
}

// ---- OpenSpec ---------------------------------------------------------------

export function parseOpenSpec(texts: string[]): SpecCriterion[] {
  const out: SpecCriterion[] = [];
  let r = 0;
  for (const text of texts) {
    let requirement: string | null = null;
    let s = 0;
    let scenario: { name: string; parts: string[] } | null = null;
    const flush = () => {
      if (requirement && scenario)
        out.push({ id: `R${r}.S${s}`, text: clean(`${requirement}: ${scenario.name}${scenario.parts.length ? ` (${scenario.parts.join("; ")})` : ""}`) });
      scenario = null;
    };
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      const req = /^###\s+Requirement:\s*(.+)$/.exec(line);
      if (req) {
        flush();
        requirement = req[1]!.trim();
        r++;
        s = 0;
        continue;
      }
      const sc = /^####\s+Scenario:\s*(.+)$/.exec(line);
      if (sc && requirement) {
        flush();
        s++;
        scenario = { name: sc[1]!.trim(), parts: [] };
        continue;
      }
      if (/^#{1,3}\s/.test(line)) {
        flush();
        if (!/^###\s/.test(line)) requirement = null;
        continue;
      }
      const step = /^-\s+\*\*(WHEN|THEN|AND|GIVEN)\*\*\s+(.+)$/i.exec(line);
      if (step && scenario) (scenario as { parts: string[] }).parts.push(`${step[1]!.toUpperCase()} ${step[2]}`);
    }
    flush();
  }
  return out;
}

function findOpenSpec(root: string, branch: string | null): Spec | null {
  const changes = join(root, "openspec", "changes");
  const names = dirs(changes).filter((d) => d !== "archive" && existsSync(join(changes, d, "specs")));
  const name = pickFolder(names, branch);
  if (!name) return null;
  const files: string[] = [];
  const walk = (p: string, depth: number) => {
    for (const e of readdirSync(p, { withFileTypes: true })) {
      if (e.isDirectory() && depth < 4) walk(join(p, e.name), depth + 1);
      else if (e.isFile() && e.name === "spec.md") files.push(relative(root, join(p, e.name)));
    }
  };
  walk(join(changes, name, "specs"), 0);
  files.sort();
  const title = /^#\s+(.+)$/m.exec(read(join(changes, name, "proposal.md")))?.[1]?.trim() ?? name;
  return { kind: "openspec", files, title, criteria: parseOpenSpec(files.map((f) => read(join(root, f)))) };
}

// ---- Kiro (best effort: EARS lines under headings) --------------------------

export function parseKiro(text: string): SpecCriterion[] {
  const out: SpecCriterion[] = [];
  let r = 0;
  let k = 0;
  let headed = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (/^#{2,3}\s+(?!Introduction\b|Requirements\b|Glossary\b)/i.test(line) && !/^#{2,3}\s+Acceptance Criteria/i.test(line)) {
      r++;
      k = 0;
      headed = true;
      continue;
    }
    const ears = /^(?:\d+\.|[-*])?\s*((?:WHEN|IF|WHILE|WHERE|THE|AS SOON AS)\b.*\bSHALL\b.+)$/i.exec(line);
    if (ears) out.push({ id: `R${headed ? r : 1}.${++k}`, text: clean(ears[1]!) });
  }
  return out;
}

function findKiro(root: string, branch: string | null): Spec | null {
  const base = join(root, ".kiro", "specs");
  const names = dirs(base).filter((d) => existsSync(join(base, d, "requirements.md")));
  const name = pickFolder(names, branch);
  if (!name) return null;
  const file = join(".kiro", "specs", name, "requirements.md");
  return { kind: "kiro", files: [file], title: name, criteria: parseKiro(read(join(root, file))) };
}

/** The spec for this branch, from Spec Kit, OpenSpec or Kiro (in that order), or from `from`. */
export function findSpec(root: string, branch: string | null, from?: string): Spec | null {
  if (from) {
    const text = read(join(root, from));
    if (!text) return null;
    if (/^###\s+Requirement:/m.test(text)) return { kind: "openspec", files: [from], title: null, criteria: parseOpenSpec([text]) };
    if (/\*\*(?:FR|SC)-\d+\*\*|Acceptance Scenarios/.test(text)) return { kind: "spec-kit", files: [from], ...parseSpecKit(text) };
    return { kind: "kiro", files: [from], title: basename(dirname(from)), criteria: parseKiro(text) };
  }
  return findSpecKit(root, branch) ?? findOpenSpec(root, branch) ?? findKiro(root, branch);
}

/** Adds the spec's criteria to the capsule's Intent; criteria already there (by id) stay as they are. */
export function importCriteria(capsuleText: string, spec: Spec): { text: string; added: number } {
  const intent = sectionLines(capsuleText, "Intent").filter((l) => !/^(?:Goal:\s*|-\s+(?:\[[^\]]+\]\s+)?)\([^)]*\)$/.test(l.trim()));
  const have = new Set(intent.map((l) => /^-\s+\[([^\]]+)\]/.exec(l.trim())?.[1]).filter(Boolean));
  const fresh = spec.criteria.filter((c) => !have.has(c.id));
  const goal = intent.some((l) => /^Goal:/.test(l.trim())) ? [] : [`Goal: ${spec.title ?? "see the spec"} (from ${spec.files[0]}).`];
  const lines = [...goal, ...intent, ...fresh.map((c) => `- [${c.id}] ${c.text}`)];
  let text = replaceSection(capsuleText, "Intent", lines.length ? lines : ["Goal: (what this task is for, in a sentence or two)"]);
  // Make room for the criteria: a capsule's budget should fit its own intent.
  const need = Math.ceil((estimateLoadTokens(text, parseCapsule(text)) * 1.25) / 500) * 500;
  text = text.replace(/^budget:\s*(\d+)\s*$/m, (m, b) => (Number(b) < need ? `budget: ${need}` : m));
  return { text, added: fresh.length };
}
