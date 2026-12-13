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
import { CHECK_ORDER, type CheckClass } from "../verify/scripts.js";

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
  /** Also run whole-project typecheckers after every edit (slower). Default: only in check, ship and CI. */
  typecheckOnEdit?: boolean;
  /** Checks or tools to skip: "duplicates", "secrets", "eslint", "ruff", "shellcheck", "php", "gitleaks", "semgrep". */
  disable?: string[];
  ignore?: GateIgnore[];
}

export interface ReviewConfig {
  /** The reviewer command: gets the brief on its input, answers with findings. */
  command?: string;
  /** Run the reviewer when the agent stops (once per diff). Needs `command`. */
  onStop?: boolean;
  /** Skip automatic reviews of smaller diffs. Default 20 changed lines. */
  minChangedLines?: number;
}

export interface MemoryConfig {
  /** Ask the agent to save a capsule once a session's context reaches this many tokens (default 150000). */
  checkpointTokens?: number;
  /** Turn capsule memory hooks off (default on). */
  enabled?: boolean;
}

export interface ShipPandaConfig {
  checks: Partial<Record<CheckClass, string[]>>;
  ignorePaths: string[];
  ci: string[];
  gate: GateConfig;
  memory: MemoryConfig;
  review: ReviewConfig;
}

/** A settings object: checks it is one and reports unknown keys. Returns null when absent or invalid. */
function section(raw: any, name: string, keys: string[], errors: string[]): Record<string, any> | null {
  if (raw === undefined) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    errors.push(`"${name}" must be an object`);
    return null;
  }
  for (const k of Object.keys(raw)) if (!keys.includes(k)) errors.push(`unknown key "${name}.${k}"`);
  return raw;
}

/** Copies `key` into `out` when `ok` accepts it; otherwise reports `must`. */
function take<T extends object>(
  raw: Record<string, any>,
  out: T,
  key: keyof T & string,
  where: string,
  ok: (v: any) => boolean,
  must: string,
  errors: string[],
) {
  if (raw[key] === undefined) return;
  if (ok(raw[key])) (out as any)[key] = raw[key];
  else errors.push(`${where}.${key} must be ${must}`);
}
const isBool = (v: any) => typeof v === "boolean";

function parseReviewConfig(raw: any, errors: string[]): ReviewConfig {
  const r = section(raw, "review", ["command", "onStop", "minChangedLines"], errors);
  const out: ReviewConfig = {};
  if (!r) return out;
  take(r, out, "command", "review", (v) => typeof v === "string" && v.trim().length > 0, "a command", errors);
  take(r, out, "onStop", "review", isBool, "true or false", errors);
  take(r, out, "minChangedLines", "review", (v) => Number.isInteger(v) && v >= 0, "a whole number", errors);
  if (out.onStop && !out.command) errors.push(`review.onStop needs review.command`);
  return out;
}

function parseMemory(raw: any, errors: string[]): MemoryConfig {
  const m = section(raw, "memory", ["checkpointTokens", "enabled"], errors);
  const out: MemoryConfig = {};
  if (!m) return out;
  take(m, out, "checkpointTokens", "memory", (v) => Number.isInteger(v) && v >= 10_000, "a whole number of at least 10000", errors);
  take(m, out, "enabled", "memory", isBool, "true or false", errors);
  return out;
}

const GATE_CHECKS = ["duplicate", "secret", "lint", "security", "typecheck", "format", "dependency"];
const GATE_DISABLE = [
  "duplicates",
  "secrets",
  "eslint",
  "ruff",
  "shellcheck",
  "php",
  "gitleaks",
  "semgrep",
  "tsc",
  "mypy",
  "phpstan",
  "prettier",
  "golangci-lint",
  "clippy",
];

function parseGate(raw: any, errors: string[]): GateConfig {
  const g = section(
    raw,
    "gate",
    ["warnOnly", "duplicates", "minDuplicateLines", "minDuplicateTokens", "duplicatesInTests", "typecheckOnEdit", "disable", "ignore"],
    errors,
  );
  const out: GateConfig = {};
  if (!g) return out;
  raw = g;
  take(g, out, "warnOnly", "gate", isBool, "true or false", errors);
  take(g, out, "duplicatesInTests", "gate", isBool, "true or false", errors);
  take(g, out, "typecheckOnEdit", "gate", isBool, "true or false", errors);
  take(g, out, "duplicates", "gate", (v) => ["warn", "fail", "off"].includes(v), '"warn", "fail" or "off"', errors);
  for (const k of ["minDuplicateLines", "minDuplicateTokens"] as const)
    take(g, out, k, "gate", (v) => Number.isInteger(v) && v > 0, "a positive whole number", errors);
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

const EMPTY: ShipPandaConfig = { checks: {}, ignorePaths: [], ci: [], gate: {}, memory: {}, review: {} };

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
  const known = new Set(["$schema", "checks", "ignorePaths", "ci", "gate", "memory", "review"]);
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
      memory: parseMemory(raw.memory, errors),
      review: parseReviewConfig(raw.review, errors),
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
      // biome-ignore lint/suspicious/noControlCharactersInRegex: \u0000 is a placeholder for ** that a glob can never contain
      .replace(/\u0000/g, ".*");
    const anchoredStart = p.includes("/") && !p.endsWith("/") ? "^" : "(?:^|/)";
    return new RegExp(`${anchoredStart}${body}${dir ? "/" : "$"}`);
  });
  return (path) => rx.some((r) => r.test(path.replace(/^\.\//, "")));
}
