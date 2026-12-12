import { parse as parseYaml } from "yaml";

/** Parsed Capsule v1 document. See SPEC.md. */

export interface Criterion {
  id: string;
  text: string;
  line: number;
}
export interface Ref {
  path: string;
  symbol: string | null;
  lines: [number, number] | null;
  hash: string;
  summary: string;
  line: number;
}
export interface Dep {
  name: string;
  range: string;
  note: string;
  line: number;
}
export interface Cmd {
  kind: string;
  command: string;
  line: number;
}
export interface Decision {
  id: string;
  text: string;
  line: number;
}
export type EvidenceStatus = "verified" | "unverified" | "contradicted" | "drift";
export interface Evidence {
  subject: string;
  status: EvidenceStatus;
  detail: string;
  line: number;
}
export interface Section {
  name: string;
  line: number;
  body: Array<{ text: string; line: number }>;
}

export interface Capsule {
  frontMatter: Record<string, unknown> | null;
  frontMatterError: string | null;
  sections: Section[];
  criteria: Criterion[];
  refs: Ref[];
  deps: Dep[];
  cmds: Cmd[];
  decisions: Decision[];
  evidence: Evidence[];
  /** Context lines that matched no known item grammar. */
  unknownContext: Array<{ text: string; line: number }>;
}

export const KNOWN_SECTIONS = ["Intent", "Next", "Context", "Decisions", "Evidence", "Sessions"] as const;

const STATUS: Record<string, EvidenceStatus> = {
  "✅": "verified",
  "⚠️": "unverified",
  "⚠": "unverified",
  "❌": "contradicted",
  "🔍": "drift",
};

const DASH = String.raw`\s+(?:—|--|-)\s+`;
const CRITERION = /^-\s+\[([A-Za-z][\w.-]*)\]\s+(.+)$/;
const REF = new RegExp(
  String.raw`^-\s+ref\s+([^\s#:@]+)(?:#([^\s@]+)|:L(\d+)-L(\d+))?@([0-9a-f]{8})(?:${DASH}(.*))?$`,
);
const DEP = new RegExp(String.raw`^-\s+dep\s+(@?[^\s@]+)@(\S+)(?:${DASH}(.*))?$`);
const CMD = /^-\s+cmd\s+([a-z][\w-]*):\s+(.+)$/;
const DECISION = /^-\s+(D\d+)\s+(.+)$/;
const EVIDENCE = /^-\s+(\S+)\s+(✅|⚠️|⚠|❌|🔍)\s*(.*)$/u;

export function parseCapsule(text: string): Capsule {
  const lines = text.split(/\r?\n/);
  const cap: Capsule = {
    frontMatter: null,
    frontMatterError: null,
    sections: [],
    criteria: [],
    refs: [],
    deps: [],
    cmds: [],
    decisions: [],
    evidence: [],
    unknownContext: [],
  };

  let i = 0;
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, k) => k > 0 && l.trim() === "---");
    if (end < 0) {
      cap.frontMatterError = "front matter is not closed with ---";
      i = lines.length;
    } else {
      try {
        const fm = parseYaml(lines.slice(1, end).join("\n"));
        if (fm && typeof fm === "object" && !Array.isArray(fm)) cap.frontMatter = fm as Record<string, unknown>;
        else cap.frontMatterError = "front matter must be a YAML mapping";
      } catch (e) {
        cap.frontMatterError = `front matter is not valid YAML: ${(e as Error).message.split("\n")[0]}`;
      }
      i = end + 1;
    }
  } else {
    cap.frontMatterError = "missing front matter (the file must start with ---)";
  }

  let current: Section | null = null;
  let inFence = false;
  for (; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    const line = i + 1;
    if (/^\s*```/.test(raw)) inFence = !inFence;
    if (inFence) continue;
    const h = /^##\s+(.+?)\s*$/.exec(raw);
    if (h) {
      current = { name: h[1] ?? "", line, body: [] };
      cap.sections.push(current);
      continue;
    }
    if (current && raw.trim()) current.body.push({ text: raw.trim(), line });
  }

  for (const s of cap.sections) {
    for (const { text: t, line } of s.body) {
      if (s.name === "Intent") {
        const m = CRITERION.exec(t);
        if (m) cap.criteria.push({ id: m[1] ?? "", text: m[2] ?? "", line });
      } else if (s.name === "Context") {
        let m: RegExpExecArray | null;
        if ((m = REF.exec(t))) {
          cap.refs.push({
            path: m[1] ?? "",
            symbol: m[2] ?? null,
            lines: m[3] && m[4] ? [Number(m[3]), Number(m[4])] : null,
            hash: m[5] ?? "",
            summary: (m[6] ?? "").trim(),
            line,
          });
        } else if ((m = DEP.exec(t))) {
          cap.deps.push({ name: m[1] ?? "", range: m[2] ?? "", note: (m[3] ?? "").trim(), line });
        } else if ((m = CMD.exec(t))) {
          cap.cmds.push({ kind: m[1] ?? "", command: (m[2] ?? "").trim(), line });
        } else if (t.startsWith("-")) {
          if (!/^-\s+\(.*\)$/.test(t)) cap.unknownContext.push({ text: t, line }); // "- (nothing yet)" placeholders are fine
        }
      } else if (s.name === "Decisions") {
        const m = DECISION.exec(t);
        if (m) cap.decisions.push({ id: m[1] ?? "", text: m[2] ?? "", line });
      } else if (s.name === "Evidence") {
        const m = EVIDENCE.exec(t);
        if (m) cap.evidence.push({ subject: m[1] ?? "", status: STATUS[m[2] ?? ""] ?? "unverified", detail: (m[3] ?? "").trim(), line });
      }
    }
  }
  return cap;
}

/** Rough token estimate (chars / 4) of what `load` would inject. */
export function estimateLoadTokens(text: string, cap: Capsule): number {
  const lines = text.split(/\r?\n/);
  const pick = new Set(["Intent", "Context", "Evidence"]);
  let chars = 0;
  for (const s of cap.sections) {
    if (!pick.has(s.name)) continue;
    for (const b of s.body) chars += (lines[b.line - 1] ?? "").length + 1;
  }
  return Math.ceil(chars / 4);
}
