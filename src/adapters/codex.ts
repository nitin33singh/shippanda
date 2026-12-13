/**
 * Codex CLI session reader (experimental). Codex writes one "rollout" JSONL
 * file per session under ~/.codex/sessions/YYYY/MM/DD/. Lines are wrapped as
 * {timestamp, type, payload}; older files have the payload at the top level.
 * The reader is tolerant: unknown lines are skipped, never fatal.
 */
import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import type { ApiCall, Event, Session, Turn } from "../session/types.js";
import { shellEvents } from "./shared.js";

type Json = Record<string, any>;

export function defaultCodexDir(): string {
  return join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "sessions");
}

export async function listCodexSessionFiles(root = defaultCodexDir()): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, depth: number) => {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory() && depth < 4) await walk(p, depth + 1);
      else if (e.isFile() && e.name.endsWith(".jsonl")) out.push(p);
    }
  };
  await walk(root, 0);
  return out;
}

export async function readCodexSession(path: string): Promise<Session | null> {
  return parseCodexSession((await readFile(path, "utf8")).split("\n"), path);
}

function text(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c: any) => (typeof c?.text === "string" ? c.text : "")).join("\n");
  return "";
}

const parseJson = (s: unknown): Json | null => {
  if (typeof s !== "string") return s && typeof s === "object" ? (s as Json) : null;
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
};

