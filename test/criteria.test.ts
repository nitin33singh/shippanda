import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseClaudeSession } from "../src/adapters/claude-code.js";
import { stopReason } from "../src/hooks/stop.js";
import { newCapsule, replaceSection } from "../src/memory/capsuleFile.js";
import { type Criterion, linkCriteria, outputBlames, runCovers, testHints, testName } from "../src/verify/criteria.js";
import { verify } from "../src/verify/engine.js";
import { evidenceLines } from "../src/verify/render.js";
import { session } from "./helpers.js";

const parse = (lines: string[]) => parseClaudeSession(lines)!;
const scripts = { test: "vitest run" };

function repo(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "shippanda-ac-")));
  execFileSync("git", ["init", "-q"], { cwd: root });
  mkdirSync(join(root, "test"));
  writeFileSync(
    join(root, "test/login.test.ts"),
    ['it("AC1: blocks after 5 failures", () => {});', 'it("resets after the window", () => {});', 'it("AC10: logs the block", () => {});'].join("\n"),
  );
  writeFileSync(join(root, "test/audit.test.ts"), 'it("writes an audit row", () => {});\n');
  return root;
}

function capsuleText(lines: string[]): string {
  return replaceSection(newCapsule({ id: "t", task: "t", branch: "b", base: null }), "Intent", ["Goal: x.", ...lines]);
}

const AC1: Criterion = {
  id: "AC1",
  text: "5 failures → 429",
  tests: [{ file: "test/login.test.ts", line: 1, text: 'it("AC1: blocks after 5 failures", () => {});' }],
};

describe("linking criteria to tests", () => {
  it("links by criterion id, test-name hint and file hint; AC1 doesn't match AC10", () => {
    const root = repo();
    const cs = linkCriteria(
      root,
      capsuleText([
        "- [AC1] 5 failures per IP → 429",
        '- [AC2] the counter resets (test: "resets after the window")',
        "- [AC3] every block is audited (tests: audit.test.ts)",
        "- [AC4] admins get an email",
        "- [AC5] (a testable acceptance criterion)",
      ]),
    );
    expect(cs.map((c) => [c.id, c.tests.map((t) => `${t.file}:${t.line}`)])).toEqual([
      ["AC1", ["test/login.test.ts:1"]],
      ["AC2", ["test/login.test.ts:2"]],
      ["AC3", ["test/audit.test.ts:1"]],
      ["AC4", []],
    ]);
  });

  it("reads hints, test names and coverage of filtered runs", () => {
    expect(testHints('x (test: "resets it") and tests: a/b.test.ts')).toEqual(["resets it", "a/b.test.ts"]);
    expect(testName('it("AC1: blocks after 5", () => {})')).toBe("AC1: blocks after 5");
    expect(testName("def test_blocks_after_five(client):")).toBe("blocks_after_five");
    expect(runCovers("npx vitest run test/login.test.ts", AC1.tests[0]!, "AC1")).toBe(true);
    expect(runCovers('npx vitest run -t "AC1"', AC1.tests[0]!, "AC1")).toBe(true);
    expect(runCovers("npx vitest run test/audit.test.ts", AC1.tests[0]!, "AC1")).toBe(false);
    expect(outputBlames(" FAIL  test/login.test.ts > AC1: blocks after 5 failures", AC1)).toBe(true);
    expect(outputBlames(" FAIL  test/audit.test.ts > writes an audit row", AC1)).toBe(false);
  });
});

describe("verifying criteria", () => {
  const run = (build: (b: ReturnType<typeof session>) => void, criteria: Criterion[] = [AC1]) => {
    const b = session().prompt("x").call(1000).tool("Edit", { file_path: "src/a.ts" });
    build(b);
    return verify({ sessions: [parse(b.lines)], scripts, criteria }).criteria[0]!;
  };

  it("✅ when a full test run passed after the last change", () => {
    const v = run((b) => b.bash("npm test"));
    expect(v.status).toBe("verified");
    expect(v.detail).toMatch(/its test \(test\/login\.test\.ts:1\) passed at .*, after the last change/);
  });

  it("✅ for a targeted run that includes the test, ⚠️ for one that doesn't", () => {
    expect(run((b) => b.bash("npx vitest run test/login.test.ts"))).toMatchObject({ status: "verified", detail: expect.stringContaining("targeted run") });
    expect(run((b) => b.bash("npx vitest run test/audit.test.ts")).status).toBe("unverified");
  });

  it("❌ when the run failed on this criterion's test, ⚠️ when it failed elsewhere", () => {
    expect(run((b) => b.bash("npm test", { exit: 1, text: " FAIL  test/login.test.ts > AC1: blocks after 5 failures" })).status).toBe("contradicted");
    expect(run((b) => b.bash("npm test", { exit: 1, text: " FAIL  test/audit.test.ts > writes an audit row" })).status).toBe("unverified");
  });

  it("⚠️ when the test ran before the last change, never ran, or doesn't exist", () => {
    const b = session().prompt("x").call(1000).bash("npm test").tool("Edit", { file_path: "src/a.ts" });
    const stale = verify({ sessions: [parse(b.lines)], scripts, criteria: [AC1] }).criteria[0]!;
    expect(stale).toMatchObject({ status: "unverified", detail: expect.stringContaining("before the last code change") });
    expect(run(() => {}).detail).toContain("didn't run");
    expect(run((b) => b.bash("npm test"), [{ id: "AC4", text: "email", tests: [] }]).detail).toContain(
      'no test mentions AC4; name one after it, e.g. it("AC4: …")',
    );
  });

  it("feeds evidence lines, the summary and the Stop hook", () => {
    const b = session()
      .prompt("x")
      .call(1000)
      .tool("Edit", { file_path: "src/a.ts" })
      .bash("npm test", { exit: 1, text: "FAIL > AC1: blocks after 5 failures" });
    const r = verify({ sessions: [parse(b.lines)], scripts, criteria: [AC1] });
    expect(r.summary.contradicted).toBe(1);
    expect(evidenceLines(r)[0]).toMatch(/^- AC1 ❌ its test \(test\/login\.test\.ts:1\) failed at/);
    expect(stopReason(r)).toContain('Acceptance criterion AC1 ("5 failures → 429")');
  });
});
