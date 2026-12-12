#!/usr/bin/env node
import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { defaultClaudeDir, listClaudeSessionFiles, readClaudeSession } from "./adapters/claude-code.js";
import { lintCapsule } from "./format/lint.js";
import { computeStats } from "./stats/compute.js";
import { renderStats } from "./stats/render.js";
import { renderTimeline } from "./stats/timeline.js";
import type { Session } from "./session/types.js";
import { runStopHook } from "./hooks/stop.js";
import { replaceEvidence } from "./format/evidence.js";
import { ciCommands } from "./verify/ci.js";
import { verify } from "./verify/engine.js";
import { latestWorkingTreeChange, nestedWorktrees, otherRepoNames, projectInfo } from "./verify/project.js";
import { evidenceLines, renderVerify } from "./verify/render.js";
import { commandDir, eventInRepo, isInside } from "./verify/repo.js";
import { writeFile } from "node:fs/promises";
import { changedFiles, defaultBase } from "./gate/changes.js";
import { runGate } from "./gate/gate.js";
import { renderGate } from "./gate/render.js";
import { runPostEditHook } from "./hooks/postEdit.js";

const VERSION = "0.4.0";

const HELP = `shippanda ${VERSION}: ship super intelligent quality code with fewer tokens and less money

Usage:
  shippanda stats [--project <text>] [--since <YYYY-MM-DD>] [--json] [--dir <path>]
      Where your agent's tokens and money go, from local Claude Code logs.
  shippanda timeline [--session <id-prefix>] [--all] [--dir <path>]
      Edits vs. checks for one session (default: the latest).
  shippanda verify [--session <id-prefix>] [--since <YYYY-MM-DD>] [--capsule <file>]
                   [--fail-on contradicted|unverified] [--json] [--no-ci]
      Check the agent's "tests pass / typecheck / lint / build" claims and your CI
      commands against what actually ran after the last code change.
      Uses this repo's agent sessions from the last 7 days (on main/master: the latest).
      Reads .shippanda.json for project-specific check commands, if present.
  shippanda check [files...] [--base <ref>] [--warn-only] [--no-tools] [--json]
      Quality, security and reuse gate for changed code: duplicated code, secrets,
      and your own linters and scanners. Default: what this branch changed.
  shippanda hook post-edit
      Claude Code PostToolUse hook: runs the gate on every edit, feeds findings back.
  shippanda hook stop [--strict]
      Claude Code Stop hook: sends contradicted claims back to the agent.
  shippanda hook config
      Print the Claude Code settings snippet that installs both hooks.
  shippanda lint [files...]
      Validate Capsule files (default: .capsule/*.capsule.md).

Options:
  --dir <path>     Claude Code projects folder (default: ~/.claude/projects)
  -h, --help       Show help
  -v, --version    Show version

Everything runs locally. Nothing is uploaded.
`;

async function loadSessions(dir: string, project?: string, since?: string): Promise<Session[]> {
  const files = await listClaudeSessionFiles(dir);
  const sessions: Session[] = [];
  for (const f of files) {
    try {
      const s = await readClaudeSession(f);
      if (!s) continue;
      if (project && !(s.cwd ?? "").includes(project)) continue;
      if (since && (s.endedAt ?? "") < since) continue;
      sessions.push(s);
    } catch (e) {
      process.stderr.write(`skipped ${f}: ${(e as Error).message}\n`);
    }
  }
  return sessions;
}

async function cmdStats(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: "string" },
      project: { type: "string" },
      since: { type: "string" },
      json: { type: "boolean" },
    },
  });
  const sessions = await loadSessions(values.dir ?? defaultClaudeDir(), values.project, values.since);
  const report = computeStats(sessions);
  process.stdout.write(values.json ? JSON.stringify(report, null, 2) + "\n" : renderStats(report));
}

