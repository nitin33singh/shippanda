/**
 * The handoff to reviewers: one compact Markdown "receipt" with the task, what
 * was proven, what the gate found, and changes nobody asked for (drift).
 * A reviewer (human or AI) reads this plus the diff, not the transcript.
 */
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseCapsule } from "../format/capsule.js";
import type { Finding, GateResult } from "../gate/gate.js";
import { sectionLines } from "../memory/capsuleFile.js";
import { redact } from "../util/redact.js";
import type { Status, VerifyReport } from "../verify/engine.js";
import { reviewLine, type StoredReview } from "./reviewResult.js";

export const RECEIPT_MARKER = "<!-- shippanda-receipt -->";

export interface CapsuleInfo {
  path: string;
  task: string | null;
  intent: string[];
  next: string[];
  decisions: string[];
  /** Paths and names the capsule mentions (its scope). */
  scope: Set<string>;
}

export function readCapsuleInfo(root: string, path: string | null): CapsuleInfo | null {
  if (!path) return null;
  let text: string;
  try {
    text = readFileSync(join(root, path), "utf8");
  } catch {
    return null;
  }
  const cap = parseCapsule(text);
  const scope = new Set<string>(cap.refs.map((r) => r.path));
  const prose = [...sectionLines(text, "Intent"), ...sectionLines(text, "Next"), ...sectionLines(text, "Decisions")].join("\n");
  for (const m of prose.matchAll(/[\w./-]+\.[A-Za-z0-9]{1,8}\b|[\w-]+\/[\w./-]+/g)) scope.add(m[0].replace(/[.,;:)]+$/, ""));
  return {
    path,
    task: typeof cap.frontMatter?.task === "string" ? cap.frontMatter.task : null,
    intent: sectionLines(text, "Intent"),
    next: sectionLines(text, "Next"),
    decisions: sectionLines(text, "Decisions"),
    scope,
  };
}

/**
 * Changed files the capsule doesn't account for: not referenced, and not named
 * (by path, file name or folder) in its intent, next steps or decisions.
 */
export function drift(changed: string[], cap: CapsuleInfo, ignored: (p: string) => boolean): string[] {
  const named = [...cap.scope];
  return changed.filter((f) => {
    if (f === cap.path || f.startsWith(".capsule/") || ignored(f)) return false;
    if (cap.scope.has(f) || cap.scope.has(basename(f))) return false;
    return !named.some((s) => s.includes("/") && (f.startsWith(s.endsWith("/") ? s : `${s}/`) || f.endsWith(`/${s}`)));
  });
}

