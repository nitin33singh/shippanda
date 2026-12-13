import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Marks ShipPanda's block in an instructions file, so `init` can update it in place. */
export const RULES_START = "<!-- shippanda:start -->";
export const RULES_END = "<!-- shippanda:end -->";

/**
 * A few lines for CLAUDE.md / AGENTS.md. They point the agent at the checks;
 * the hooks and the merge gate stay the real enforcement. Kept short because
 * an instructions file is sent with every call.
 */
export const RULES = `## ShipPanda
- If \`.capsule/\` has a capsule for this branch, start from it: goal, criteria, next steps, code to reuse.
- Before writing a new helper, check the capsule's reuse candidates and search for an existing one.
- Say tests, lint, types or build pass only after running them in full after your last edit. Don't pipe them through \`tail\` or \`head\`.
- For a bug fix, add a test that fails without the fix, then run \`shippanda prove <test-file>\`.
- Before saying "done", run \`shippanda verify\` and fix what it marks ❌ or ⚠️.
- Keep the capsule's Next and Decisions sections current, and fill it in when ShipPanda asks.`;

export const rulesBlock = () => `${RULES_START}\n${RULES}\n${RULES_END}\n`;

/** Puts ShipPanda's block into an instructions file: replaces an earlier block, or appends one. */
export function withRules(text: string): string {
  const block = rulesBlock();
  const start = text.indexOf(RULES_START);
  const end = text.indexOf(RULES_END);
  if (start !== -1 && end > start) return text.slice(0, start) + block + text.slice(end + RULES_END.length).replace(/^\n/, "");
  if (!text.trim()) return block;
  return text.replace(/\s*$/, "\n\n") + block;
}

/** The instruction files `init` writes: the ones that exist, or CLAUDE.md for a repo with neither. */
export function rulesTargets(root: string, file?: string): string[] {
  if (file) return [file];
  const found = ["CLAUDE.md", "AGENTS.md"].filter((f) => existsSync(join(root, f)));
  return found.length ? found : ["CLAUDE.md"];
}

export function writeRules(root: string, file: string): "created" | "updated" | "unchanged" {
  const full = join(root, file);
  const before = existsSync(full) ? readFileSync(full, "utf8") : null;
  const after = withRules(before ?? "");
  if (after === before) return "unchanged";
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, after);
  return before === null ? "created" : "updated";
}

interface HookEntry {
  matcher?: string;
  hooks: { type: string; command: string }[];
}
interface Settings {
  env?: Record<string, string>;
  hooks?: Record<string, HookEntry[]>;
  [k: string]: unknown;
}

/**
 * Merges ShipPanda's hooks (and the auto-restart window) into Claude Code
 * settings. Keeps everything else, never adds a hook twice, and leaves a
 * window the user already set alone.
 */
export function mergeSettings(
  current: Settings,
  add: { env: Record<string, string>; hooks: Record<string, HookEntry[]> },
): { settings: Settings; added: string[] } {
  const settings: Settings = { ...current, env: { ...(current.env ?? {}) }, hooks: { ...(current.hooks ?? {}) } };
  const added: string[] = [];
  for (const [k, v] of Object.entries(add.env)) {
    if (settings.env![k] === undefined) {
      settings.env![k] = v;
      added.push(k);
    }
  }
  for (const [event, entries] of Object.entries(add.hooks)) {
    const list = [...(settings.hooks![event] ?? [])];
    for (const entry of entries) {
      const cmd = entry.hooks[0]!.command;
      const has = list.some((e) => e.hooks?.some((h) => h.command.trim().startsWith(cmd.split(" --")[0]!)));
      if (!has) {
        list.push(entry);
        added.push(event);
      }
    }
    settings.hooks![event] = list;
  }
  if (!current.env && Object.keys(settings.env!).length === 0) delete settings.env;
  if (!current.hooks && Object.keys(settings.hooks!).length === 0) delete settings.hooks;
  return { settings, added };
}

/** Reads a settings file, refusing to overwrite one that isn't valid JSON. */
export function readSettings(path: string): Settings {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf8");
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Settings;
  } catch {
    // fall through
  }
  throw new Error(`${path} isn't valid JSON, so ShipPanda left it alone. Fix it, or add the snippet from \`shippanda hook config\` by hand.`);
}
