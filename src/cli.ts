#!/usr/bin/env node
import { appendFile, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { defaultClaudeDir, listClaudeSessionFiles, readClaudeSession } from "./adapters/claude-code.js";
import { branchSessions, loadSessions, verifyProject } from "./verify/sessions.js";

const onSkip = (f: string, e: Error) => process.stderr.write(`skipped ${f}: ${e.message}\n`);
import { lintCapsule } from "./format/lint.js";
import { computeStats } from "./stats/compute.js";
import { renderStats } from "./stats/render.js";
import { renderTimeline } from "./stats/timeline.js";
import { runStopHook } from "./hooks/stop.js";
import { replaceEvidence } from "./format/evidence.js";
import { type ProjectInfo, projectInfo } from "./verify/project.js";
import { evidenceLines, renderVerify } from "./verify/render.js";
import { ciCommands } from "./verify/ci.js";
import type { VerifyReport } from "./verify/engine.js";
import { planRerun, rerunSession, runRerun, tagRerun } from "./verify/rerun.js";
import { proofLine, proveRegression } from "./verify/regression.js";
import type { Session } from "./session/types.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { RULES, mergeSettings, readSettings, rulesBlock, rulesTargets, writeRules } from "./init.js";
import { changedFiles, defaultBase } from "./gate/changes.js";
import { runGate } from "./gate/gate.js";
import { gateEvidence, renderGate } from "./gate/render.js";
import { runPostEditHook } from "./hooks/postEdit.js";
import { DEFAULT_CHECKPOINT_TOKENS, autoCompactWindow, runPreCompactHook, runSessionStartHook } from "./hooks/memory.js";
import { branchSlug, defaultCapsulePath, findCapsule, headCommit, newCapsule, replaceSection, sectionLines } from "./memory/capsuleFile.js";
import { applyCandidates, compileContext, contextLines, taskText } from "./memory/compile.js";
import { loadCapsule } from "./memory/load.js";
import { findSpec, importCriteria } from "./memory/specs.js";
import { saveCapsule } from "./memory/save.js";
import { buildHandoff } from "./handoff/build.js";
import { postReceipt } from "./handoff/github.js";
import { reviewBrief, reviewDiff } from "./handoff/review.js";
import { currentReviewEvidence, parseReview, runReviewer, storeReview } from "./handoff/reviewResult.js";
import { renderShip, shipDecision } from "./handoff/ship.js";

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
  shippanda prove <test-file> [--name "<test name>"] [--base <ref>] [--cmd "<command with {file}>"]
                  [--criterion <id>] [--json]
      Regression proof: runs the test on the code from before the task (a temporary
      worktree at --base, default: where the branch started) and on your code now.
      Proven only if it fails before and passes now. Your checkout isn't touched.
      Writes the result to the task capsule's Evidence. Exit 1 unless proven.
  shippanda review [--base <ref>] [--run "<command>" | --import <file>] [--max-diff-lines <n>]
      A compact brief for an independent reviewer: task, decisions, findings and diff,
      without the coding agent's conversation. --run pipes it to a command you choose
      (or review.command in .shippanda.json); --import reads an answer you saved.
      Findings are recorded for this diff: high ones fail ship.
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
  const sessions = await loadSessions({ dir: values.dir, project: values.project, since: values.since, onSkip });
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
      rerun: { type: "boolean" },
      "rerun-timeout": { type: "string" },
    },
  });
  const project = projectInfo(process.cwd());
  for (const e of project.configErrors) process.stderr.write(`.shippanda.json: ${e}\n`);
  const since = values.since ?? new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
  const sessions = branchSessions(await loadSessions({ dir: values.dir, since: values.session ? undefined : since, onSkip }), project, values.session);
  if (sessions.length === 0) {
    process.stderr.write(
      `No agent sessions found for ${project.root}${project.branch ? ` on branch ${project.branch}` : ""}.\n` +
        "Run this inside the repo the agent worked in, or pick one with --session <id-prefix>.\n",
    );
    process.exitCode = 1;
    return;
  }
  const capsulePath = values.capsule ? relative(project.root, resolve(values.capsule)) : undefined;
  let report = verifyProject(sessions, project, { noCi: values["no-ci"], capsulePath });
  if (values.rerun) report = await withRerun(report, sessions, project, { noCi: values["no-ci"], capsulePath, timeoutMin: values["rerun-timeout"], quiet: values.json });

  if (values.capsule) {
    const text = await readFile(values.capsule, "utf8");
    await writeFile(values.capsule, replaceEvidence(text, [...evidenceLines(report), ...(await fullGateEvidence(project))]));
  }
  const { claimSource: _omit, ...publicReport } = report;
  process.stdout.write(values.json ? JSON.stringify(publicReport, null, 2) + "\n" : renderVerify(report, project));
  if (values.capsule && !values.json) process.stdout.write(`Evidence written to ${values.capsule}\n`);
  const failOn = values["fail-on"];
  if (failOn === "contradicted" && report.summary.contradicted > 0) process.exitCode = 1;
  if (failOn === "unverified" && report.summary.contradicted + report.summary.unverified > 0) process.exitCode = 1;
}

