import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { ApiCall, Event, Session, Turn, Usage } from "../session/types.js";
import { CHECK_CLASSES, analyzeCommand, writeTargets } from "../verify/commands.js";

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const READ_TOOLS = new Set(["Read", "Grep", "Glob", "LS"]);
const NON_PROMPT_PREFIXES = [
  "<command-",
  "<local-command",
  "<system-reminder",
  "<task-notification",
  "<bash-",
  "[Request interrupted",
  "Caveat:",
];

export function defaultClaudeDir(): string {
  return join(homedir(), ".claude", "projects");
}

/** Top-level session files only; subagent transcripts live in subfolders. */
export async function listClaudeSessionFiles(root = defaultClaudeDir()): Promise<string[]> {
  let dirs: string[];
  try {
    dirs = await readdir(root);
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const d of dirs) {
    const p = join(root, d);
    try {
      for (const e of await readdir(p, { withFileTypes: true })) {
        if (e.isFile() && e.name.endsWith(".jsonl")) files.push(join(p, e.name));
      }
    } catch {
      /* not a directory */
    }
  }
  return files;
}

export async function readClaudeSession(path: string): Promise<Session | null> {
  const text = await readFile(path, "utf8");
  return parseClaudeSession(text.split("\n"), path);
}

type Json = Record<string, any>;

const tokensOf = (chars: number) => Math.round(chars / 4);
const OUTPUT_TAIL_CHARS = 4000;

function contentChars(c: unknown): number {
  if (typeof c === "string") return c.length;
  if (Array.isArray(c)) {
    return c.reduce(
      (n: number, x: any) => n + (typeof x?.text === "string" ? x.text.length : JSON.stringify(x ?? "").length),
      0,
    );
  }
  return c == null ? 0 : JSON.stringify(c).length;
}

function contentText(c: unknown): string {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((x: any) => (typeof x?.text === "string" ? x.text : "")).join("\n");
  return "";
}

/** Returns the prompt text if this line is a real user prompt, else null. */
function realPrompt(d: Json): string | null {
  if (d.type !== "user" || d.isMeta || d.isSidechain) return null;
  let c = d.message?.content;
  if (Array.isArray(c)) {
    if (c.some((x: any) => x?.type === "tool_result")) return null;
    c = c.filter((x: any) => x?.type === "text").map((x: any) => x.text ?? "").join(" ");
  }
  if (typeof c !== "string") return null;
  const s = c.trim();
  if (!s || NON_PROMPT_PREFIXES.some((p) => s.startsWith(p))) return null;
  return s;
}

function usageOf(u: Json): Usage {
  return {
    input: u.input_tokens ?? 0,
    cacheWrite: u.cache_creation_input_tokens ?? 0,
    cacheRead: u.cache_read_input_tokens ?? 0,
    output: u.output_tokens ?? 0,
  };
}

/**
 * Claude Code's Bash results carry no exit-code field. Infer it:
 * not an error → 0; error with "Exit code N" → N; other error → 1; interrupted → unknown.
 */
function inferExit(result: Json, line: Json): number | null {
  if (line.toolUseResult?.interrupted) return null;
  if (!result.is_error) return 0;
  const m = /Exit code (\d+)/.exec(contentText(result.content));
  return m ? Number(m[1]) : 1;
}

function filesOf(input: Json): string[] {
  const f = input.file_path ?? input.notebook_path ?? input.path ?? input.pattern;
  return typeof f === "string" ? [f] : [];
}