async function cmdTimeline(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { dir: { type: "string" }, session: { type: "string" }, all: { type: "boolean" } },
  });
  const files = await listClaudeSessionFiles(values.dir ?? defaultClaudeDir());
  let pick: string | undefined;
  if (values.session) {
    pick = files.find((f) => f.split("/").pop()?.startsWith(values.session ?? ""));
  } else {
    let newest = -1;
    for (const f of files) {
      const m = (await stat(f)).mtimeMs;
      if (m > newest) [newest, pick] = [m, f];
    }
  }
  if (!pick) {
    process.stderr.write(values.session ? `No session matching "${values.session}".\n` : "No sessions found.\n");
    process.exitCode = 1;
    return;
  }
  const s = await readClaudeSession(pick);
  if (!s) {
    process.stderr.write("Session has no readable activity.\n");
    process.exitCode = 1;
    return;
  }
  process.stdout.write(renderTimeline(s, { all: values.all ?? false }));
}

/** Directories a session worked in: its working directories plus `cd` targets of commands. */
function sessionDirs(sessions: Session[]): string[] {
  const dirs = new Set<string>();
  for (const s of sessions) {
    for (const d of s.cwds) dirs.add(d);
    for (const e of s.events) {
      const d = e.kind === "command" ? commandDir(e.cmd, e.cwd) : e.kind === "edit" && e.cmd ? commandDir(e.cmd, e.cwd) : null;
      if (d) dirs.add(d);
    }
  }
  return [...dirs];
}

const MAIN_BRANCHES = new Set(["main", "master", "trunk", "develop"]);

async function cmdVerify(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: "string" },
      session: { type: "string" },
      capsule: { type: "string" },
      "fail-on": { type: "string" },
      json: { type: "boolean" },
      "no-ci": { type: "boolean" },
      since: { type: "string" },
    },
  });
  const project = projectInfo(process.cwd());
  for (const e of project.configErrors) process.stderr.write(`.shippanda.json: ${e}\n`);
  const exclude = nestedWorktrees(project.root);
  const since = values.since ?? new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
  let sessions = (await loadSessions(values.dir ?? defaultClaudeDir(), undefined, values.session ? undefined : since)).filter(
    (s) =>
      s.cwds.some((d) => isInside(d, project.root) && !exclude.some((x) => isInside(d, x))) ||
      s.events.some((e) => eventInRepo(e, project.root, exclude)),
  );
  if (values.session) sessions = sessions.filter((s) => s.id.startsWith(values.session ?? ""));
  else {
    // Branch is only known for sessions that ran inside this repo; cross-repo sessions are kept.
    sessions = sessions.filter(
      (s) =>
        !project.branch ||
        !s.cwds.some((d) => isInside(d, project.root)) ||
        s.branches.length === 0 ||
        s.branches.includes(project.branch),
    );
    sessions.sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? ""));
    // On a long-lived branch, many sessions are unrelated tasks: use the latest one.
    if (project.branch && MAIN_BRANCHES.has(project.branch)) sessions = sessions.slice(-1);
  }
  if (sessions.length === 0) {
    process.stderr.write(
      `No agent sessions found for ${project.root}${project.branch ? ` on branch ${project.branch}` : ""}.\n` +
        "Run this inside the repo the agent worked in, or pick one with --session <id-prefix>.\n",
    );
    process.exitCode = 1;
    return;
  }
  const report = verify({
    sessions,
    scripts: project.scripts,
    ci: values["no-ci"] ? [] : ciCommands(project.root, project.scripts, project.config.ci),
    workingTreeChange: latestWorkingTreeChange(project.root, undefined, project.ignored),
    root: project.root,
    ignored: project.ignored,
    exclude,
    otherRepos: otherRepoNames(sessionDirs(sessions), project.root),
  });
  if (values.capsule) {
    const text = await readFile(values.capsule, "utf8");
    await writeFile(values.capsule, replaceEvidence(text, evidenceLines(report)));
  }
  const { claimSource: _omit, ...publicReport } = report;
  process.stdout.write(values.json ? JSON.stringify(publicReport, null, 2) + "\n" : renderVerify(report, project));
  if (values.capsule && !values.json) process.stdout.write(`Evidence written to ${values.capsule}\n`);
  const failOn = values["fail-on"];
  if (failOn === "contradicted" && report.summary.contradicted > 0) process.exitCode = 1;
  if (failOn === "unverified" && report.summary.contradicted + report.summary.unverified > 0) process.exitCode = 1;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

