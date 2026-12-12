/**
 * `.shippanda.json` at the repo root: lets any project declare its own check
 * commands, paths whose edits don't affect checks, and the commands its CI runs.
 *
 * {
 *   "checks": { "test": ["mix test"], "lint": ["./scripts/lint.sh"] },
 *   "ignorePaths": ["generated/", "*.snap"],
 *   "ci": ["./ci/run-all.sh"]
 * }
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHECK_ORDER, type CheckClass } from "./scripts.js";

export const CONFIG_FILE = ".shippanda.json";

export interface GateIgnore {
  path: string;
  check?: "duplicate" | "secret" | "lint" | "security";
  rule?: string;
  reason: string;
}

export interface GateConfig {
  /** Report everything as a warning; never fail. */
  warnOnly?: boolean;
  /** How duplicated code is reported (default "warn"). */
  duplicates?: "warn" | "fail" | "off";
  minDuplicateLines?: number;
  minDuplicateTokens?: number;
  /** Also check test code for duplicates (default false: tests repeat setup on purpose). */
  duplicatesInTests?: boolean;
  /** Checks or tools to skip: "duplicates", "secrets", "eslint", "ruff", "shellcheck", "php", "gitleaks", "semgrep". */
  disable?: string[];
  ignore?: GateIgnore[];
}

export interface ShipPandaConfig {
  checks: Partial<Record<CheckClass, string[]>>;
  ignorePaths: string[];
  ci: string[];
  gate: GateConfig;
}

const GATE_CHECKS = ["duplicate", "secret", "lint", "security"];
const GATE_DISABLE = ["duplicates", "secrets", "eslint", "ruff", "shellcheck", "php", "gitleaks", "semgrep"];

function parseGate(raw: any, errors: string[]): GateConfig {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    errors.push(`"gate" must be an object`);
    return {};
  }
  const out: GateConfig = {};
  const known = new Set(["warnOnly", "duplicates", "minDuplicateLines", "minDuplicateTokens", "duplicatesInTests", "disable", "ignore"]);
  for (const k of Object.keys(raw)) if (!known.has(k)) errors.push(`unknown key "gate.${k}"`);
  if (raw.warnOnly !== undefined) {
    if (typeof raw.warnOnly === "boolean") out.warnOnly = raw.warnOnly;
    else errors.push(`gate.warnOnly must be true or false`);
  }
  if (raw.duplicatesInTests !== undefined) {
    if (typeof raw.duplicatesInTests === "boolean") out.duplicatesInTests = raw.duplicatesInTests;
    else errors.push(`gate.duplicatesInTests must be true or false`);
  }
  if (raw.duplicates !== undefined) {
    if (["warn", "fail", "off"].includes(raw.duplicates)) out.duplicates = raw.duplicates;
    else errors.push(`gate.duplicates must be "warn", "fail" or "off"`);
  }
  for (const k of ["minDuplicateLines", "minDuplicateTokens"] as const) {
    if (raw[k] === undefined) continue;
    if (Number.isInteger(raw[k]) && raw[k] > 0) out[k] = raw[k];
    else errors.push(`gate.${k} must be a positive whole number`);
  }
  if (raw.disable !== undefined) {
    const list = strings(raw.disable, "gate.disable", errors);
    for (const d of list) if (!GATE_DISABLE.includes(d)) errors.push(`gate.disable: unknown "${d}" (use ${GATE_DISABLE.join(", ")})`);
    out.disable = list.filter((d) => GATE_DISABLE.includes(d));
  }
  if (raw.ignore !== undefined) {
    if (!Array.isArray(raw.ignore)) errors.push(`gate.ignore must be a list`);
    else {
      out.ignore = [];
      raw.ignore.forEach((i: any, n: number) => {
        const where = `gate.ignore[${n}]`;
        if (!i || typeof i !== "object") return errors.push(`${where} must be an object`);
        if (typeof i.path !== "string" || !i.path.trim()) return errors.push(`${where} needs a "path"`);
        if (typeof i.reason !== "string" || i.reason.trim().length < 3) return errors.push(`${where} needs a "reason" (why this is OK)`);
        if (i.check !== undefined && !GATE_CHECKS.includes(i.check)) return errors.push(`${where}.check must be one of ${GATE_CHECKS.join(", ")}`);
        if (i.rule !== undefined && typeof i.rule !== "string") return errors.push(`${where}.rule must be a string`);
        out.ignore!.push({ path: i.path, reason: i.reason, ...(i.check ? { check: i.check } : {}), ...(i.rule ? { rule: i.rule } : {}) });
      });
    }
  }
  return out;
}

export interface LoadedConfig {
  config: ShipPandaConfig;
  /** Problems found in the file (it is still used, minus the bad parts). */
  errors: string[];
  found: boolean;
}

const EMPTY: ShipPandaConfig = { checks: {}, ignorePaths: [], ci: [], gate: {} };

const strings = (v: unknown, where: string, errors: string[]): string[] => {
  if (v === undefined) return [];
  const list = typeof v === "string" ? [v] : v;
  if (!Array.isArray(list) || list.some((x) => typeof x !== "string" || !x.trim())) {
    errors.push(`${where} must be a list of non-empty strings`);
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string" && !!x.trim()) : [];
  }
  return list as string[];
};

export function parseConfig(text: string): LoadedConfig {
  const errors: string[] = [];
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { config: EMPTY, errors: [`not valid JSON: ${(e as Error).message}`], found: true };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { config: EMPTY, errors: ["must be a JSON object"], found: true };
  }
  const known = new Set(["$schema", "checks", "ignorePaths", "ci", "gate"]);
  for (const k of Object.keys(raw)) if (!known.has(k)) errors.push(`unknown key "${k}"`);
  const checks: ShipPandaConfig["checks"] = {};
  if (raw.checks !== undefined) {
    if (!raw.checks || typeof raw.checks !== "object" || Array.isArray(raw.checks)) errors.push(`"checks" must be an object`);
    else {
      for (const [k, v] of Object.entries(raw.checks)) {
        if (!CHECK_ORDER.includes(k as CheckClass)) {
          errors.push(`unknown check "${k}" (use ${CHECK_ORDER.join(", ")})`);
          continue;
        }
        checks[k as CheckClass] = strings(v, `checks.${k}`, errors);
      }
    }
  }
  return {
    config: {
      checks,
      ignorePaths: strings(raw.ignorePaths, "ignorePaths", errors),
      ci: strings(raw.ci, "ci", errors),
      gate: parseGate(raw.gate, errors),
    },
    errors,
    found: true,
  };
}

export function readConfig(root: string): LoadedConfig {
  let text: string;
  try {
    text = readFileSync(join(root, CONFIG_FILE), "utf8");
  } catch {
    return { config: EMPTY, errors: [], found: false };
  }
  return parseConfig(text);
}

/**
 * Simple path patterns: `dir/` matches anything under dir; `*` matches within
 * a path segment, `**` across segments; a pattern without `/` matches the file name.
 */
export function pathMatcher(patterns: string[]): (path: string) => boolean {
  const rx = patterns.map((p) => {
    const dir = p.endsWith("/");
    const body = p
      .replace(/^\.?\//, "")
      .replace(/\/$/, "")
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*/g, "\u0000")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]")
      .replace(/\u0000/g, ".*");
    const anchoredStart = p.includes("/") && !p.endsWith("/") ? "^" : "(?:^|/)";
    return new RegExp(`${anchoredStart}${body}${dir ? "/" : "$"}`);
  });
  return (path) => rx.some((r) => r.test(path.replace(/^\.\//, "")));
}
