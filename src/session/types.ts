/**
 * Normalized session schema. Every agent adapter converts its own log format
 * into this shape; all analysis runs on it, so vendor format changes stay
 * inside the adapters.
 */

/** "shippanda" = checks ShipPanda ran itself (verify --rerun), never an agent's work. */
export type Agent = "claude-code" | "codex" | "shippanda";

export interface Usage {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

/** One model API call. `context` = input + cacheWrite + cacheRead tokens. */
export interface ApiCall {
  t: string | null;
  usage: Usage;
  context: number;
}

interface EventBase {
  t: string | null;
  /** Working directory when the event happened. */
  cwd: string | null;
  /** Number of API calls completed when this event happened. */
  call: number;
}

export type Event =
  /** `via: "shell"` = a write detected in a shell command; files may be unknown. */
  | (EventBase & { kind: "edit"; files: string[]; via: "tool" | "shell"; /** The shell command, for shell edits. */ cmd?: string })
  | (EventBase & { kind: "read"; files: string[]; outputTokens: number })
  | (EventBase & {
      kind: "command";
      cmd: string;
      /** null = unknown (e.g. interrupted). Unknown never counts as success. */
      exit: number | null;
      outputTokens: number;
      /** Last part of the command output, kept in memory only for pass/fail signals. Never printed. */
      outputTail: string;
    })
  | (EventBase & { kind: "tool"; name: string; outputTokens: number });

export interface Turn {
  /** The user's prompt. Kept in memory only; never printed by stats. */
  prompt: string;
  /** Index into `events` where this turn starts. */
  startEvent: number;
  /** Index into `calls` where this turn starts. */
  startCall: number;
  /** Last assistant text in the turn (the agent's summary). */
  finalText: string;
}

export interface Session {
  agent: Agent;
  id: string;
  path: string;
  /** First working directory seen in the log. */
  cwd: string | null;
  /** Every working directory seen in the log (sessions can move between folders). */
  cwds: string[];
  /** First git branch seen (null if unknown). */
  branch: string | null;
  /** Every git branch seen in the log. */
  branches: string[];
  startedAt: string | null;
  endedAt: string | null;
  /** Total cost reported by the agent, if it records one. */
  costUSD: number | null;
  calls: ApiCall[];
  events: Event[];
  turns: Turn[];
}