const HOOK_CONFIG = {
  hooks: {
    PostToolUse: [{ matcher: "Edit|Write|MultiEdit", hooks: [{ type: "command", command: "shippanda hook post-edit" }] }],
    Stop: [{ hooks: [{ type: "command", command: "shippanda hook stop" }] }],
  },
};

async function cmdHook(args: string[]) {
  const [name, ...rest] = args;
  if (name === "config") {
    process.stdout.write(
      "Add this to .claude/settings.json (project) or ~/.claude/settings.json (all projects).\n" +
        "Requires `npm i -g shippanda`.\n" +
        "  post-edit: checks every edit for duplicated code, secrets and your linters' errors.\n" +
        "  stop: stops the agent from finishing with test/build claims the log contradicts\n" +
        "        (add --strict to also block on CI checks that didn't run).\n\n" +
        JSON.stringify(HOOK_CONFIG, null, 2) +
        "\n",
    );
    return;
  }
  if (name !== "stop" && name !== "post-edit") {
    process.stderr.write(`Unknown hook "${name ?? ""}". Use: shippanda hook post-edit | stop | config\n`);
    process.exitCode = 2;
    return;
  }
  const { values } = parseArgs({ args: rest, options: { strict: { type: "boolean" } } });
  try {
    const input = JSON.parse((await readStdin()) || "{}");
    const out = name === "stop" ? await runStopHook(input, { strict: values.strict ?? false }) : await runPostEditHook(input);
    if (out) process.stdout.write(JSON.stringify(out) + "\n");
  } catch (e) {
    // A hook must never break the agent: report and carry on.
    process.stderr.write(`shippanda hook ${name}: ${(e as Error).message}\n`);
  }
}

async function cmdCheck(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      base: { type: "string" },
      json: { type: "boolean" },
      "warn-only": { type: "boolean" },
      "no-tools": { type: "boolean" },
    },
  });
  const project = projectInfo(process.cwd());
  for (const e of project.configErrors) process.stderr.write(`.shippanda.json: ${e}\n`);
  const base = values.base ?? defaultBase(project.root);
  const files = positionals.length
    ? positionals.map((f) => relative(project.root, resolve(process.cwd(), f)))
    : changedFiles(project.root, base);
  const result = await runGate({
    root: project.root,
    files,
    base,
    config: { ...project.config.gate, ...(values["warn-only"] ? { warnOnly: true } : {}) },
    ignored: project.ignored,
    noTools: values["no-tools"] ?? false,
  });
  const shortBase = /^[0-9a-f]{40}$/.test(base) ? base.slice(0, 7) : base;
  process.stdout.write(values.json ? JSON.stringify(result, null, 2) + "\n" : renderGate(result, { base: shortBase }));
  if (result.findings.some((f) => f.level === "fail")) process.exitCode = 1;
}

async function cmdLint(files: string[]) {
  if (files.length === 0) {
    try {
      files = (await readdir(".capsule")).filter((f) => f.endsWith(".capsule.md")).map((f) => join(".capsule", f));
    } catch {
      /* no .capsule folder */
    }
    if (files.length === 0) {
      process.stderr.write("No capsule files found (looked in .capsule/*.capsule.md).\n");
      process.exitCode = 1;
      return;
    }
  }
  let errors = 0;
  for (const f of files) {
    const diags = lintCapsule(await readFile(f, "utf8"));
    for (const d of diags) {
      if (d.severity === "error") errors++;
      process.stdout.write(`${f}:${d.line}  ${d.severity === "error" ? "error  " : "warning"}  ${d.message}\n`);
    }
    if (diags.length === 0) process.stdout.write(`${f}  ok\n`);
  }
  if (errors) process.exitCode = 1;
}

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
    case "-v":
    case "--version":
      process.stdout.write(VERSION + "\n");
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