export function parseClaudeSession(lines: Iterable<string>, path = "<memory>"): Session | null {
  const calls: ApiCall[] = [];
  const events: Event[] = [];
  const turns: Turn[] = [];
  const seenMessages = new Set<string>();
  const toolUses = new Map<string, { name: string; input: Json }>();
  let cwd: string | null = null;
  const cwds = new Set<string>();
  const branches = new Set<string>();
  let branch: string | null = null;
  let id: string | null = null;
  let startedAt: string | null = null;
  let endedAt: string | null = null;
  let cost: number | null = null;
  let sawAnything = false;

  for (const raw of lines) {
    if (!raw.trim()) continue;
    let d: Json;
    try {
      d = JSON.parse(raw);
    } catch {
      continue;
    }
    sawAnything = true;
    cwd ??= d.cwd ?? null;
    if (typeof d.cwd === "string") cwds.add(d.cwd);
    if (d.gitBranch && d.gitBranch !== "HEAD") {
      branch ??= d.gitBranch;
      branches.add(d.gitBranch);
    }
    id ??= d.sessionId ?? null;
    if (typeof d.timestamp === "string") {
      startedAt ??= d.timestamp;
      endedAt = d.timestamp;
    }
    if (d.type === "cost-state") {
      if (typeof d.totalCostUSD === "number") cost = Math.max(cost ?? 0, d.totalCostUSD);
      continue;
    }
    if (d.isSidechain) continue;

    const prompt = realPrompt(d);
    if (prompt !== null) {
      turns.push({ prompt, startEvent: events.length, startCall: calls.length, finalText: "" });
      continue;
    }

    const m = d.message;
    if (!m || typeof m !== "object") continue;
    const t: string | null = d.timestamp ?? null;
    const here: string | null = typeof d.cwd === "string" ? d.cwd : cwd;

    if (d.type === "assistant") {
      if (m.usage && m.id && !seenMessages.has(m.id)) {
        seenMessages.add(m.id);
        const usage = usageOf(m.usage);
        calls.push({ t, usage, context: usage.input + usage.cacheWrite + usage.cacheRead });
      }
      for (const c of Array.isArray(m.content) ? m.content : []) {
        if (c?.type === "text" && typeof c.text === "string" && c.text.trim()) {
          const last = turns[turns.length - 1];
          if (last) last.finalText = c.text;
        } else if (c?.type === "tool_use" && c.id) {
          toolUses.set(c.id, { name: c.name, input: c.input ?? {} });
        }
      }
    } else if (d.type === "user" && Array.isArray(m.content)) {
      for (const c of m.content) {
        if (c?.type !== "tool_result") continue;
        const use = toolUses.get(c.tool_use_id);
        if (!use) continue;
        const outputTokens = tokensOf(contentChars(c.content));
        const call = calls.length;
        if (EDIT_TOOLS.has(use.name)) {
          if (!c.is_error) events.push({ kind: "edit", t, cwd: here, call, files: filesOf(use.input), via: "tool" });
        } else if (READ_TOOLS.has(use.name)) {
          events.push({ kind: "read", t, cwd: here, call, files: filesOf(use.input), outputTokens });
        } else if (use.name === "Bash") {
          const cmd = String(use.input.command ?? "");
          const outputTail = contentText(c.content).slice(-OUTPUT_TAIL_CHARS);
          const command: Event = { kind: "command", t, cwd: here, call, cmd, exit: inferExit(c, d), outputTokens, outputTail };
          // Agents often edit through the shell (sed -i, heredoc scripts, > file).
          // Record that as an edit, ordered relative to any check in the same command.
          const classes = analyzeCommand(cmd);
          const lastWrite = classes.lastIndexOf("write");
          if (lastWrite < 0) events.push(command);
          else {
            const shellEdit: Event = { kind: "edit", t, cwd: here, call, files: writeTargets(cmd) ?? [], via: "shell", cmd };
            const firstCheck = classes.findIndex((k) => CHECK_CLASSES.has(k));
            if (firstCheck >= 0 && lastWrite > firstCheck) events.push(command, shellEdit);
            else events.push(shellEdit, command);
          }
        } else {
          events.push({ kind: "tool", t, cwd: here, call, name: use.name, outputTokens });
        }
      }
    }
  }

  if (!sawAnything || (calls.length === 0 && turns.length === 0)) return null;
  return {
    agent: "claude-code",
    id: id ?? basename(path, ".jsonl"),
    path,
    cwd,
    cwds: [...cwds],
    branch,
    branches: [...branches],
    startedAt,
    endedAt,
    costUSD: cost,
    calls,
    events,
    turns,
  };
}