/** Runs the repo's own commands for checks the log can't prove, and judges again with those results. */
async function withRerun(
  report: VerifyReport,
  sessions: Session[],
  project: ProjectInfo,
  opts: { noCi?: boolean; capsulePath?: string; timeoutMin?: string; quiet?: boolean },
): Promise<VerifyReport> {
  const ci = opts.noCi ? [] : ciCommands(project.root, project.scripts, project.config.ci);
  const steps = planRerun(report, project, ci);
  if (steps.length === 0) {
    if (!opts.quiet) process.stderr.write("Nothing to re-run: every check a claim or CI depends on is already settled, or the repo defines no command for it.\n");
    return report;
  }
  const minutes = Number(opts.timeoutMin ?? 10);
  const results = await runRerun(steps, project.root, {
    timeoutMs: (Number.isFinite(minutes) && minutes > 0 ? minutes : 10) * 60_000,
    onStep: (s) => !opts.quiet && process.stderr.write(`Re-running ${s.checks.join(" + ")}: ${s.cmd}\n`),
  });
  if (!opts.quiet)
    for (const r of results)
      process.stderr.write(`  ${r.timedOut ? "timed out" : r.exit === 0 ? "exit 0" : `exit ${r.exit}`} after ${Math.round(r.ms / 1000)}s\n`);
  const again = verifyProject([...sessions, rerunSession(results, project.root)], project, {
    noCi: opts.noCi,
    capsulePath: opts.capsulePath,
    claimText: report.claimSource,
  });
  return tagRerun(again, results);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

const HOOK_CONFIG = {
  hooks: {
    SessionStart: [{ hooks: [{ type: "command", command: "shippanda hook session-start" }] }],
    PostToolUse: [{ matcher: "Edit|Write|MultiEdit", hooks: [{ type: "command", command: "shippanda hook post-edit" }] }],
    PreCompact: [{ hooks: [{ type: "command", command: "shippanda hook pre-compact" }] }],
    Stop: [{ hooks: [{ type: "command", command: "shippanda hook stop" }] }],
  },
};

const HOOKS = ["session-start", "post-edit", "pre-compact", "stop"];

async function cmdHook(args: string[]) {
  const [name, ...rest] = args;
  if (name === "config") {
    const project = projectInfo(process.cwd());
    const config = {
      env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(autoCompactWindow(project.config.memory.checkpointTokens ?? DEFAULT_CHECKPOINT_TOKENS)) },
      ...HOOK_CONFIG,
    };
    process.stdout.write(
      "Add this to .claude/settings.json (project) or ~/.claude/settings.json (all projects).\n" +
        "Requires `npm i -g shippanda`.\n" +
        "  session-start: reloads this branch's task capsule, so a fresh session starts small.\n" +
        "  post-edit:     checks every edit for copied code, secrets and your linters' errors.\n" +
        "  pre-compact:   saves the capsule's facts before the context is compacted, and keeps\n" +
        "                 the compaction summary tiny, since the capsule holds the task.\n" +
        "  stop:          stops the agent from finishing with claims the log contradicts\n" +
        "                 (add --strict to also block on CI checks that didn't run), and asks it\n" +
        "                 to save the task to the capsule when the context gets large.\n" +
        `  env:           CLAUDE_CODE_AUTO_COMPACT_WINDOW makes Claude Code compact on its own\n` +
        `                 a little after the checkpoint, so the session restarts lean from the\n` +
        `                 capsule without you typing /clear. Remove it to keep Claude Code's default.\n\n` +
        JSON.stringify(config, null, 2) +
        "\n",
    );
    return;
  }
  if (!name || !HOOKS.includes(name)) {
    process.stderr.write(`Unknown hook "${name ?? ""}". Use: shippanda hook ${HOOKS.join(" | ")} | config\n`);
    process.exitCode = 2;
    return;
  }
  const { values } = parseArgs({ args: rest, options: { strict: { type: "boolean" } } });
  try {
    const input = JSON.parse((await readStdin()) || "{}");
    const out =
      name === "stop"
        ? await runStopHook(input, { strict: values.strict ?? false })
        : name === "post-edit"
          ? await runPostEditHook(input)
          : name === "session-start"
            ? runSessionStartHook(input)
            : await runPreCompactHook(input);
    // PreCompact's plain output becomes the compaction summary's instructions; the others answer in JSON.
    if (out) process.stdout.write(typeof out === "string" ? out + "\n" : JSON.stringify(out) + "\n");
  } catch (e) {
    // A hook must never break the agent: report and carry on.
    process.stderr.write(`shippanda hook ${name}: ${(e as Error).message}\n`);
  }
}

