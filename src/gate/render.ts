import { redact } from "../util/redact.js";
import type { Finding, GateResult } from "./gate.js";

const LABEL: Record<Finding["check"], string> = {
  duplicate: "duplicate",
  secret: "secret",
  lint: "lint",
  security: "security",
  typecheck: "type",
  format: "format",
  dependency: "dependency",
};
const loc = (f: Finding) => `${f.file}:${f.line}${f.endLine && f.endLine !== f.line ? `-${f.endLine}` : ""}`;
const clean = (s: string) => redact(s).replace(/\s+/g, " ").trim();

function line(f: Finding): string {
  const icon = f.level === "fail" ? "✖" : "⚠";
  const tool = f.check === "duplicate" || f.check === "secret" ? "" : `${f.tool}${f.rule ? ` ${f.rule}` : ""}: `;
  return `${icon} ${LABEL[f.check].padEnd(9)} ${loc(f)}  ${tool}${clean(f.message)}${f.hint ? ` → ${f.hint}` : ""}`;
}

/** Repeated lint warnings of one rule in one file become a single line. */
function grouped(findings: Finding[]): string[] {
  const out: string[] = [];
  const groups = new Map<string, Finding[]>();
  for (const f of findings) {
    if (f.level === "warn" && f.check === "lint" && f.rule) {
      const k = `${f.file}|${f.tool}|${f.rule}`;
      const g = groups.get(k);
      if (g) {
        g.push(f);
        continue;
      }
      groups.set(k, [f]);
    }
    out.push(`\u0000${groups.size}|${f.file}|${f.tool}|${f.rule}`);
    if (!(f.level === "warn" && f.check === "lint" && f.rule)) out[out.length - 1] = line(f);
  }
  return out.map((l) => {
    if (!l.startsWith("\u0000")) return l;
    const g = groups.get(l.slice(l.indexOf("|") + 1))!;
    if (g.length === 1) return line(g[0]!);
    const f = g[0]!;
    return `⚠ lint      ${f.file}:${g.map((x) => x.line).join(",")}  ${f.tool} ${f.rule} ×${g.length}: ${clean(f.message)}`;
  });
}

export function summary(r: GateResult): string {
  const fail = r.findings.filter((f) => f.level === "fail").length;
  const warn = r.findings.length - fail;
  return `${fail} to fix · ${warn} warning${warn === 1 ? "" : "s"}`;
}

export function renderGate(r: GateResult, ctx: { base: string }): string {
  const out = [`ShipPanda check · ${r.files.length} changed file${r.files.length === 1 ? "" : "s"} · compared with ${ctx.base}`, ""];
  if (r.findings.length === 0) out.push("✔ No duplicates, secrets or lint problems in the changed lines.");
  for (const l of grouped(r.findings)) out.push(l);
  out.push("");
  const tools = ["duplicates", "secrets", ...r.toolsRun].join(", ");
  out.push(`Result: ${summary(r)}   (checked: ${tools})`);
  if (r.indexIncomplete) out.push("Note: the duplicate index is still being built; run again to check against the whole repo.");
  return `${out.join("\n")}\n`;
}

/** Message for the agent, from the post-edit hook. */
export function agentMessage(findings: Finding[]): string {
  const fail = findings.filter((f) => f.level === "fail");
  const head = fail.length
    ? "ShipPanda found problems in the code you just changed. Fix them before continuing:"
    : "ShipPanda: heads-up about the code you just changed (no need to stop, but consider it):";
  return [head, ...findings.map((f) => `- ${line(f)}`)].join("\n");
}

const MAX_PER_AREA = 3;

/**
 * Capsule Evidence lines (SPEC §3.4) for the gate: `quality`, `security` and
 * `reuse`. ✅ only when the check really ran; a missing linter is ⚠️, not ✅.
 */
export function gateEvidence(r: GateResult, opts: { duplicatesChecked?: boolean } = {}): string[] {
  if (r.files.length === 0) return [];
  const areas: Array<{ id: string; checks: Finding["check"][]; clean: string | null }> = [
    {
      id: "security",
      checks: ["secret", "security", "dependency"],
      clean: `no secrets${r.toolsRun.includes("semgrep") ? " or security findings" : ""} in the changed lines`,
    },
    {
      id: "quality",
      checks: ["lint", "typecheck", "format"],
      clean: r.toolsRun.some((t) => t !== "gitleaks" && t !== "semgrep")
        ? `no lint, type or format problems (${r.toolsRun.filter((t) => t !== "gitleaks" && t !== "semgrep").join(", ")})`
        : null,
    },
    { id: "reuse", checks: ["duplicate"], clean: opts.duplicatesChecked === false ? null : "no copied code in the changed lines" },
  ];
  const out: string[] = [];
  for (const a of areas) {
    const fs = r.findings.filter((f) => a.checks.includes(f.check));
    if (fs.length === 0) {
      if (a.clean) out.push(`- ${a.id} ✅ ${a.clean}`);
      else if (a.id === "quality") out.push("- quality ⚠️ no linter or typechecker is set up for the changed files");
      continue;
    }
    for (const f of fs.slice(0, MAX_PER_AREA))
      out.push(`- ${a.id} ${f.level === "fail" ? "❌" : "⚠️"} ${LABEL[f.check]} ${loc(f)} ${clean(f.message).slice(0, 120)}`);
    if (fs.length > MAX_PER_AREA)
      out.push(`- ${a.id} ${fs.some((f) => f.level === "fail") ? "❌" : "⚠️"} +${fs.length - MAX_PER_AREA} more (run shippanda check)`);
  }
  return out;
}
