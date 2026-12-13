import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildHandoff } from "../src/handoff/build.js";
import { currentReviewEvidence, diffState, parseReview, storedReview, storeReview } from "../src/handoff/reviewResult.js";
import { shipDecision } from "../src/handoff/ship.js";
import { reviewOnStop } from "../src/hooks/reviewOnStop.js";
import { projectInfo } from "../src/project/project.js";

beforeEach(() => {
  process.env.SHIPPANDA_CACHE_DIR = mkdtempSync(join(tmpdir(), "shippanda-cache-"));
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
    const root = repo({ review: { command: reviewer("- [high] src/a.ts:3: leaks the token → redact it"), onStop: true } });
    const first = await reviewOnStop(projectInfo(root));
    expect(first).toContain("- [high] src/a.ts:3 leaks the token → redact it");
    expect(await reviewOnStop(projectInfo(root))).toBeNull(); // same diff: not again
  });

  it("skips small diffs and never blocks on a failing reviewer", async () => {
    expect(await reviewOnStop(projectInfo(repo({ review: { command: reviewer("- [high] x"), onStop: true, minChangedLines: 500 } })))).toBeNull();
    expect(await reviewOnStop(projectInfo(repo({ review: { command: "exit 3", onStop: true } })))).toBeNull();
  });
});
