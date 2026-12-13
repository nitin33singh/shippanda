import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { onPath } from "../gate/tools.js";
import { projectInfo } from "../project/project.js";
import { runTask } from "../run/harness.js";

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export async function cmdRun(args: string[]) {
  const dash = args.indexOf("--");
  const own = dash >= 0 ? args.slice(0, dash) : args;
  const extraArgs = dash >= 0 ? args.slice(dash + 1) : [];
  const { values, positionals } = parseArgs({
    args: own,
    allowPositionals: true,
    options: {
      budget: { type: "string" },
      attempts: { type: "string" },
      model: { type: "string" },
      "permission-mode": { type: "string" },
      timeout: { type: "string" },
      "check-timeout": { type: "string" },
      "wait-on-limit": { type: "string" },
      agent: { type: "string" },
    },
  });
  const task = positionals.join(" ").trim();
  const budget = Number(values.budget);
  const num = (v: string | undefined, d: number) => {
    const n = Number(v ?? d);
    return Number.isFinite(n) && n >= 0 ? n : Number.NaN;
  };
  const attempts = num(values.attempts, 4);
  const timeoutMin = num(values.timeout, 60);
  const checkMin = num(values["check-timeout"], 10);
  const waitMin = num(values["wait-on-limit"], 0);
  const usage = 'Usage: shippanda run "<task>" --budget <dollars> [--attempts 4] [--model <m>] [--permission-mode <mode>] [-- <agent args>]\n';
  if (!task) {
    process.stderr.write(usage);
    process.exitCode = 2;
    return;
  }
  if (!values.budget || !Number.isFinite(budget) || budget <= 0) {
    process.stderr.write(`shippanda run needs a budget, so a run can never cost more than you chose: --budget 5 for $5.\n${usage}`);
    process.exitCode = 2;
    return;
  }
  if ([attempts, timeoutMin, checkMin, waitMin].some(Number.isNaN) || attempts < 1 || timeoutMin <= 0 || checkMin <= 0) {
    process.stderr.write(`shippanda run: --attempts, --timeout and --check-timeout must be positive numbers.\n${usage}`);
    process.exitCode = 2;
    return;
  }
  const agent = (values.agent ?? process.env.SHIPPANDA_AGENT ?? "claude").split(/\s+/).filter(Boolean);
  const bin = agent[0] ?? "claude";
  if (!(bin.includes("/") ? existsSync(bin) : onPath(bin))) {
    process.stderr.write(`shippanda run: can't find the agent program "${bin}". Install Claude Code, or pass --agent <command>.\n`);
    process.exitCode = 2;
    return;
  }
  const project = projectInfo(process.cwd());
  for (const e of project.configErrors) process.stderr.write(`.shippanda.json: ${e}\n`);

  const controller = new AbortController();
  const onInt = () => {
    process.stderr.write("\nStopping after this step… (Ctrl-C again to quit now)\n");
    controller.abort();
    process.once("SIGINT", () => process.exit(130));
  };
  process.once("SIGINT", onInt);
  const log = (l: string) => process.stderr.write(`${l}\n`);
  log(`ShipPanda run: up to ${attempts} attempt(s), budget $${budget.toFixed(2)}`);
  const r = await runTask(project, {
    task,
    budgetUsd: budget,
    attempts,
    agent,
    model: values.model,
    permissionMode: values["permission-mode"],
    extraArgs,
    attemptTimeoutMs: timeoutMin * 60_000,
    checkTimeoutMs: checkMin * 60_000,
    waitOnLimitMin: waitMin,
    signal: controller.signal,
    log,
  });
  process.removeListener("SIGINT", onInt);

  const why = {
    done: "done ✔",
    attempts: "not done: no attempts left",
    budget: "not done: the budget is used up",
    limit: "paused: usage limit reached",
    aborted: "stopped by you",
  }[r.reason];
  const lines = [
    "",
    `ShipPanda run: ${why} · ${r.attempts.length} attempt(s) · $${r.spentUsd.toFixed(2)} of $${budget.toFixed(2)}${r.attempts.some((a) => !a.costKnown) ? " (includes unreported costs counted at their cap)" : ""}`,
  ];
  for (const a of r.attempts) {
    const t = a.tokens ? `${k(a.tokens.input + a.tokens.cacheRead + a.tokens.cacheWrite)} in / ${k(a.tokens.output)} out` : "tokens not reported";
    lines.push(
      `  ${a.n}. ${a.outcome.padEnd(8)} $${a.costUsd.toFixed(2).padStart(6)}  ${t}  ${a.problems.length ? `${a.problems.length} problem(s) left` : "checks pass"}`,
    );
  }
  lines.push(`Capsule: ${r.capsule}`);
  if (!r.done && r.reason !== "aborted")
    lines.push(
      "Run the same command again to continue: the next session starts from the capsule, which now lists what still fails, not from the old conversation.",
    );
  if (r.recordPath) lines.push(`Run record (tokens and cost per attempt): ${r.recordPath}`);
  process.stdout.write(`${lines.join("\n")}\n`);
  process.exitCode = r.done ? 0 : 1;
}
