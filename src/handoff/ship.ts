/**
 * `shippanda ship`: one merge decision from local evidence. It fails on things
 * that are wrong (a leaked secret, a lint error, a failing acceptance-criterion
 * test, a contradicted claim, a broken capsule) and warns on things that are
 * merely unproven. `--strict` makes copied code, drift and untested criteria fail too.
 */
import type { Handoff } from "./build.js";

export interface ShipResult {
  failures: string[];
  warnings: string[];
}

export function shipDecision(h: Handoff, opts: { strict?: boolean } = {}): ShipResult {
  const failures: string[] = [];
  const warnings: string[] = [];
  const strictly = (msg: string) => (opts.strict ? failures : warnings).push(msg);

  for (const f of h.gate.findings) {
    const msg = `${f.check}: ${f.file}:${f.line} ${f.message}`;
    if (f.level === "fail") failures.push(msg);
    else strictly(msg);
  }
  for (const d of h.capsuleLint) {
    const msg = `capsule ${h.capsulePath}:${d.line} ${d.message}`;
    if (d.severity === "error") failures.push(msg);
    else warnings.push(msg);
  }
  for (const c of h.report.criteria) {
    const msg = `${c.criterion.id} ${c.criterion.text.slice(0, 70)}: ${c.detail}`;
    if (c.status === "contradicted") failures.push(msg);
    else if (c.status === "unverified" && c.criterion.tests.length === 0) strictly(msg);
    else if (c.status === "unverified") warnings.push(msg);
  }
  if (h.sessions > 0) {
    for (const c of h.report.claims.filter((x) => x.status === "contradicted")) failures.push(`claim "${c.claim.text.slice(0, 70)}": ${c.detail}`);
    for (const c of h.report.ci.filter((x) => x.status === "contradicted")) failures.push(`CI \`${c.ci.command}\`: ${c.detail}`);
  }
  if (h.review?.current) {
    for (const f of h.review.review.findings) {
      const msg = `review [${f.severity}] ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""} ` : ""}${f.message.slice(0, 120)}`;
      if (f.severity === "high") failures.push(msg);
      else if (f.severity === "medium") strictly(msg);
    }
  }
  for (const f of h.drift ?? []) strictly(`drift: ${f} changed, but the task capsule doesn't mention it`);
  return { failures, warnings };
}

export function renderShip(h: Handoff, r: ShipResult, branch: string | null): string {
  const out = [`ShipPanda ship · ${branch ?? "detached"} · ${h.changed.length} file${h.changed.length === 1 ? "" : "s"} changed since ${h.shortBase}`, ""];
  for (const f of r.failures) out.push(`  ✖ ${f}`);
  for (const w of r.warnings) out.push(`  ⚠ ${w}`);
  if (r.failures.length + r.warnings.length) out.push("");
  out.push(
    r.failures.length
      ? `Not ready to ship: ${r.failures.length} to fix · ${r.warnings.length} warning${r.warnings.length === 1 ? "" : "s"}`
      : `Ready to ship${r.warnings.length ? ` · ${r.warnings.length} warning${r.warnings.length === 1 ? "" : "s"}` : ""} ✔`,
  );
  return out.join("\n") + "\n";
}