/** Quality, security and reuse evidence from a full gate run on the branch's changes. */
async function fullGateEvidence(project: ProjectInfo): Promise<string[]> {
  const base = defaultBase(project.root);
  const r = await runGate({ root: project.root, files: changedFiles(project.root, base), base, config: project.config.gate, ignored: project.ignored });
  return [...gateEvidence(r, { duplicatesChecked: project.config.gate.duplicates !== "off" }), ...currentReviewEvidence(project.root, base)];
}

/** Adds the branch's spec criteria (Spec Kit, OpenSpec, Kiro) to the capsule. Returns whether a spec was found. */
function importSpecInto(project: ProjectInfo, path: string, from: string | undefined, quiet: boolean): boolean {
  const spec = findSpec(project.root, project.branch, from ? relative(project.root, resolve(from)) : undefined);
  if (!spec) {
    if (!quiet) process.stderr.write("No spec found for this branch (specs/, openspec/changes/ or .kiro/specs/). Point to one with --from <file>.\n");
    return false;
  }
  const full = join(project.root, path);
  const r = importCriteria(readFileSync(full, "utf8"), spec);
  writeFileSync(full, r.text);
  process.stdout.write(`Imported ${r.added} acceptance criteria from ${spec.files.join(", ")} (${spec.kind}).\n`);
  return true;
}

/** Finds reuse candidates for the task and writes them into the capsule's Context. */
function compileInto(project: ProjectInfo, path: string | null, task: string, opts: { max?: string; dryRun?: boolean }) {
  const max = Number(opts.max ?? 8);
  const c = compileContext(project.root, task, { max: Number.isInteger(max) && max > 0 ? max : 8, ignored: project.ignored });
  if (c.terms.length === 0) {
    process.stdout.write("No task words to search for yet. Fill in the task or Intent, or pass --task \"…\".\n");
    return;
  }
  const lines = contextLines(c);
  const shown = c.terms.slice(0, 10).map((t) => `"${t}"`).join(", ") + (c.terms.length > 10 ? `, +${c.terms.length - 10} more` : "");
  process.stdout.write(`Searched ${c.filesScanned} file(s) for ${shown}${c.complete ? "" : " (stopped early: large repo)"}.\n`);
  if (lines.length === 0) process.stdout.write("No existing code or installed library matches the task.\n");
  else process.stdout.write(`Reuse candidates:\n${lines.map((l) => `  ${l.slice(2)}`).join("\n")}\n`);
  if (opts.dryRun || !path) return;
  const full = join(project.root, path);
  writeFileSync(full, applyCandidates(readFileSync(full, "utf8"), lines));
  if (lines.length) process.stdout.write(`Written to the Context of ${path}; a new session loads them with the task.\n`);
}

