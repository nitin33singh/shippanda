import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseClaudeSession } from "../src/adapters/claude-code.js";
import { ciCommands } from "../src/verify/ci.js";
import { verify } from "../src/verify/engine.js";
import { projectInfo } from "../src/project/project.js";
import { planRerun, rerunSession, runRerun, tagRerun } from "../src/verify/rerun.js";
import { session } from "./helpers.js";

function demo(testBody: string, extra: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "shippanda-rerun-"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "d", scripts: { test: "node --test", lint: "node -e 0", ...extra } }));
  mkdirSync(join(root, "test"));
  writeFileSync(join(root, "test", "a.test.mjs"), `import {test} from "node:test"; import a from "node:assert"; test("t", () => ${testBody});\n`);
  return root;
}

async function judge(root: string, steps: (b: ReturnType<typeof session>) => void, claim: string) {
  const b = session({ cwd: root }).prompt("task").call(1000);
  steps(b);
  b.call(2000, { text: claim });
  const s = parseClaudeSession(b.lines)!;
  const project = projectInfo(root);
  const before = verify({ sessions: [s], scripts: project.scripts, root });
  const plan = planRerun(before, project, ciCommands(root, project.scripts));
  const results = await runRerun(plan, root, { timeoutMs: 60_000 });
  const after = tagRerun(verify({ sessions: [s, rerunSession(results, root)], scripts: project.scripts, root, claimText: before.claimSource }), results);
  return { before, plan, results, after };
}

describe("verify --rerun", () => {
  it("re-runs a stale test with the repo's own command and verifies the claim", async () => {
    const root = demo("a.equal(1, 1)");
    const r = await judge(root, (b) => (b.bash("npm test"), b.tool("Edit", { file_path: join(root, "src/x.js") })), "All tests pass.");
    expect(r.before.claims[0]!.status).toBe("contradicted");
    expect(r.plan.map((p) => p.cmd)).toEqual(["npm test"]);
    expect(r.results[0]!.exit).toBe(0);
    expect(r.after.claims[0]).toMatchObject({ status: "verified" });
    expect(r.after.claims[0]!.detail).toMatch(/re-run by ShipPanda/);
  }, 60_000);

  it("a failing re-run contradicts the claim", async () => {
    const root = demo("a.equal(1, 2)");
    const r = await judge(root, (b) => b.tool("Edit", { file_path: join(root, "src/x.js") }), "All tests pass.");
    expect(r.before.claims[0]!.status).toBe("unverified");
    expect(r.after.claims[0]!.status).toBe("contradicted");
  }, 60_000);

  it("re-runs only what a claim or CI depends on, and never commands from the log", async () => {
    const root = demo("a.equal(1, 1)");
    const r = await judge(root, (b) => (b.tool("Edit", { file_path: join(root, "src/x.js") }), b.bash("rm -rf / # not a check")), "Lint is clean.");
    expect(r.plan).toEqual([{ cmd: "npm run lint", checks: ["lint"], source: "script" }]);
  }, 60_000);

  it("uses the CI command when CI defines one", () => {
    const root = demo("a.equal(1, 1)");
    mkdirSync(join(root, ".github", "workflows"), { recursive: true });
    writeFileSync(
      join(root, ".github", "workflows", "ci.yml"),
      "on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test -- --reporter=spec\n",
    );
    const project = projectInfo(root);
    const report = verify({ sessions: [], scripts: project.scripts, root, ci: ciCommands(root, project.scripts) });
    expect(planRerun(report, project, ciCommands(root, project.scripts))[0]).toMatchObject({ cmd: "npm test -- --reporter=spec", source: "ci" });
  });
});

describe("re-run shell", () => {
  it("runs the command in shells without pipefail, and fails a broken pipeline where it can", async () => {
    const root = mkdtempSync(join(tmpdir(), "shippanda-sh-"));
    const [ok] = await runRerun([{ cmd: "true", checks: ["test"], source: "script" }], root, { timeoutMs: 10_000 });
    expect(ok!.exit).toBe(0);
    const [piped] = await runRerun([{ cmd: "false | cat", checks: ["test"], source: "script" }], root, { timeoutMs: 10_000 });
    // bash, zsh and newer dash support pipefail (exit 1); older dash can't, and runs the pipeline anyway (exit 0).
    expect([0, 1]).toContain(piped!.exit);
  });
});
