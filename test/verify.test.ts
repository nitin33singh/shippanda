import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseClaudeSession } from "../src/adapters/claude-code.js";
import { replaceEvidence } from "../src/format/evidence.js";
import { stopReason } from "../src/hooks/stop.js";
import { githubCiCommands } from "../src/verify/ci.js";
import { extractClaims } from "../src/verify/claims.js";
import { runResult, verify } from "../src/verify/engine.js";
import { outputSignal } from "../src/verify/output.js";
import { checkClassesOf } from "../src/verify/scripts.js";
import type { Session } from "../src/session/types.js";
import { session } from "./helpers.js";

const parse = (lines: string[]) => parseClaudeSession(lines) as Session;

describe("extractClaims", () => {
  it.each([
    ["All tests pass.", ["test"]],
    ["Done! 42 tests passed and the build succeeds.", ["test", "build"]],
    ["Typecheck is clean and lint passes.", ["typecheck", "lint"]],
    ["No type errors; no lint errors.", ["typecheck", "lint"]],
    ["Tests don't pass yet.", []],
    ["41 passed, 1 failed.", []],
    ["Run npm test to make sure all tests pass.", []],
    ["Once you run it, the tests will pass.", []],
  ])("%s", (text, checks) => {
    expect(extractClaims(text).map((c) => c.check)).toEqual(checks);
  });

  it("ignores code blocks", () => {
    expect(extractClaims("```\nall tests pass\n```")).toEqual([]);
  });
});

describe("outputSignal", () => {
  it.each([
    ["Tests:       2 failed, 10 passed, 12 total", "fail"],
    ["Test Files  3 passed (3)\n     Tests  20 passed (20)", "pass"],
    ["===== 5 passed in 0.12s =====", "pass"],
    ["FAILURES!\nTests: 5, Assertions: 9, Failures: 1.", "fail"],
    ["OK (12 tests, 30 assertions)", "pass"],
    ["src/a.ts(3,1): error TS2304: Cannot find name 'x'.", "fail"],
    ["✖ 3 problems (3 errors, 0 warnings)", "fail"],
    ["0 failed", "unknown"],
    ["", "unknown"],
  ])("%s → %s", (text, sig) => {
    expect(outputSignal(text)).toBe(sig);
  });
});

describe("checkClassesOf", () => {
  const scripts = { check: "tsc --noEmit && eslint .", test: "vitest run", ci: "npm run check && npm test" };
  it("resolves package scripts", () => {
    expect([...checkClassesOf("npm run check", scripts)].sort()).toEqual(["lint", "typecheck"]);
    expect([...checkClassesOf("yarn ci", scripts)].sort()).toEqual(["lint", "test", "typecheck"]);
    expect([...checkClassesOf("npm install", scripts)]).toEqual([]);
  });
});

describe("runResult", () => {
  it("trusts the exit code only when the check owns it", () => {
    expect(runResult("npm test", 0, "", {}, 1).result).toBe("pass");
    expect(runResult("npm test", 1, "", {}, 1).result).toBe("fail");
    expect(runResult("npm test && echo ok", 0, "", {}, 1).result).toBe("pass");
  });
  it("doesn't trust exit codes of pipes or ; chains", () => {
    expect(runResult("npm test 2>&1 | tail -5", 0, "", {}, 1)).toMatchObject({ result: "unknown" });
    expect(runResult("npm test; echo done", 0, "", {}, 1)).toMatchObject({ result: "unknown" });
    expect(runResult("set -o pipefail; npm test | tail", 0, "", {}, 1).result).toBe("pass");
  });
  it("reads output when the exit code isn't the check's", () => {
    expect(runResult("npm test | tail -3", 0, "Tests  3 failed | 10 passed", {}, 1).result).toBe("fail");
    expect(runResult("npm test | tail -3", 0, "Tests  10 passed (10)", {}, 1).result).toBe("pass");
  });
  it("treats unknown exits as unknown", () => {
    expect(runResult("npm test", null, "", {}, 1).result).toBe("unknown");
  });
});