const ICON: Record<Status, string> = { verified: "✅", unverified: "⚠️", contradicted: "❌" };
const one = (s: string, n = 90) => {
  const t = redact(s).replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const MAX_ITEMS = 12;

function findingLine(f: Finding): string {
  const icon = f.level === "fail" ? "✖" : "⚠";
  const where = `\`${f.file}:${f.line}${f.endLine && f.endLine !== f.line ? `-${f.endLine}` : ""}\``;
  return `- ${icon} **${f.check}** ${where} ${one(f.message, 140)}${f.hint ? ` → ${one(f.hint, 80)}` : ""}`;
}

export interface ReceiptInput {
  branch: string | null;
  base: string;
  changed: string[];
  capsule: CapsuleInfo | null;
  report: VerifyReport | null;
  /** Agent sessions found for the branch; with none, only criteria links can be shown. */
  sessions?: number;
  gate: GateResult;
  drift: string[] | null;
  review?: { review: StoredReview; current: boolean } | null;
}

export function renderReceipt(r: ReceiptInput): string {
  const out: string[] = [RECEIPT_MARKER, "## 🐼 ShipPanda receipt", ""];
  const task = r.capsule?.task ? `**${one(r.capsule.task, 120)}** · ` : "";
  out.push(`${task}\`${r.branch ?? "detached"}\` · ${r.changed.length} file${r.changed.length === 1 ? "" : "s"} changed since \`${r.base}\``, "");

  const placeholder = /^(?:Goal:\s*|-\s+(?:\[[^\]]+\]\s+)?)\([^)]*\)$/;
  const goal = (r.capsule?.intent ?? []).filter((l) => !placeholder.test(l) && !(r.report?.criteria.length && /^-\s+\[[A-Za-z][\w.-]*\]/.test(l)));
  if (goal.length) out.push("### Intent", ...goal.slice(0, MAX_ITEMS), "");

  const criteria = r.report?.criteria ?? [];
  if (criteria.length) {
    out.push("### Acceptance criteria", "| | Criterion | Evidence |", "|:-:|---|---|");
    out.push(...criteria.slice(0, MAX_ITEMS).map((c) => `| ${ICON[c.status]} | **${c.criterion.id}** ${one(c.criterion.text, 70)} | ${one(c.detail)} |`), "");
  }

  out.push("### Proven from the agent's session");
  if (!r.report || r.sessions === 0) out.push("_No agent session found for this branch on this machine, so no claims could be checked._");
  else {
    const rows = [
      ...r.report.claims.map((c) => [ICON[c.status], `"${one(c.claim.text, 70)}"`, one(c.detail)]),
      ...r.report.ci.map((c) => [ICON[c.status], `CI: \`${one(c.ci.command, 60)}\``, one(c.detail)]),
    ];
    if (rows.length === 0) out.push("_The agent made no test, typecheck, lint or build claims, and no CI commands were found._");
    else out.push("| | Claim or check | Evidence |", "|:-:|---|---|", ...rows.slice(0, MAX_ITEMS).map((x) => `| ${x.join(" | ")} |`));
    const s = r.report.summary;
    out.push("", `${s.contradicted} contradicted · ${s.unverified} unverified · ${s.verified} verified`);
  }
  out.push("");

  out.push("### Quality gate (changed lines)");
  if (r.gate.findings.length === 0) out.push("✔ No copied code, secrets or lint problems in the changed lines.");
  else {
    out.push(...r.gate.findings.slice(0, MAX_ITEMS).map(findingLine));
    if (r.gate.findings.length > MAX_ITEMS) out.push(`- …and ${r.gate.findings.length - MAX_ITEMS} more (run \`shippanda check\`)`);
  }
  out.push("");

  if (r.review) {
    out.push("### Independent review");
    const fs = r.review.review.findings;
    if (!r.review.current)
      out.push(
        `_A review is on record (${r.review.review.at.slice(0, 16).replace("T", " ")}), but the code changed since; run \`shippanda review --run\` again._`,
      );
    else if (fs.length === 0) out.push("✔ The reviewer found nothing to fix in this diff.");
    else {
      const icon = { high: "✖", medium: "⚠", low: "·" } as const;
      out.push(...fs.slice(0, MAX_ITEMS).map((f) => `- ${icon[f.severity]} ${one(reviewLine(f), 200)}`));
      if (fs.length > MAX_ITEMS) out.push(`- …and ${fs.length - MAX_ITEMS} more`);
    }
    out.push("");
  }

  if (r.drift) {
    out.push("### Drift");
    if (r.drift.length === 0) out.push("✔ Every changed file is accounted for in the task capsule.");
    else {
      out.push(...r.drift.slice(0, MAX_ITEMS).map((f) => `- 🔍 \`${f}\` changed, but the task capsule doesn't mention it.`));
      if (r.drift.length > MAX_ITEMS) out.push(`- …and ${r.drift.length - MAX_ITEMS} more`);
    }
    out.push("");
  }

  if (r.capsule?.decisions.length) out.push("### Decisions", ...r.capsule.decisions.slice(-MAX_ITEMS), "");

  out.push("<sub>Generated by ShipPanda from local evidence. Verdicts are rule-based: ✅ only with proof.</sub>");
  return `${out.join("\n")}\n`;
}
