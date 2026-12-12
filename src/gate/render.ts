import { redact } from "../util/redact.js";
import type { Finding, GateResult } from "./gate.js";

const LABEL: Record<Finding["check"], string> = { duplicate: "duplicate", secret: "secret", lint: "lint", security: "security" };
const loc = (f: Finding) => `${f.file}:${f.line}${f.endLine && f.endLine !== f.line ? `-${f.endLine}` : ""}`;
const clean = (s: string) => redact(s).replace(/\s+/g, " ").trim();

function line(f: Finding): string {
  const icon = f.level === "fail" ? "✖" : "⚠";
  const tool = f.check === "lint" || f.check === "security" ? `${f.tool}${f.rule ? ` ${f.rule}` : ""}: ` : "";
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
  return out.join("\n") + "\n";
}

/** Message for the agent, from the post-edit hook. */
export function agentMessage(findings: Finding[]): string {
  const fail = findings.filter((f) => f.level === "fail");
  const head = fail.length
    ? "ShipPanda found problems in the code you just changed. Fix them before continuing:"
    : "ShipPanda: heads-up about the code you just changed (no need to stop, but consider it):";
  return [head, ...findings.map((f) => `- ${line(f)}`)].join("\n");
}