describe("verify", () => {
  const scripts = { test: "vitest run", lint: "eslint ." };

  it("verifies a claim backed by a full passing run after the last edit", () => {
    const s = parse(session().prompt("x").call(1000).tool("Edit", { file_path: "src/a.ts" }).bash("npm test").call(2000, { text: "All tests pass." }).lines);
    const r = verify({ sessions: [s], scripts });
    expect(r.claims).toMatchObject([{ status: "verified" }]);
    expect(r.checks.find((c) => c.check === "test")?.state).toBe("verified");
  });

  it("contradicts a claim when code changed after the test run", () => {
    const s = parse(
      session().prompt("x").call(1000).bash("npm test").tool("Edit", { file_path: "src/a.ts" }).call(2000, { text: "Tests pass." }).lines,
    );
    const r = verify({ sessions: [s], scripts });
    expect(r.claims[0]).toMatchObject({ status: "contradicted" });
    expect(r.claims[0]?.detail).toMatch(/stale/);
  });

  it("ignores doc-only edits", () => {
    const s = parse(
      session().prompt("x").call(1000).bash("npm test").tool("Edit", { file_path: "README.md" }).call(2000, { text: "Tests pass." }).lines,
    );
    expect(verify({ sessions: [s], scripts }).claims[0]?.status).toBe("verified");
  });

  it("counts shell edits", () => {
    const s = parse(session().prompt("x").call(1000).bash("npm test").bash("sed -i 's/a/b/' src/a.ts").call(2000, { text: "Tests pass." }).lines);
    expect(verify({ sessions: [s], scripts }).claims[0]?.status).toBe("contradicted");
  });

  it("marks partial runs and unknown piped results as unverified", () => {
    const partial = parse(
      session().prompt("x").call(1).tool("Edit", { file_path: "a.ts" }).bash("npx vitest run src/a.test.ts").call(2, { text: "Tests pass." }).lines,
    );
    expect(verify({ sessions: [partial], scripts }).claims[0]).toMatchObject({ status: "unverified" });
    const piped = parse(
      session().prompt("x").call(1).tool("Edit", { file_path: "a.ts" }).bash("npm test | tail -2", { text: "done" }).call(2, { text: "Tests pass." }).lines,
    );
    expect(verify({ sessions: [piped], scripts }).claims[0]?.detail).toMatch(/piped/);
  });

  it("uses the working tree when files changed after the last check", () => {
    const s = parse(session().prompt("x").call(1).tool("Edit", { file_path: "a.ts" }).bash("npm test").call(2, { text: "Tests pass." }).lines);
    const later = Date.parse("2026-01-01T12:00:00Z");
    const r = verify({ sessions: [s], scripts, workingTreeChange: later });
    expect(r.lastChange.source).toBe("working tree");
    expect(r.claims[0]?.status).toBe("contradicted");
  });

  it("checks CI parity by class and by exact command", () => {
    const s = parse(session().prompt("x").call(1).tool("Edit", { file_path: "a.ts" }).bash("npm test").call(2).lines);
    const r = verify({
      sessions: [s],
      scripts,
      ci: [
        { file: "ci.yml", job: "t", command: "npm test", checks: ["test"] },
        { file: "ci.yml", job: "t", command: "npm run lint", checks: ["lint"] },
      ],
    });
    expect(r.ci.map((c) => c.status)).toEqual(["verified", "unverified"]);
  });
});

describe("githubCiCommands", () => {
  it("collects check commands from workflow run steps", () => {
    const root = mkdtempSync(join(tmpdir(), "shippanda-"));
    mkdirSync(join(root, ".github", "workflows"), { recursive: true });
    writeFileSync(
      join(root, ".github", "workflows", "ci.yml"),
      "jobs:\n  t:\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm ci\n      - run: |\n          npm run lint\n          # comment\n          npm test -- \\\n            --coverage\n",
    );
    const cmds = githubCiCommands(root, { lint: "eslint .", test: "vitest run" });
    expect(cmds.map((c) => [c.command, c.checks])).toEqual([
      ["npm run lint", ["lint"]],
      ["npm test -- --coverage", ["test"]],
    ]);
  });
});

describe("replaceEvidence", () => {
  const cap = "---\ncapsule: 1\n---\n## Intent\n- [AC1] x\n\n## Evidence\n- old ✅ stuff\n\n## Sessions\n- s1\n";
  it("replaces an existing Evidence section", () => {
    const out = replaceEvidence(cap, ["- claim:test ❌ new"]);
    expect(out).toContain("## Evidence\n- claim:test ❌ new\n\n## Sessions");
    expect(out).not.toContain("old");
  });
  it("adds the section before Sessions when missing", () => {
    const out = replaceEvidence("---\ncapsule: 1\n---\n## Intent\nx\n\n## Sessions\n- s1\n", ["- a ✅ b"]);
    expect(out).toMatch(/## Evidence\n- a ✅ b\n\n## Sessions/);
  });
});

describe("stopReason", () => {
  it("blocks only on contradicted claims unless strict", () => {
    const s = parse(session().prompt("x").call(1).bash("npm test").tool("Edit", { file_path: "a.ts" }).call(2, { text: "All tests pass." }).lines);
    const r = verify({ sessions: [s], ci: [{ file: "ci.yml", job: "t", command: "npm run lint", checks: ["lint"] }] });
    expect(stopReason(r)).toMatch(/You said "All tests pass\."/);
    const ok = parse(session().prompt("x").call(1).tool("Edit", { file_path: "a.ts" }).call(2, { text: "Implemented the change." }).lines);
    const r2 = verify({ sessions: [ok], ci: [{ file: "ci.yml", job: "t", command: "npm run lint", checks: ["lint"] }] });
    expect(stopReason(r2)).toBeNull();
    expect(stopReason(r2, { strict: true })).toMatch(/npm run lint/);
  });
});

describe("cross-repo sessions", () => {
  it("skips claims that name another repo", () => {
    const s = parse(
      session().prompt("x").call(1).tool("Edit", { file_path: "a.ts" }).bash("npm test").call(2, { text: "api-server: all tests pass. Here, tests pass too." }).lines,
    );
    const r = verify({ sessions: [s], root: "/repo/web", otherRepos: ["api-server"] });
    expect(r.claims.map((c) => c.claim.text)).toEqual(["Here, tests pass too."]);
  });
});
