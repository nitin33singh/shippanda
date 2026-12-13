#!/usr/bin/env node
// A stand-in for `claude -p` in tests: no model, no network. Each run follows the
// next step of the plan in $FAKE_PLAN (comma-separated), counted in $FAKE_STATE:
//   break  edit src/value.txt to a wrong value, report success
//   fix    edit src/value.txt to the right value, report success
//   crash  exit 1 without a result
//   limit  report a usage-limit error
// It records each prompt it gets and writes a minimal session log where
// ShipPanda looks for it ($FAKE_LOGS/<session-id>.jsonl).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const arg = (name) => args[args.indexOf(name) + 1];
const id = arg("--session-id");
const prompt = arg("-p");
const max = Number(arg("--max-budget-usd"));
const state = process.env.FAKE_STATE;
const n = existsSync(state) ? Number(readFileSync(state, "utf8")) : 0;
writeFileSync(state, String(n + 1));
appendFileSync(process.env.FAKE_PROMPTS, `=== run ${n + 1} (max $${max})\n${prompt}\n`);
const step = (process.env.FAKE_PLAN ?? "fix").split(",")[n] ?? "fix";

const cwd = process.cwd();
const ts = () => new Date().toISOString();
const line = (o) => JSON.stringify({ cwd, gitBranch: "feat/x", sessionId: id, timestamp: ts(), ...o });
mkdirSync(process.env.FAKE_LOGS, { recursive: true });
const log = [line({ type: "user", message: { role: "user", content: "task" } })];
const usage = { input_tokens: 10, cache_creation_input_tokens: 1000, cache_read_input_tokens: 5000, output_tokens: 200 };
const result = (o) => process.stdout.write(`${JSON.stringify({ type: "result", session_id: id, usage, ...o })}\n`);
process.stdout.write(`${JSON.stringify({ type: "system", subtype: "init", session_id: id })}\n`);

if (step === "break" || step === "fix") {
  writeFileSync(join(cwd, "src/value.txt"), step === "fix" ? "right\n" : "wrong\n");
  log.push(
    line({
      type: "assistant",
      message: {
        id: `m${n}`,
        role: "assistant",
        usage,
        content: [{ type: "tool_use", id: `t${n}`, name: "Write", input: { file_path: join(cwd, "src/value.txt"), content: "x" } }],
      },
    }),
  );
  log.push(line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `t${n}`, content: "ok" }] } }));
  writeFileSync(join(process.env.FAKE_LOGS, `${id}.jsonl`), `${log.join("\n")}\n`);
  result({ subtype: "success", is_error: false, total_cost_usd: Math.min(0.3, max), result: "Done. All tests pass." });
  process.exit(0);
}
writeFileSync(join(process.env.FAKE_LOGS, `${id}.jsonl`), `${log.join("\n")}\n`);
if (step === "limit") {
  result({ subtype: "error_during_execution", is_error: true, total_cost_usd: 0.01, result: "Claude usage limit reached. Your limit will reset at 5pm." });
  process.exit(1);
}
process.stderr.write("fake agent: crashed\n");
process.exit(1);
