import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { proofLine, proveRegression, testCommand } from "../src/verify/regression.js";

/** A repo whose main commit has a bug, and a branch that fixes it and adds a test. */
function repo(fixed: boolean) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "shippanda-prove-")));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "d", type: "module" }));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/page.mjs"), "export const page = (c) => c ?? 1;\n");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  git("checkout", "-qb", "fix/null-cursor");
  if (fixed) writeFileSync(join(root, "src/page.mjs"), "export const page = (c) => c ?? 0;\n");
  mkdirSync(join(root, "test"));
  writeFileSync(
    join(root, "test/page.test.mjs"),
    'import {test} from "node:test"; import a from "node:assert"; import {page} from "../src/page.mjs";\n' +
      'test("null cursor starts at 0", () => a.equal(page(null), 0));\ntest("keeps a cursor", () => a.equal(page(3), 3));\n',
  );
  return { root, base };
}

describe("regression proof", () => {
  it("proves a test that fails before the fix and passes after, without touching the checkout", async () => {
    const { root, base } = repo(true);
    const p = await proveRegression(root, { test: "test/page.test.mjs", base });
    expect(p).toMatchObject({ status: "proven", before: { how: "assertion failed" }, after: { how: "passed" } });
    expect(proofLine(p, "AC1")).toMatch(/^- AC1 ✅ test\/page\.test\.mjs: fails before the change/);
    expect(execFileSync("git", ["worktree", "list"], { cwd: root, encoding: "utf8" }).trim().split("\n")).toHaveLength(1);
  }, 60_000);

  it("doesn't prove a test that already passed before the change", async () => {
    const { root, base } = repo(true);
    const p = await proveRegression(root, { test: "test/page.test.mjs", name: "keeps a cursor", base });
    expect(p.status).toBe("not-proven");
    expect(p.detail).toMatch(/doesn't prove the change fixed anything/);
  }, 60_000);

  it("doesn't prove a test that still fails", async () => {
    const { root, base } = repo(false);
    expect((await proveRegression(root, { test: "test/page.test.mjs", base })).status).toBe("not-proven");
  }, 60_000);

  it("says unverified when it can't run the test", async () => {
    const { root, base } = repo(true);
    expect((await proveRegression(root, { test: "test/missing.test.mjs", base })).status).toBe("unverified");
    expect((await proveRegression(root, { test: "test/page.test.mjs", base, command: "no-such-runner {file}" })).status).toBe("unverified");
  }, 60_000);

  it("picks the project's runner", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "shippanda-runner-")));
    writeFileSync(join(root, "package.json"), JSON.stringify({ devDependencies: { vitest: "^3" } }));
    expect(testCommand(root, "test/a.test.ts", "AC1: works")).toBe("npx vitest run 'test/a.test.ts' -t 'AC1: works'");
    expect(testCommand(root, "tests/test_a.py", null)).toBe("python3 -m pytest -q 'tests/test_a.py'");
    expect(testCommand(root, "pkg/a_test.go", "TestA")).toBe("go test ./pkg -run 'TestA'");
    expect(testCommand(root, "README.md", null)).toBeNull();
  });
});
