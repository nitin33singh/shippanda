import { redact } from "../util/redact.js";
import { type CheckState, type Status, type VerifyReport, fmtTime } from "./engine.js";

const ICON: Record<Status, string> = { verified: "✅", unverified: "⚠️", contradicted: "❌" };
const STATE_ICON: Record<CheckState, string> = {
  verified: "✅",
  failed: "❌",
  stale: "⚠️",
  partial: "⚠️",
  unknown: "⚠️",
  "not-run": "–",
};
const one = (s: string, n = 60) => {
  const t = redact(s).replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export function renderVerify(r: VerifyReport, ctx: { branch: string | null }): string {
  const out: string[] = [];
  out.push(
    `ShipPanda verify · ${ctx.branch ?? "no branch"} · ${r.sessions.length} session${r.sessions.length === 1 ? "" : "s"}` +
      (r.lastChange.t ? ` · last code change ${fmtTime(r.lastChange.t)} (${r.lastChange.source})` : " · no code changes found"),
    "",
  );

  out.push("Agent claims (from its final message)");
  if (r.claims.length === 0) out.push("  (no test / typecheck / lint / build claims found)");
  for (const c of r.claims) out.push(`  ${ICON[c.status]} "${one(c.claim.text, 50)}"`, `      ${c.detail}`);
  out.push("");

  if (r.criteria.length) {
    out.push("Acceptance criteria (task capsule)");
    for (const c of r.criteria) out.push(`  ${ICON[c.status]} ${c.criterion.id} ${one(c.criterion.text, 56)}`, `      ${c.detail}`);
    out.push("");
  }

  out.push("Checks after the last change");
  for (const c of r.checks) {
    const cmd = c.run ? `  ${one(c.run.cmd, 40)}` : "";
    out.push(`  ${STATE_ICON[c.state]} ${c.check.padEnd(10)}${c.detail}${cmd}`);
  }
  out.push("");

  if (r.ci.length) {
    out.push("CI parity (what CI will run vs. what ran after the last change)");
    for (const c of r.ci) out.push(`  ${ICON[c.status]} ${one(c.ci.command, 44).padEnd(46)}${c.detail}`);
    out.push("");
  }

  const s = r.summary;
  out.push(`Result: ${s.contradicted} contradicted · ${s.unverified} unverified · ${s.verified} verified`);
  return out.join("\n") + "\n";
}

/** Evidence lines for the capsule's `## Evidence` section (SPEC §3.4). */
export function evidenceLines(r: VerifyReport): string[] {
  const sym: Record<Status, string> = { verified: "✅", unverified: "⚠️", contradicted: "❌" };
  const lines: string[] = [];
  for (const c of r.criteria) lines.push(`- ${c.criterion.id} ${sym[c.status]} ${c.detail}`);
  for (const c of r.claims) lines.push(`- claim:${c.claim.check} ${sym[c.status]} "${one(c.claim.text, 80)}" — ${c.detail}`);
  for (const c of r.ci) lines.push(`- ci:${c.ci.checks.join("+")} ${sym[c.status]} \`${one(c.ci.command, 60)}\` — ${c.detail}`);
  for (const c of r.checks) {
    if (c.state === "not-run") continue;
    const st = c.state === "verified" ? "✅" : c.state === "failed" ? "❌" : "⚠️";
    lines.push(`- check:${c.check} ${st} ${c.detail}`);
  }
  return lines;
}
