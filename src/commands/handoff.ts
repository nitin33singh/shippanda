import { appendFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { branchSessions, loadSessions } from "../verify/sessions.js";
import { projectInfo } from "../project/project.js";
import { readFileSync } from "node:fs";
import { buildHandoff } from "../handoff/build.js";
import { postReceipt } from "../handoff/github.js";
import { reviewBrief, reviewDiff } from "../handoff/review.js";
import { parseReview, runReviewer, storeReview } from "../handoff/reviewResult.js";
import { renderShip, shipDecision } from "../handoff/ship.js";
import { type Reviewer, resolveReviewer, trustCommand } from "../project/trust.js";
import { onSkip } from "./shared.js";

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

export async function cmdPr(args: string[]) {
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

export async function cmdShip(args: string[]) {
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
  process.stdout.write(values.json ? `${JSON.stringify({ ready: r.failures.length === 0, ...r }, null, 2)}\n` : renderShip(h, r, project.branch));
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

export async function cmdReview(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { ...HANDOFF_OPTIONS, run: { type: "string" }, import: { type: "string" }, trust: { type: "boolean" }, "max-diff-lines": { type: "string" } },
  });
  const { project, sessions } = await handoffInputs(values);
  const reviewer = resolveReviewer(project.root, project.config.review);
  if (values.trust) {
    await trustRepoReviewer(project.root, reviewer);
    return;
  }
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
  if (!values.run && reviewer && !reviewer.trusted) {
    process.stderr.write(untrustedMessage(reviewer.command));
    process.exitCode = 2;
    return;
  }
  const command = values.run ?? reviewer?.command;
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

function untrustedMessage(command: string): string {
  return [
    "This repo's .shippanda.json asks ShipPanda to run a reviewer command:",
    `  ${command}`,
    "ShipPanda doesn't run commands from a repo's files until you approve them.",
    "If you trust it, run this in your own terminal: shippanda review --trust",
    'Or run your own reviewer: shippanda review --run "<command>"',
    "",
  ].join("\n");
}

async function trustRepoReviewer(root: string, reviewer: Reviewer | null): Promise<void> {
  if (!reviewer || reviewer.source !== "repo") {
    process.stderr.write(
      reviewer
        ? `shippanda review: the reviewer comes from your own settings (${reviewer.source === "env" ? "SHIPPANDA_REVIEW_COMMAND" : "your config.json"}); nothing to approve.\n`
        : "shippanda review: this repo's .shippanda.json names no review.command; nothing to approve.\n",
    );
    return;
  }
  if (reviewer.trusted) {
    process.stderr.write(`shippanda review: already approved for this repo: ${reviewer.command}\n`);
    return;
  }
  // Only a person at a terminal can approve, never an agent or a script.
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write("shippanda review --trust: run this yourself, in your own terminal. It can't be approved by an agent or a script.\n");
    process.exitCode = 2;
    return;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(`This repo asks ShipPanda to run:\n  ${reviewer.command}\nin ${root}\nType "yes" to allow it for this repo: `))
    .trim()
    .toLowerCase();
  rl.close();
  if (answer !== "yes") {
    process.stdout.write("Not approved.\n");
    process.exitCode = 1;
    return;
  }
  trustCommand(root, reviewer.command);
  process.stdout.write("Approved. If the command in .shippanda.json changes, you'll be asked again.\n");
}