async function cmdCapsule(args: string[]) {
  const [sub = "show", ...rest] = args;
  const { values } = parseArgs({
    args: rest,
    options: {
      task: { type: "string" },
      dir: { type: "string" },
      since: { type: "string" },
      max: { type: "string" },
      "dry-run": { type: "boolean" },
      from: { type: "string" },
    },
  });
  const project = projectInfo(process.cwd());
  for (const e of project.configErrors) process.stderr.write(`.shippanda.json: ${e}\n`);
  const found = findCapsule(project.root, project.branch);
  if (sub === "path") {
    process.stdout.write(`${found ?? defaultCapsulePath(project.branch)}\n`);
    return;
  }
  if (sub === "new") {
    if (found) {
      process.stderr.write(`This branch already has a capsule: ${found}\n`);
      process.exitCode = 1;
      return;
    }
    const path = defaultCapsulePath(project.branch);
    mkdirSync(dirname(join(project.root, path)), { recursive: true });
    await writeFile(
      join(project.root, path),
      newCapsule({ id: branchSlug(project.branch ?? "main"), task: values.task ?? project.branch ?? "task", branch: project.branch, base: headCommit(project.root) }),
    );
    process.stdout.write(`Created ${path}. Fill in Intent and Next, or let your agent do it.\n`);
    importSpecInto(project, path, values.from, true);
    const text = readFileSync(join(project.root, path), "utf8");
    if (values.task || taskText(text).includes("\n")) compileInto(project, path, values.task ?? taskText(text), { max: values.max });
    return;
  }
  if (sub === "import") {
    if (!found) {
      process.stderr.write("No capsule for this branch yet. Create one with: shippanda capsule new (it imports the spec too)\n");
      process.exitCode = 1;
      return;
    }
    if (!importSpecInto(project, found, values.from, false)) process.exitCode = 1;
    return;
  }
  if (sub === "compile" && (found || (values.task && values["dry-run"]))) {
    const text = found ? readFileSync(join(project.root, found), "utf8") : "";
    compileInto(project, found, values.task ?? taskText(text), { max: values.max, dryRun: values["dry-run"] || !found });
    return;
  }
  if (!found) {
    process.stderr.write("No capsule for this branch yet. Create one with: shippanda capsule new --task \"…\"\n");
    process.exitCode = 1;
    return;
  }
  if (sub === "save") {
    const since = values.since ?? new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
    const sessions = branchSessions(await loadSessions({ dir: values.dir, since, onSkip }), project);
    const r = saveCapsule(project, found, sessions, sessions.length ? verifyProject(sessions, project) : null, await fullGateEvidence(project));
    process.stdout.write(`Saved ${r.path}: ${r.refs} file outline(s), ${r.evidence} evidence item(s), from ${sessions.length} session(s).\n`);
    return;
  }
  if (sub !== "show") {
    process.stderr.write(`Unknown: shippanda capsule ${sub}. Use: show | new | import | compile | save | path\n`);
    process.exitCode = 2;
    return;
  }
  const loaded = loadCapsule(project.root, found);
  if (!loaded) return;
  process.stdout.write(`${loaded.text}\n\n`);
  process.stdout.write(
    `(${found}: about ${loaded.tokens} tokens to load · ${loaded.refs} reference(s), ${loaded.changed} changed, ${loaded.missing} missing)\n`,
  );
}

/** Options shared by pr, ship and review. */
const HANDOFF_OPTIONS = {
  base: { type: "string" },
  dir: { type: "string" },
  since: { type: "string" },
  "no-tools": { type: "boolean" },
} as const;

async function handoffInputs(values: { dir?: string; since?: string }) {
  const project = projectInfo(process.cwd());
  for (const e of project.configErrors) process.stderr.write(`.shippanda.json: ${e}\n`);
  const since = values.since ?? new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10);
  const sessions = branchSessions(await loadSessions({ dir: values.dir, since, onSkip }), project);
  return { project, sessions };
}

