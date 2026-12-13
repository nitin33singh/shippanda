/**
 * Dependency audit with the ecosystem's own auditors (npm audit, pip-audit,
 * composer audit, osv-scanner). They query advisory databases, so this needs
 * the network and runs only when asked (`ship --audit`, the Action's `audit`).
 * High or critical advisories with a fix available fail; others warn.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Finding } from "./gate.js";
import { onPath, run } from "./tools.js";

export type AdvisorySeverity = "critical" | "high" | "moderate" | "low" | "unknown";

export interface Advisory {
  tool: string;
  manifest: string;
  pkg: string;
  version: string | null;
  id: string;
  title: string;
  severity: AdvisorySeverity;
  fix: boolean;
}

const json = (s: string): any => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};
const sev = (s: unknown): AdvisorySeverity => {
  const v = String(s ?? "").toLowerCase();
  return v === "critical" || v === "high" || v === "low" ? v : v === "moderate" || v === "medium" ? "moderate" : "unknown";
};

export function parseNpmAudit(out: string): Advisory[] {
  const vulns = json(out)?.vulnerabilities;
  if (!vulns || typeof vulns !== "object") return [];
  return Object.entries(vulns).flatMap(([pkg, v]: [string, any]) => {
    const direct = (Array.isArray(v?.via) ? v.via : []).filter((x: any) => x && typeof x === "object");
    if (direct.length === 0) return []; // only reported through another package: that one carries the advisory
    const first = direct[0];
    return [
      {
        tool: "npm audit",
        manifest: "package-lock.json",
        pkg,
        version: typeof v.range === "string" ? v.range : null,
        id: String(first.url ?? first.source ?? pkg).replace(/^https:\/\/github\.com\/advisories\//, ""),
        title: String(first.title ?? "vulnerability"),
        severity: sev(v.severity),
        fix: !!v.fixAvailable,
      },
    ];
  });
}

export function parsePipAudit(out: string, manifest: string): Advisory[] {
  const data = json(out);
  const deps = Array.isArray(data) ? data : data?.dependencies;
  return (Array.isArray(deps) ? deps : []).flatMap((d: any) =>
    (Array.isArray(d?.vulns) ? d.vulns : []).map((v: any) => ({
      tool: "pip-audit",
      manifest,
      pkg: String(d.name),
      version: d.version ? String(d.version) : null,
      id: String(v.id),
      title: String(v.description ?? v.id)
        .split("\n")[0]!
        .slice(0, 120),
      severity: "unknown" as const,
      fix: Array.isArray(v.fix_versions) && v.fix_versions.length > 0,
    })),
  );
}

export function parseComposerAudit(out: string): Advisory[] {
  const adv = json(out)?.advisories;
  if (!adv || typeof adv !== "object" || Array.isArray(adv)) return [];
  return Object.entries(adv).flatMap(([pkg, list]: [string, any]) =>
    (Array.isArray(list) ? list : Object.values(list ?? {})).map((a: any) => ({
      tool: "composer audit",
      manifest: "composer.lock",
      pkg,
      version: a.affectedVersions ? String(a.affectedVersions) : null,
      id: String(a.cve ?? a.advisoryId ?? "advisory"),
      title: String(a.title ?? "vulnerability"),
      severity: sev(a.severity),
      fix: true, // composer advisories name affected ranges; a non-affected release exists
    })),
  );
}

export function parseOsv(out: string): Advisory[] {
  const results = json(out)?.results;
  const level = (score: unknown): AdvisorySeverity => {
    const n = Number(score);
    if (!Number.isFinite(n) || n <= 0) return "unknown";
    return n >= 9 ? "critical" : n >= 7 ? "high" : n >= 4 ? "moderate" : "low";
  };
  return (Array.isArray(results) ? results : []).flatMap((r: any) =>
    (Array.isArray(r?.packages) ? r.packages : []).flatMap((p: any) => {
      const groups: any[] = Array.isArray(p?.groups) ? p.groups : [];
      return (Array.isArray(p?.vulnerabilities) ? p.vulnerabilities : []).map((v: any) => ({
        tool: "osv-scanner",
        manifest: String(r.source?.path ?? "lockfile")
          .split("/")
          .pop()!,
        pkg: String(p.package?.name ?? "?"),
        version: p.package?.version ? String(p.package.version) : null,
        id: String(v.id),
        title: String(v.summary ?? v.id),
        severity: level(groups.find((g) => Array.isArray(g.ids) && g.ids.includes(v.id))?.max_severity),
        fix: (Array.isArray(v.affected) ? v.affected : []).some((a: any) => (a?.ranges ?? []).some((rg: any) => (rg?.events ?? []).some((e: any) => e?.fixed))),
      }));
    }),
  );
}

/** Runs the auditors the project can use. Needs the network. */
export async function runAudit(root: string, timeoutMs = 180_000): Promise<{ advisories: Advisory[]; toolsRun: string[] }> {
  const jobs: Array<Promise<Advisory[]>> = [];
  const toolsRun: string[] = [];
  const has = (f: string) => existsSync(join(root, f));
  if (has("package-lock.json") && onPath("npm")) {
    toolsRun.push("npm audit");
    jobs.push(run("npm", ["audit", "--json"], root, timeoutMs).then((r) => parseNpmAudit(r.stdout)));
  }
  const pip = onPath("pip-audit");
  if (pip && (has("requirements.txt") || has("pyproject.toml"))) {
    toolsRun.push("pip-audit");
    const args = has("requirements.txt")
      ? ["-f", "json", "--progress-spinner", "off", "-r", "requirements.txt"]
      : ["-f", "json", "--progress-spinner", "off", "."];
    jobs.push(run(pip, args, root, timeoutMs).then((r) => parsePipAudit(r.stdout, has("requirements.txt") ? "requirements.txt" : "pyproject.toml")));
  }
  if (has("composer.lock") && onPath("composer")) {
    toolsRun.push("composer audit");
    jobs.push(run("composer", ["audit", "--format=json", "--locked", "--no-interaction"], root, timeoutMs).then((r) => parseComposerAudit(r.stdout)));
  }
  const osv = onPath("osv-scanner");
  if (osv) {
    toolsRun.push("osv-scanner");
    jobs.push(run(osv, ["--format", "json", "-r", "."], root, timeoutMs).then((r) => parseOsv(r.stdout)));
  }
  const seen = new Set<string>();
  const advisories = (await Promise.all(jobs.map((j) => j.catch(() => [] as Advisory[])))).flat().filter((a) => {
    const key = `${a.pkg}|${a.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { advisories, toolsRun };
}

/** Advisories as gate findings: fail on high/critical with a fix, warn otherwise. */
export function auditFindings(advisories: Advisory[]): Finding[] {
  return advisories.map((a) => ({
    check: "dependency" as const,
    level: (a.severity === "critical" || a.severity === "high") && a.fix ? ("fail" as const) : ("warn" as const),
    tool: a.tool,
    file: a.manifest,
    line: 1,
    rule: a.id,
    message: `${a.pkg}${a.version ? ` ${a.version}` : ""}: ${a.title} (${a.severity}${a.fix ? ", fix available" : ", no fix yet"})`,
    hint: a.fix ? "upgrade to a fixed version" : null,
  }));
}
