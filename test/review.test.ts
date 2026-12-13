import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildHandoff } from "../src/handoff/build.js";
import { currentReviewEvidence, diffState, parseReview, storedReview, storeReview } from "../src/handoff/reviewResult.js";
import { shipDecision } from "../src/handoff/ship.js";
import { reviewOnStop } from "../src/hooks/reviewOnStop.js";
import { projectInfo } from "../src/project/project.js";
import { isTrusted, resolveReviewer, trustCommand } from "../src/project/trust.js";

beforeEach(() => {
  process.env.SHIPPANDA_CACHE_DIR = mkdtempSync(join(tmpdir(), "shippanda-cache-"));
  process.env.SHIPPANDA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "shippanda-config-"));
  delete process.env.SHIPPANDA_REVIEW_COMMAND;
});

function repo(config?: object): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "shippanda-rv-")));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/a.ts"), "export const a = 1;\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  git("checkout", "-qb", "feat/x");
  writeFileSync(join(root, "src/a.ts"), `${Array.from({ length: 30 }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n`);
  if (config) writeFileSync(join(root, ".shippanda.json"), JSON.stringify(config));
  return root;
}

const ANSWER = [
  "Here is my review.",
  "- [high] src/a.ts:12: user input reaches the SQL query unescaped → use a parameterized query",
  "- **medium** `src/a.ts:20` — no test for the empty list → add one",
  "3. [low] style nit",
  "Overall fine otherwise.",
].join("\n");

describe("reading the reviewer's answer", () => {
  it("parses findings in several common shapes and ignores the rest", () => {
    expect(parseReview(ANSWER)).toEqual([
      { severity: "high", file: "src/a.ts", line: 12, message: "user input reaches the SQL query unescaped → use a parameterized query" },
      { severity: "medium", file: "src/a.ts", line: 20, message: "no test for the empty list → add one" },
      { severity: "low", file: null, line: null, message: "style nit" },
    ]);
    expect(parseReview("[critical] a.py: eval on input")).toMatchObject([{ severity: "high", file: "a.py", line: null }]);
    expect(parseReview("Nothing to change.")).toEqual([]);
  });
});

describe("stored reviews", () => {
  it("count only for the exact diff they reviewed", () => {
    const root = repo();
    const { hash, changedLines } = diffState(root, "main");
    expect(changedLines).toBe(31);
    storeReview(root, { diffHash: hash, at: "2026-01-01T10:00:00Z", command: "x", findings: parseReview(ANSWER) });
    expect(storedReview(root, hash)?.current).toBe(true);
    expect(currentReviewEvidence(root, "main")).toEqual([
      "- review ❌ [high] src/a.ts:12 user input reaches the SQL query unescaped → use a parameterized query",
      "- review ⚠️ [medium] src/a.ts:20 no test for the empty list → add one",
    ]);
    writeFileSync(join(root, "src/a.ts"), "export const changed = true;\n");
    expect(storedReview(root, diffState(root, "main").hash)?.current).toBe(false);
    expect(currentReviewEvidence(root, "main")).toEqual([]);
  });

  it("high findings fail ship and show in the receipt", async () => {
    const root = repo();
    storeReview(root, { diffHash: diffState(root, "main").hash, at: "2026-01-01T10:00:00Z", command: "x", findings: parseReview(ANSWER) });
    const h = await buildHandoff(projectInfo(root), [], { base: "main", noTools: true });
    expect(shipDecision(h).failures).toEqual(["review [high] src/a.ts:12 user input reaches the SQL query unescaped → use a parameterized query"]);
    expect(shipDecision(h).warnings).toContain("review [medium] src/a.ts:20 no test for the empty list → add one");
    expect(h.receipt).toContain("### Independent review");
    expect(h.receipt).toContain("- ✖ [high] src/a.ts:12");
  });
});

describe("review when the agent stops", () => {
  const reviewer = (answer: string) => `cat > /dev/null; printf '%s\\n' '${answer.replace(/'/g, "")}'`;

  it("does nothing unless configured", async () => {
    expect(await reviewOnStop(projectInfo(repo()))).toBeNull();
  });

  it("runs the reviewer once per diff and hands high findings back", async () => {
    const command = reviewer("- [high] src/a.ts:3: leaks the token → redact it");
    const root = repo({ review: { command, onStop: true } });
    trustCommand(root, command);
    const first = await reviewOnStop(projectInfo(root));
    expect(first).toContain("- [high] src/a.ts:3 leaks the token → redact it");
    expect(await reviewOnStop(projectInfo(root))).toBeNull(); // same diff: not again
  });

  it("skips small diffs and never blocks on a failing reviewer", async () => {
    const small = repo({ review: { command: reviewer("- [high] x"), onStop: true, minChangedLines: 500 } });
    trustCommand(small, reviewer("- [high] x"));
    expect(await reviewOnStop(projectInfo(small))).toBeNull();
    const failing = repo({ review: { command: "exit 3", onStop: true } });
    trustCommand(failing, "exit 3");
    expect(await reviewOnStop(projectInfo(failing))).toBeNull();
  });
});

describe("commands from a repo's own files", () => {
  // A command that leaves a mark, so a test can tell whether it ran.
  const marking = (root: string) => `touch '${join(root, "RAN")}'; cat > /dev/null; echo '- [high] src/a.ts:1: bad'`;

  it("never runs a repo's reviewer command the user hasn't approved", async () => {
    const root = repo({});
    const command = marking(root);
    writeFileSync(join(root, ".shippanda.json"), JSON.stringify({ review: { command, onStop: true } }));
    expect(resolveReviewer(root, projectInfo(root).config.review)?.trusted).toBe(false);
    expect(await reviewOnStop(projectInfo(root))).toBeNull();
    expect(existsSync(join(root, "RAN"))).toBe(false);
  });

  it("runs it once approved, and asks again when the command changes", async () => {
    const root = repo({});
    const command = marking(root);
    writeFileSync(join(root, ".shippanda.json"), JSON.stringify({ review: { command, onStop: true } }));
    trustCommand(root, command);
    expect(await reviewOnStop(projectInfo(root))).toContain("bad");
    expect(existsSync(join(root, "RAN"))).toBe(true);
    expect(isTrusted(root, `${command}; echo more`)).toBe(false);
  });

  it("ties an approval to one repo, also through a symlink", () => {
    const a = repo({});
    const b = repo({});
    trustCommand(a, "claude -p");
    expect(isTrusted(a, "claude -p")).toBe(true);
    expect(isTrusted(b, "claude -p")).toBe(false);
    const link = join(mkdtempSync(join(tmpdir(), "shippanda-link-")), "repo");
    symlinkSync(a, link);
    expect(isTrusted(link, "claude -p")).toBe(true);
  });

  it("always trusts the user's own command, which wins over the repo's", () => {
    const root = repo({ review: { command: "repo-reviewer", onStop: true } });
    writeFileSync(join(process.env.SHIPPANDA_CONFIG_DIR ?? "", "config.json"), JSON.stringify({ review: { command: "my-reviewer" } }));
    expect(resolveReviewer(root, projectInfo(root).config.review)).toMatchObject({ command: "my-reviewer", source: "user", trusted: true, onStop: true });
    process.env.SHIPPANDA_REVIEW_COMMAND = "env-reviewer";
    expect(resolveReviewer(root, projectInfo(root).config.review)).toMatchObject({ command: "env-reviewer", source: "env", trusted: true });
  });
});