async function cmdPr(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { ...HANDOFF_OPTIONS, post: { type: "boolean" } },
  });
  const { project, sessions } = await handoffInputs(values);
  const h = await buildHandoff(project, sessions, { base: values.base, noTools: values["no-tools"] });
  if (!values.post) {
    process.stdout.write(h.receipt);
    return;
  }
  try {
    process.stdout.write(`Posted the receipt: ${postReceipt(project.root, h.receipt)}\n`);
  } catch (e) {
    process.stderr.write(`shippanda pr --post: ${(e as Error).message}\n`);
    process.exitCode = 1;
  }
}

async function cmdShip(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      ...HANDOFF_OPTIONS,
      strict: { type: "boolean" },
      post: { type: "boolean" },
      summary: { type: "string" },
      json: { type: "boolean" },
      audit: { type: "boolean" },
    },
  });
  const { project, sessions } = await handoffInputs(values);
  const h = await buildHandoff(project, sessions, { base: values.base, noTools: values["no-tools"], audit: values.audit });
  const r = shipDecision(h, { strict: values.strict });
  process.stdout.write(values.json ? JSON.stringify({ ready: r.failures.length === 0, ...r }, null, 2) + "\n" : renderShip(h, r, project.branch));
  // In GitHub Actions, the receipt goes on the run's summary page by default.
  const summary = values.summary ?? process.env.GITHUB_STEP_SUMMARY;
  if (summary) await appendFile(summary, h.receipt);
  if (values.post) {
    try {
      process.stderr.write(`Posted the receipt: ${postReceipt(project.root, h.receipt)}\n`);
    } catch (e) {
      process.stderr.write(`shippanda ship --post: ${(e as Error).message}\n`);
    }
  }
  if (r.failures.length) process.exitCode = 1;
}

async function cmdReview(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { ...HANDOFF_OPTIONS, run: { type: "string" }, import: { type: "string" }, "max-diff-lines": { type: "string" } },
  });
  const { project, sessions } = await handoffInputs(values);
  const h = await buildHandoff(project, sessions, { base: values.base, noTools: values["no-tools"] });
  const save = (command: string, answer: string) => {
    const findings = parseReview(answer);
    storeReview(project.root, { diffHash: h.diffHash, at: new Date().toISOString(), command, findings });
    const high = findings.filter((f) => f.severity === "high").length;
    process.stderr.write(
      `\nShipPanda recorded ${findings.length} review finding(s) for this diff (${high} high). They show in shippanda pr and ship; high findings fail ship.\n`,
    );
  };
  if (values.import) {
    const answer = values.import === "-" ? readFileSync(0, "utf8") : readFileSync(values.import, "utf8");
    save("import", answer);
    return;
  }
  const max = Number(values["max-diff-lines"] ?? 1500);
  const { diff, truncated } = reviewDiff(project.root, h.base, Number.isFinite(max) && max > 0 ? max : 1500);
  const brief = reviewBrief({ capsule: h.capsule, receipt: h.receipt, diff, truncated });
  const command = values.run ?? project.config.review.command;
  if (!command) {
    process.stdout.write(brief);
    process.stderr.write(
      `(review brief: about ${Math.ceil(brief.length / 4)} tokens. Run it with --run "claude -p", or save a reviewer's answer with --import <file>)\n`,
    );
    return;
  }
  const r = await runReviewer(command, brief, project.root, true);
  if (r.code !== 0) {
    process.stderr.write(`shippanda review: the reviewer command exited with ${r.code ?? "an error"}; nothing recorded.\n`);
    process.exitCode = 1;
    return;
  }
  save(command, r.output);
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

