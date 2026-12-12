/** Builds synthetic Claude Code JSONL lines for tests. No real session data. */

let n = 0;
const ts = (s: number) => new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString();

export interface Builder {
  lines: string[];
  prompt(text: string): Builder;
  call(context: number, opts?: { output?: number; text?: string }): Builder;
  tool(name: string, input: Record<string, unknown>, result?: { text?: string; error?: boolean; interrupted?: boolean }): Builder;
  bash(command: string, result?: { text?: string; exit?: number; interrupted?: boolean }): Builder;
  cost(usd: number): Builder;
  jsonl(): string;
}

export function session(opts: { cwd?: string; branch?: string; id?: string } = {}): Builder {
  const base = { cwd: opts.cwd ?? "/work/app", gitBranch: opts.branch ?? "feat/x", sessionId: opts.id ?? "sess-1" };
  let sec = 0;
  const lines: string[] = [];
  const push = (o: Record<string, unknown>) => lines.push(JSON.stringify({ ...base, timestamp: ts(sec++), ...o }));
  const b: Builder = {
    lines,
    prompt(text) {
      push({ type: "user", message: { role: "user", content: text } });
      return b;
    },
    call(context, o = {}) {
      const id = `msg_${++n}`;
      const usage = { input_tokens: 2, cache_creation_input_tokens: 1000, cache_read_input_tokens: context - 1002, output_tokens: o.output ?? 100 };
      push({ type: "assistant", message: { id, role: "assistant", usage, content: o.text ? [{ type: "text", text: o.text }] : [] } });
      return b;
    },
    tool(name, input, r = {}) {
      const id = `tu_${++n}`;
      push({ type: "assistant", message: { id: `msg_${++n}`, role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
      push({
        type: "user",
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: r.text ?? "ok", is_error: !!r.error }] },
        ...(r.interrupted ? { toolUseResult: { interrupted: true } } : {}),
      });
      return b;
    },
    bash(command, r = {}) {
      const exit = r.exit ?? 0;
      return b.tool(
        "Bash",
        { command },
        { text: exit ? `Exit code ${exit}\n${r.text ?? "failed"}` : (r.text ?? "ok"), error: exit !== 0, interrupted: r.interrupted },
      );
    },
    cost(usd) {
      lines.push(JSON.stringify({ type: "cost-state", sessionId: base.sessionId, totalCostUSD: usd }));
      return b;
    },
    jsonl: () => lines.join("\n"),
  };
  return b;
}
