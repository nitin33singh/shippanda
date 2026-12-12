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

export interface ShipPandaConfig {
  checks: Partial<Record<CheckClass, string[]>>;
  ignorePaths: string[];
  ci: string[];
}

export interface LoadedConfig {
  config: ShipPandaConfig;
  /** Problems found in the file (it is still used, minus the bad parts). */
  errors: string[];
  found: boolean;
}

const EMPTY: ShipPandaConfig = { checks: {}, ignorePaths: [], ci: [] };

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
  const known = new Set(["$schema", "checks", "ignorePaths", "ci"]);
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
    config: { checks, ignorePaths: strings(raw.ignorePaths, "ignorePaths", errors), ci: strings(raw.ci, "ci", errors) },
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