async function cmdProve(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      name: { type: "string" },
      base: { type: "string" },
      cmd: { type: "string" },
      criterion: { type: "string" },
      timeout: { type: "string" },
      json: { type: "boolean" },
    },
  });
  const project = projectInfo(process.cwd());
  const file = positionals[0];
  if (!file) {
    process.stderr.write('Usage: shippanda prove <test-file> [--name "<test name>"] [--base <ref>] [--cmd "<command with {file}>"]\n');
    process.exitCode = 2;
    return;
  }
  const base = values.base ?? defaultBase(project.root);
  const minutes = Number(values.timeout ?? 10);
  if (!values.json) process.stderr.write(`Running ${file} on the code before the task (${base.slice(0, 9)}) and now…\n`);
  const p = await proveRegression(project.root, {
    test: relative(project.root, resolve(file)),
    name: values.name ?? null,
    base,
    command: values.cmd ?? null,
    timeoutMs: (Number.isFinite(minutes) && minutes > 0 ? minutes : 10) * 60_000,
  });
  const found = findCapsule(project.root, project.branch);
  if (found) {
    const full = join(project.root, found);
    const line = proofLine(p, values.criterion ?? "regression");
    const subject = line.split(" ").slice(0, 2).join(" ");
    const kept = sectionLines(readFileSync(full, "utf8"), "Evidence").filter((l) => !(l.startsWith(subject + " ") && l.includes(` ${p.test}`)) && !/^-\s+\(.*\)$/.test(l.trim()));
    writeFileSync(full, replaceSection(readFileSync(full, "utf8"), "Evidence", [...kept, line]));
  }
  if (values.json) process.stdout.write(JSON.stringify(p, null, 2) + "\n");
  else {
    const sym = p.status === "proven" ? "✅ Proven" : p.status === "not-proven" ? "❌ Not proven" : "⚠️ Unverified";
    process.stdout.write(`${sym}: ${p.test}${p.name ? ` "${p.name}"` : ""}\n  ${p.detail}\n  command: ${p.command || "(none)"}\n`);
    if (found) process.stdout.write(`Evidence written to ${found}\n`);
  }
  if (p.status !== "proven") process.exitCode = 1;
}

/** The workflow skill shipped with the package, named for a project's own skills folder. */
function skillText(): string {
  const src = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin", "skills", "workflow", "SKILL.md");
  return readFileSync(src, "utf8").replace(/^name: workflow$/m, "name: shippanda");
}

async function cmdInit(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      file: { type: "string" },
      hooks: { type: "boolean" },
      "auto-restart": { type: "boolean" },
      skill: { type: "boolean" },
      user: { type: "boolean" },
      print: { type: "boolean" },
    },
  });
  if (values.print) {
    process.stdout.write(rulesBlock());
    return;
  }
  const project = projectInfo(process.cwd());
  for (const file of rulesTargets(project.root, values.file)) {
    const r = writeRules(project.root, file);
    process.stdout.write(r === "unchanged" ? `${file}: ShipPanda's rules are already up to date.\n` : `${file}: ${r} ShipPanda's rules (${RULES.split("\n").length - 1} lines, between the shippanda markers).\n`);
  }
  const claudeDir = values.user ? join(homedir(), ".claude") : join(project.root, ".claude");
  if (values.skill) {
    const dest = join(claudeDir, "skills", "shippanda", "SKILL.md");
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, skillText());
    process.stdout.write(`${dest}: wrote the ShipPanda workflow skill (/shippanda).\n`);
  }
  if (!values.hooks && !values["auto-restart"]) {
    if (!values.skill) process.stdout.write("Add --hooks to also install the Claude Code hooks, or install the ShipPanda plugin and run `shippanda init --auto-restart`.\n");
    return;
  }
  const path = join(claudeDir, "settings.json");
  const { settings, added } = mergeSettings(readSettings(path), {
    env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(autoCompactWindow(project.config.memory.checkpointTokens ?? DEFAULT_CHECKPOINT_TOKENS)) },
    // A plugin can't set env, so --auto-restart sets only the window; the plugin brings the hooks.
    hooks: values.hooks ? HOOK_CONFIG.hooks : {},
  });
  if (added.length === 0) {
    process.stdout.write(`${path}: already set up for ShipPanda.\n`);
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(settings, null, 2) + "\n");
  process.stdout.write(
    `${path}: added ${added.join(", ")}. Other settings were kept.\n` +
      (values.hooks ? "The hooks run `shippanda`, so install it with `npm i -g shippanda`.\n" : ""),
  );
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
    case "init":
      return cmdInit(rest);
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
