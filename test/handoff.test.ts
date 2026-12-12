import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { GateResult } from "../src/gate/gate.js";
import { buildHandoff } from "../src/handoff/build.js";
import { drift, readCapsuleInfo, RECEIPT_MARKER, renderReceipt } from "../src/handoff/receipt.js";
import { reviewBrief, reviewDiff } from "../src/handoff/review.js";
import { newCapsule, replaceSection } from "../src/memory/capsuleFile.js";
import { projectInfo } from "../src/verify/project.js";

beforeAll(() => {
  process.env.SHIPPANDA_CACHE_DIR = mkdtempSync(join(tmpdir(), "shippanda-cache-"));
});

function repo(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "shippanda-pr-")));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  mkdirSync(join(root, "src/auth"), { recursive: true });
  writeFileSync(join(root, "src/auth/login.ts"), "export const login = () => 1;\n");
  writeFileSync(join(root, "package-lock.json"), "{}\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  git("checkout", "-qb", "feat/rate-limit");
  return root;
}

function capsule(root: string) {
  mkdirSync(join(root, ".capsule"), { recursive: true });
  let text = newCapsule({ id: "feat-rate-limit", task: "Rate-limit login", branch: "feat/rate-limit", base: null });
  text = replaceSection(text, "Intent", ["Goal: limit failed logins in src/auth/login.ts.", "- [AC1] 5 failures per IP → 429"]);
  text = replaceSection(text, "Decisions", ["- D1 Reuse slidingWindow() from src/mw/ — already Redis-backed. (s1)"]);
  writeFileSync(join(root, ".capsule/feat-rate-limit.capsule.md"), text);
}

const EMPTY_GATE: GateResult = { files: [], findings: [], toolsRun: [], indexIncomplete: false };

describe("drift", () => {
  it("flags changed files the capsule doesn't account for", () => {
    const root = repo();
    capsule(root);
    const cap = readCapsuleInfo(root, ".capsule/feat-rate-limit.capsule.md")!;
    const changed = ["src/auth/login.ts", "src/mw/throttle.ts", "src/utils/date.ts", "README.md", ".capsule/feat-rate-limit.capsule.md"];
    expect(drift(changed, cap, (p) => p.endsWith(".md"))).toEqual(["src/utils/date.ts"]);
  });
});

describe("receipt", () => {
  it("renders task, intent, gate, drift and decisions with a marker", () => {
    const root = repo();
    capsule(root);
    const cap = readCapsuleInfo(root, ".capsule/feat-rate-limit.capsule.md");
    const text = renderReceipt({
      branch: "feat/rate-limit",
      base: "abc1234",
      changed: ["src/auth/login.ts", "src/utils/date.ts"],
      capsule: cap,
      report: null,
      gate: {
        ...EMPTY_GATE,
        findings: [{ check: "secret", level: "fail", tool: "shippanda", file: "src/auth/login.ts", line: 3, rule: "aws-access-key", message: "AWS access key (AKIA…)", hint: "move it to an environment variable" }],
      },
      drift: ["src/utils/date.ts"],
    });
    expect(text.startsWith(RECEIPT_MARKER)).toBe(true);
    expect(text).toContain("**Rate-limit login** · `feat/rate-limit` · 2 files changed since `abc1234`");
    expect(text).toContain("- [AC1] 5 failures per IP → 429");
    expect(text).toContain("No agent session found");
    expect(text).toContain("- ✖ **secret** `src/auth/login.ts:3` AWS access key (AKIA…) → move it to an environment variable");
    expect(text).toContain("- 🔍 `src/utils/date.ts` changed, but the task capsule doesn't mention it.");
    expect(text).toContain("- D1 Reuse slidingWindow()");
  });

  it("builds a full handoff from a repo, without a capsule", async () => {
    const root = repo();
    writeFileSync(join(root, "src/auth/login.ts"), "export const login = () => 2;\n");
    const h = await buildHandoff(projectInfo(root), [], { base: "main", noTools: true });
    expect(h.receipt).toContain("`feat/rate-limit` · 1 file changed since `main`");
    expect(h.receipt).toContain("✔ No copied code, secrets or lint problems");
    expect(h.receipt).not.toContain("### Drift");
  });
});

describe("review brief", () => {
  it("contains instructions, the receipt and the diff, but no lockfiles or capsules", () => {
    const root = repo();
    capsule(root);
    writeFileSync(join(root, "src/auth/login.ts"), "export const login = () => 2;\n");
    writeFileSync(join(root, "package-lock.json"), '{"changed":true}\n');
    const { diff, truncated } = reviewDiff(root, "main", 1500);
    expect(truncated).toBe(false);
    expect(diff).toContain("+export const login = () => 2;");
    expect(diff).not.toContain("package-lock.json");
    expect(diff).not.toContain(".capsule");
    const brief = reviewBrief({ capsule: readCapsuleInfo(root, ".capsule/feat-rate-limit.capsule.md"), receipt: `${RECEIPT_MARKER}\n## receipt`, diff, truncated });
    expect(brief).toContain("You are an independent code reviewer");
    expect(brief).not.toContain(RECEIPT_MARKER);
    expect(brief).toContain("```diff\ndiff --git");
  });

  it("cuts long diffs and says so", () => {
    const root = repo();
    writeFileSync(join(root, "src/auth/login.ts"), Array.from({ length: 50 }, (_, i) => `export const x${i} = ${i};`).join("\n"));
    const { diff, truncated } = reviewDiff(root, "main", 10);
    expect(truncated).toBe(true);
    expect(diff.split("\n")).toHaveLength(10);
    expect(reviewBrief({ capsule: null, receipt: "r", diff, truncated })).toContain("The diff was cut to fit");
  });
});
