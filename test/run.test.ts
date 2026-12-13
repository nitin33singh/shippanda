import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classify } from "../src/run/agent.js";
import { attemptCap, buildPrompt, runTask } from "../src/run/harness.js";
import { projectInfo } from "../src/project/project.js";

const FAKE = resolve(__dirname, "fixtures/fake-agent.mjs");
const home = process.env.HOME;

beforeEach(() => {
  process.env.SHIPPANDA_CACHE_DIR = mkdtempSync(join(tmpdir(), "shippanda-cache-"));
  process.env.HOME = mkdtempSync(join(tmpdir(), "shippanda-home-")); // no hooks installed
});
afterEach(() => {
  process.env.HOME = home;
});

/** A repo whose test passes only when src/value.txt says "right". */
function setup(plan: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "shippanda-run-")));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/value.txt"), "old\n");
  writeFileSync(join(root, "check.js"), `process.exit(require("fs").readFileSync("src/value.txt","utf8").trim() === "right" ? 0 : 1);\n`);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "demo", private: true, scripts: { test: "node check.js" } }));
  git("add", "-A");
  git("commit", "-qm", "init");
  git("checkout", "-qb", "feat/x");
  const claudeDir = mkdtempSync(join(tmpdir(), "shippanda-claude-"));
  const fake = mkdtempSync(join(tmpdir(), "shippanda-fake-"));
  process.env.FAKE_PLAN = plan;
  process.env.FAKE_STATE = join(fake, "state");
  process.env.FAKE_PROMPTS = join(fake, "prompts.txt");
  process.env.FAKE_LOGS = join(claudeDir, "proj");
  const prompts = () => readFileSync(join(fake, "prompts.txt"), "utf8");
  return { root, claudeDir, prompts };
}

const opts = (claudeDir: string, more: object = {}) => ({
  task: "make the value right",
  budgetUsd: 5,
  attempts: 4,
  agent: [process.execPath, FAKE],
  attemptTimeoutMs: 60_000,
  checkTimeoutMs: 60_000,
  waitOnLimitMin: 0,
  claudeDir,
  sleep: async () => {},
  ...more,
});

describe("shippanda run", () => {
  it("keeps going until ShipPanda's own test run passes, starting each attempt fresh", async () => {
    const { root, claudeDir, prompts } = setup("break,fix");
    const r = await runTask(projectInfo(root), opts(claudeDir));
    expect(r.done).toBe(true);
    expect(r.attempts.map((a) => a.outcome)).toEqual(["finished", "finished"]);
    expect(r.attempts[0]!.problems.join("\n")).toMatch(/test: fails/); // the agent said "All tests pass"; ShipPanda's run said no
    expect(r.spentUsd).toBeCloseTo(0.6);
    const p = prompts();
    expect(p).toContain("make the value right");
    expect(p).toMatch(/=== run 2[\s\S]*Still to do:\n- test: fails/);
    expect(p).toContain("The capsule:"); // no hooks installed: the capsule goes into the prompt
    expect(JSON.parse(readFileSync(r.recordPath!, "utf8")).attempts).toHaveLength(2);
  });

  it("restarts after a crash, counting the crash at its whole cap", async () => {
    const { root, claudeDir } = setup("crash,fix");
    const r = await runTask(projectInfo(root), opts(claudeDir));
    expect(r.done).toBe(true);
    expect(r.attempts[0]).toMatchObject({ outcome: "crashed", costKnown: false, costUsd: 2.5 });
    expect(r.attempts[1]!.costUsd).toBeCloseTo(0.3);
  });

  it("pauses on a usage limit instead of burning attempts", async () => {
    const { root, claudeDir } = setup("limit,fix");
    const r = await runTask(projectInfo(root), opts(claudeDir));
    expect(r).toMatchObject({ done: false, reason: "limit" });
    expect(r.attempts).toHaveLength(1);
    const waited = await runTask(projectInfo(root), opts(claudeDir, { waitOnLimitMin: 1 }));
    expect(waited.done).toBe(true);
  });

  it("never spends more than the budget", async () => {
    const { root, claudeDir } = setup("break,break,break,break");
    const r = await runTask(projectInfo(root), opts(claudeDir, { budgetUsd: 0.5 }));
    expect(r.done).toBe(false);
    expect(r.spentUsd).toBeLessThanOrEqual(0.5);
    expect(r.reason).toBe("budget");
  });
});

describe("run helpers", () => {
  it("lets one attempt use half the remaining budget while more attempts remain", () => {
    expect(attemptCap(10, 4)).toBe(5);
    expect(attemptCap(10, 1)).toBe(10);
  });

  it("tells finished, budget, limit and crashed runs apart", () => {
    expect(classify({ subtype: "success", is_error: false }, 0, "")).toBe("finished");
    expect(classify({ subtype: "error_max_budget_usd", is_error: true }, 1, "")).toBe("budget");
    expect(classify({ subtype: "error_max_turns", is_error: true }, 1, "")).toBe("turns");
    expect(classify(null, 1, "API Error: 429 rate limit")).toBe("limit");
    expect(classify(null, 1, "segfault")).toBe("crashed");
  });

  it("asks the next attempt to fix what failed, not to start over", () => {
    const p = buildPrompt({
      task: "t",
      capsule: ".capsule/x.capsule.md",
      capsuleText: null,
      previous: { n: 1, sessionId: "s", outcome: "crashed", costUsd: 1, costKnown: false, tokens: null, ms: 1, problems: ["lint: fails"] },
    });
    expect(p).toContain("stopped unexpectedly");
    expect(p).toContain("- lint: fails");
    expect(p).not.toContain("The capsule:");
  });
});