/** The shell command line from Codex's argv form (["bash","-lc","npm test"]) or a string. */
function commandLine(cmd: unknown): string {
  if (typeof cmd === "string") return cmd;
  if (!Array.isArray(cmd)) return "";
  const argv = cmd.map(String);
  const i = argv.findIndex((a) => a === "-lc" || a === "-c");
  if (i >= 0 && /(?:^|\/)(?:ba|z|da)?sh$/.test(argv[0] ?? "") && argv[i + 1]) return argv[i + 1]!;
  return argv.map((a) => (/[\s"'$]/.test(a) ? JSON.stringify(a) : a)).join(" ");
}

/** Exit code from a tool output: JSON metadata, or "Exit code: N" / "exited with code N" text. */
function exitOf(output: unknown): { exit: number | null; text: string } {
  const j = parseJson(output);
  if (j) {
    const code = j.metadata?.exit_code ?? j.exit_code;
    return { exit: typeof code === "number" ? code : null, text: typeof j.output === "string" ? j.output : text(j.content) };
  }
  const s = typeof output === "string" ? output : text(output);
  const m = /(?:Exit code:?|exited with code)\s*(-?\d+)/i.exec(s);
  return { exit: m ? Number(m[1]) : null, text: s };
}

/** Files named in an apply_patch body. */
export function patchFiles(patch: string): string[] {
  const files: string[] = [];
  for (const m of patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)) {
    const f = (m[1] ?? m[2] ?? "").trim();
    if (f) files.push(f);
  }
  return files;
}

const SKIP_USER = /^\s*<(?:environment_context|user_instructions|permissions|turn_aborted|user_shell_command)/;

export function parseCodexSession(lines: Iterable<string>, path = "<memory>"): Session | null {
  const calls: ApiCall[] = [];
  const events: Event[] = [];
  const turns: Turn[] = [];
  const pending = new Map<string, { cmd: string; cwd: string | null; t: string | null } | { patch: string[]; cwd: string | null; t: string | null }>();
  const cwds = new Set<string>();
  const branches = new Set<string>();
  let id: string | null = null;
  let cwd: string | null = null;
  let startedAt: string | null = null;
  let endedAt: string | null = null;
  let lastTotal = -1;
  let lastPrompt = "";
  let sawMeta = false;

  const abs = (f: string, base: string | null) => (isAbsolute(f) || !base ? f : resolve(base, f));
  const addPrompt = (p: string) => {
    const s = p.trim();
    if (!s || SKIP_USER.test(s) || s === lastPrompt) return;
    lastPrompt = s;
    turns.push({ prompt: s, startEvent: events.length, startCall: calls.length, finalText: "" });
  };
  const setFinal = (s: string) => {
    const last = turns[turns.length - 1];
    if (last && s.trim()) last.finalText = s;
  };

  for (const raw of lines) {
    if (!raw.trim()) continue;
    let line: Json;
    try {
      line = JSON.parse(raw);
    } catch {
      continue;
    }
    const t: string | null = typeof line.timestamp === "string" ? line.timestamp : null;
    if (t) {
      startedAt ??= t;
      endedAt = t;
    }
    const kind: string = line.payload && typeof line.type === "string" ? line.type : "legacy";
    const p: Json = line.payload ?? line;

    if (kind === "session_meta" || (kind === "legacy" && p.id && (p.instructions !== undefined || p.git))) {
      sawMeta = true;
      id ??= p.id ?? null;
      if (typeof p.cwd === "string") {
        cwd ??= p.cwd;
        cwds.add(p.cwd);
      }
      const b = p.git?.branch;
      if (typeof b === "string" && b && b !== "HEAD") branches.add(b);
      continue;
    }
    if (kind === "turn_context") {
      if (typeof p.cwd === "string") {
        cwd = p.cwd;
        cwds.add(p.cwd);
      }
      continue;
    }
    if (kind === "event_msg") {
      if (p.type === "token_count") {
        const last = p.info?.last_token_usage;
        const total = p.info?.total_token_usage?.total_tokens;
        if (last && total !== lastTotal) {
          lastTotal = total;
          const input = Number(last.input_tokens) || 0;
          const cached = Number(last.cached_input_tokens) || 0;
          const usage = { input: Math.max(0, input - cached), cacheWrite: 0, cacheRead: cached, output: Number(last.output_tokens) || 0 };
          calls.push({ t, usage, context: input });
        }
      } else if (p.type === "user_message" && typeof p.message === "string") addPrompt(p.message);
      else if (p.type === "agent_message" && typeof p.message === "string") setFinal(p.message);
      continue;
    }

    // response items (wrapped or legacy)
    const call = calls.length;
    switch (p.type) {
      case "message":
        if (p.role === "user") addPrompt(text(p.content));
        else if (p.role === "assistant") setFinal(text(p.content));
        break;
      case "function_call":
      case "custom_tool_call":
      case "local_shell_call": {
        const callId: string = p.call_id ?? p.id ?? "";
        const args = p.type === "local_shell_call" ? p.action : (parseJson(p.arguments) ?? {});
        const name: string = p.name ?? "shell";
        const workdir = typeof args?.workdir === "string" ? args.workdir : typeof args?.working_directory === "string" ? args.working_directory : cwd;
        if (name === "apply_patch") {
          const body =
            typeof p.input === "string" ? p.input : typeof args?.input === "string" ? args.input : typeof p.arguments === "string" ? p.arguments : "";
          pending.set(callId, { patch: patchFiles(body).map((f) => abs(f, workdir)), cwd: workdir, t });
        } else {
          const cmd = commandLine(args?.command ?? args?.cmd);
          if (cmd) pending.set(callId, { cmd, cwd: workdir, t });
          else events.push({ kind: "tool", t, cwd: workdir, call, name, outputTokens: 0 });
        }
        break;
      }
      case "function_call_output":
      case "custom_tool_call_output": {
        const what = pending.get(p.call_id);
        if (!what) break;
        pending.delete(p.call_id);
        const { exit, text: out } = exitOf(p.output);
        if ("patch" in what) {
          const failed = /^\s*(?:error|failed|apply_patch verification failed)/i.test(out) || (exit !== null && exit !== 0);
          if (!failed && what.patch.length) events.push({ kind: "edit", t: what.t, cwd: what.cwd, call, files: what.patch, via: "tool" });
        } else {
          events.push(...shellEvents({ t: what.t, cwd: what.cwd, call, cmd: what.cmd, exit, output: out }));
        }
        break;
      }
      default:
        break;
    }
  }

  if (!sawMeta && calls.length === 0 && turns.length === 0) return null;
  return {
    agent: "codex",
    id: id ?? basename(path, ".jsonl"),
    path,
    cwd,
    cwds: [...cwds],
    branch: [...branches][0] ?? null,
    branches: [...branches],
    startedAt,
    endedAt,
    costUSD: null,
    calls,
    events,
    turns,
  };
}
