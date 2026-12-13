#!/usr/bin/env node
import { cmdCapsule } from "./commands/capsule.js";
import { cmdCheck } from "./commands/check.js";
import { cmdPr, cmdShip, cmdReview } from "./commands/handoff.js";
import { cmdHook } from "./commands/hook.js";
import { cmdInit } from "./commands/init.js";
import { cmdLint } from "./commands/lint.js";
import { cmdProve } from "./commands/prove.js";
import { cmdRun } from "./commands/run.js";
import { cmdStats, cmdTimeline } from "./commands/stats.js";
import { cmdVerify } from "./commands/verify.js";

const VERSION = "0.6.0";

const HELP = `shippanda ${VERSION}: ship super intelligent quality code with fewer tokens and less money

Usage:
  shippanda stats [--project <text>] [--since <YYYY-MM-DD>] [--json] [--dir <path>]
      Where your agent's tokens and money go, from local Claude Code logs.
  shippanda timeline [--session <id-prefix>] [--all] [--dir <path>]
      Edits vs. checks for one session (default: the latest).
  shippanda verify [--session <id-prefix>] [--since <YYYY-MM-DD>] [--capsule <file>]
                   [--fail-on contradicted|unverified] [--json] [--no-ci]
                   [--rerun [--rerun-timeout <minutes>]]
      Check the agent's "tests pass / typecheck / lint / build" claims and your CI
      commands against what actually ran after the last code change. --rerun runs the
      repo's own command (from CI, package scripts or .shippanda.json) for each check
      the log can't prove, and judges again; those results are marked "re-run".
      Uses this repo's agent sessions from the last 7 days (on main/master: the latest).
      Reads .shippanda.json for project-specific check commands, if present.
  shippanda check [files...] [--base <ref>] [--warn-only] [--no-tools] [--json]
      Quality, security and reuse gate for changed code: duplicated code, secrets,
      and your own linters and scanners. Default: what this branch changed.
  shippanda capsule [show | new --task "…" | import [--from <spec>] | compile | save | path]
      This branch's task memory (.capsule/<branch>.capsule.md): show what a new session
      loads, create one, import acceptance criteria from a Spec Kit, OpenSpec or Kiro spec
      (also runs on new), find existing code and libraries to reuse (compile; also runs
      on new), or refresh file outlines and evidence (save).
  shippanda pr [--base <ref>] [--post]
      A receipt for reviewers: the task, what was proven, what the gate found, and
      changes the task doesn't explain. --post adds it to the branch's pull request
      (through your own gh CLI), updating ShipPanda's earlier comment.
  shippanda ship [--base <ref>] [--strict] [--audit] [--post] [--summary <file>]
      The merge gate: fails on secrets, lint errors, failing acceptance-criterion tests,
      contradicted claims and broken capsules; warns on what's unproven. --strict also
      fails on copied code, drift and criteria with no test. --audit also checks
      dependencies with npm audit, pip-audit, composer audit or osv-scanner (needs the
      network). Exit 1 = not ready.
  shippanda run "<task>" --budget <dollars> [--attempts 4] [--model <m>] [--permission-mode <mode>]
                [--timeout <min>] [--check-timeout <min>] [--wait-on-limit <min>] [-- <agent args>]
      Works on the task with Claude Code (headless) until ShipPanda's own checks pass,
      within a hard budget. Each attempt is a fresh session from the task capsule;
      ShipPanda re-runs your checks itself and sends what still fails to the next one.
      Crashes and usage limits restart from the capsule. Exit 1 = not done.
  shippanda prove <test-file> [--name "<test name>"] [--base <ref>] [--cmd "<command with {file}>"]
                  [--criterion <id>] [--json]
      Regression proof: runs the test on the code from before the task (a temporary
      worktree at --base, default: where the branch started) and on your code now.
      Proven only if it fails before and passes now. Your checkout isn't touched.
      Writes the result to the task capsule's Evidence. Exit 1 unless proven.
  shippanda review [--base <ref>] [--run "<command>" | --import <file>] [--max-diff-lines <n>] [--trust]
      A compact brief for an independent reviewer: task, decisions, findings and diff,
      without the coding agent's conversation. --run pipes it to a command you choose
      (or your configured reviewer); --import reads an answer you saved.
      Findings are recorded for this diff: high ones fail ship. A reviewer command from
      the repo's .shippanda.json runs only after you approve it with --trust.
  shippanda init [--file <CLAUDE.md|AGENTS.md>] [--hooks | --auto-restart] [--skill] [--user] [--print]
      Add a few lines to CLAUDE.md / AGENTS.md that point the agent at ShipPanda's checks.
      --hooks merges the hooks and automatic restart into .claude/settings.json; with the
      plugin, use --auto-restart (the one setting a plugin can't set). --skill adds the
      workflow skill. --user writes to ~/.claude instead of the project.
  shippanda hook session-start | post-edit | pre-compact | stop [--strict]
      Claude Code hooks: reload the capsule at session start, check every edit, save the
      capsule before compaction, and check claims (and save the task) when the agent stops.
  shippanda hook config
      Print the Claude Code settings snippet that installs all hooks.
  shippanda lint [files...]
      Validate Capsule files (default: .capsule/*.capsule.md).

Options:
  --dir <path>     Claude Code projects folder (default: ~/.claude/projects)
  -h, --help       Show help
  -v, --version    Show version

Everything runs locally. Nothing is uploaded.
`;

async function main(argv: string[]) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "stats":
      return cmdStats(rest);
    case "timeline":
      return cmdTimeline(rest);
    case "lint":
      return cmdLint(rest);
    case "verify":
      return cmdVerify(rest);
    case "hook":
      return cmdHook(rest);
    case "check":
      return cmdCheck(rest);
    case "capsule":
      return cmdCapsule(rest);
    case "pr":
      return cmdPr(rest);
    case "ship":
      return cmdShip(rest);
    case "review":
      return cmdReview(rest);
    case "prove":
      return cmdProve(rest);
    case "run":
      return cmdRun(rest);
    case "init":
      return cmdInit(rest);
    case "-v":
    case "--version":
      process.stdout.write(`${VERSION}\n`);
      return;
    case undefined:
    case "-h":
    case "--help":
    case "help":
      process.stdout.write(HELP);
      return;
    default:
      process.stderr.write(`Unknown command "${cmd}".\n\n${HELP}`);
      process.exitCode = 2;
  }
}

main(process.argv.slice(2)).catch((e) => {
  process.stderr.write(`shippanda: ${(e as Error).message}\n`);
  process.exitCode = 1;
});
