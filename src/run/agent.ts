/**
 * Runs one headless agent session (Claude Code's `claude -p`) and reports how
 * it ended and what it cost. Reads the agent's JSON event stream only for the
 * final result; never prints the agent's output.
 */
import { spawn } from "node:child_process";

export type Outcome = "finished" | "turns" | "budget" | "limit" | "crashed" | "timeout" | "aborted";

export interface AgentTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface AgentRun {
  outcome: Outcome;
  /** Dollars the agent reported, or null when it stopped without a result. */
  costUsd: number | null;
  tokens: AgentTokens | null;
  ms: number;
  exit: number | null;
}

export interface AgentOptions {
  /** The agent program and its leading arguments, e.g. ["claude"]. */
  command: string[];
  prompt: string;
  cwd: string;
  sessionId: string;
  maxBudgetUsd: number;
  model?: string;
  permissionMode?: string;
  extraArgs?: string[];
  timeoutMs: number;
  signal?: AbortSignal;
}

/** Messages that mean the account hit a usage or rate limit, not that the work failed. */
const LIMIT = /usage limit|rate[ -]limit|limit (?:reached|exceeded)|limit will reset|resets? at|too many requests|\b429\b|quota/i;

export function agentArgs(o: AgentOptions): string[] {
  return [
    ...o.command.slice(1),
    "-p",
    o.prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--session-id",
    o.sessionId,
    "--max-budget-usd",
    o.maxBudgetUsd.toFixed(2),
    ...(o.model ? ["--model", o.model] : []),
    ...(o.permissionMode ? ["--permission-mode", o.permissionMode] : []),
    ...(o.extraArgs ?? []),
  ];
}

/** How a run ended, from its final result event (if any), exit code and error text. */
export function classify(result: any | null, exit: number | null, errText: string): Outcome {
  const text = `${typeof result?.result === "string" ? result.result : ""}\n${errText}`;
  if (result) {
    const sub = String(result.subtype ?? "");
    if (/budget/i.test(sub)) return "budget";
    if (sub === "error_max_turns") return "turns";
    if (!result.is_error && sub === "success") return "finished";
    if (LIMIT.test(text)) return "limit";
    return /budget/i.test(text) ? "budget" : "crashed";
  }
  if (LIMIT.test(text)) return "limit";
  return "crashed";
}

function tokensOf(usage: any): AgentTokens | null {
  if (!usage || typeof usage !== "object") return null;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    input: n(usage.input_tokens),
    output: n(usage.output_tokens),
    cacheRead: n(usage.cache_read_input_tokens),
    cacheWrite: n(usage.cache_creation_input_tokens),
  };
}

export function runAgent(o: AgentOptions): Promise<AgentRun> {
  const started = Date.now();
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(o.command[0] ?? "claude", agentArgs(o), { cwd: o.cwd, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      resolve({ outcome: "crashed", costUsd: null, tokens: null, ms: 0, exit: null });
      return;
    }
    let result: any = null;
    let buf = "";
    let errTail = "";
    let timedOut = false;
    let aborted = false;
    const onLine = (line: string) => {
      if (!line.startsWith("{")) return;
      try {
        const ev = JSON.parse(line);
        if (ev?.type === "result") result = ev;
      } catch {
        /* not an event */
      }
    };
    child.stdout?.on("data", (d: Buffer) => {
      buf += d.toString("utf8");
      let i = buf.indexOf("\n");
      while (i >= 0) {
        onLine(buf.slice(0, i).trim());
        buf = buf.slice(i + 1);
        i = buf.indexOf("\n");
      }
      if (buf.length > 8 * 1024 * 1024) buf = ""; // one absurdly long line: drop it rather than grow forever
    });
    child.stderr?.on("data", (d: Buffer) => {
      errTail = (errTail + d.toString("utf8")).slice(-4096);
    });
    const kill = () => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5000).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, o.timeoutMs);
    const onAbort = () => {
      aborted = true;
      kill();
    };
    o.signal?.addEventListener("abort", onAbort, { once: true });
    const done = (exit: number | null) => {
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", onAbort);
      if (buf.trim()) onLine(buf.trim());
      const outcome: Outcome = aborted ? "aborted" : timedOut ? "timeout" : classify(result, exit, errTail);
      const cost = typeof result?.total_cost_usd === "number" ? result.total_cost_usd : null;
      resolve({ outcome, costUsd: cost, tokens: tokensOf(result?.usage), ms: Date.now() - started, exit });
    };
    child.on("error", () => done(null));
    child.on("close", (code) => done(code));
  });
}
