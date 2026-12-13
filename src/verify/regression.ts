/**
 * Regression proof: a test proves a fix only if it fails on the code from
 * before the task and passes on the code now. ShipPanda checks out the base
 * commit in a temporary git worktree, copies in the task's test files, and runs
 * the test there and in your working tree. Your checkout is never touched.
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { changedFiles } from "../gate/changes.js";
import { isTestPath } from "../gate/repoIndex.js";

export type ProofStatus = "proven" | "not-proven" | "unverified";

export interface RunOutcome {
  exit: number | null;
  timedOut: boolean;
  /** How the run ended, in words: "passed", "assertion failed", "errored", … */
  how: string;
}

export interface RegressionProof {
  test: string;
  name: string | null;
  command: string;
  base: string;
  before: RunOutcome | null;
  after: RunOutcome | null;
  status: ProofStatus;
  detail: string;
}

const TAIL = 6000;
/** Dependency folders linked into the temporary worktree, so tests can run without a fresh install. */
const DEP_DIRS = ["node_modules", "vendor", ".venv", "venv", "target"];

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function deps(root: string): Record<string, string> {
  try {
    const p = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    return { ...p.dependencies, ...p.devDependencies };
  } catch {
    return {};
  }
}

/** The command that runs one test file (and optionally one test by name) with the project's runner. */
export function testCommand(root: string, file: string, name: string | null): string | null {
  const ext = extname(file).toLowerCase();
  const n = name ? q(name) : null;
  if ([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".jsx", ".tsx"].includes(ext)) {
    const d = deps(root);
    if (d.vitest) return `npx vitest run ${q(file)}${n ? ` -t ${n}` : ""}`;
    if (d.jest) return `npx jest ${q(file)}${n ? ` -t ${n}` : ""}`;
    if (d.mocha) return `npx mocha ${q(file)}${n ? ` -g ${n}` : ""}`;
    if ([".ts", ".mts", ".cts", ".tsx"].includes(ext)) return null;
    return `node --test${n ? ` --test-name-pattern=${n}` : ""} ${q(file)}`;
  }
  if (ext === ".py") {
    const py = existsSync(join(root, ".venv", "bin", "python")) ? ".venv/bin/python" : "python3";
    return `${py} -m pytest -q ${q(file)}${n ? ` -k ${n}` : ""}`;
  }
  if (ext === ".go") return `go test ./${dirname(file)}${n ? ` -run ${n}` : ""}`;
  if (ext === ".php") return `vendor/bin/phpunit ${q(file)}${n ? ` --filter ${n}` : ""}`;
  if (ext === ".rb")
    return existsSync(join(root, ".rspec")) || /_spec\.rb$/.test(file) ? `bundle exec rspec ${q(file)}` : `ruby -Itest ${q(file)}${n ? ` -n /${name}/` : ""}`;
  if (ext === ".rs" && name) return `cargo test ${n}`;
  return null;
}

/** Output that means the runner didn't get to run the test: no verdict either way. */
const SETUP =
  /command not found|: not found$|Could not find '[^']+'|No test files found|no tests? (?:found|ran|to run)|collected 0 items|Cannot find (?:package|module) '(?:vitest|jest|mocha)|ERR_MODULE_NOT_FOUND.*node_modules|pytest: not found|No module named pytest|no Go files|could not find `Cargo.toml`/im;
const ASSERTION = /AssertionError|assert(?:ion)? failed|expected .* (?:to|but)|Expected:|toBe|toEqual|assert_equal|Failed asserting|FAIL(?:ED)?\b/;

function classify(exit: number | null, timedOut: boolean, out: string): RunOutcome {
  if (timedOut) return { exit, timedOut, how: "timed out" };
  if (exit === null) return { exit, timedOut, how: "didn't finish" };
  // 126/127: the shell couldn't run the command at all, whatever its message says.
  if (exit === 126 || exit === 127 || SETUP.test(out)) return { exit, timedOut, how: "couldn't run the test" };
  if (exit === 0) return { exit, timedOut, how: "passed" };
  return { exit, timedOut, how: ASSERTION.test(out) ? "assertion failed" : "errored" };
}

function run(cmd: string, cwd: string, timeoutMs: number): Promise<RunOutcome> {
  return new Promise((resolve) => {
    let out = "";
    let timedOut = false;
    const child = spawn("sh", ["-c", cmd], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, CI: "1", NO_COLOR: "1", FORCE_COLOR: "0" },
      detached: true,
    });
    const keep = (d: Buffer) => (out = (out + d.toString()).slice(-TAIL));
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutMs);
    child.on("error", () => (clearTimeout(timer), resolve(classify(null, timedOut, out))));
    child.on("close", (code) => (clearTimeout(timer), resolve(classify(timedOut ? null : code, timedOut, out))));
  });
}

const git = (root: string, args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** Proves (or not) that `test` fails before the task (at `base`) and passes now. */
export async function proveRegression(
  root: string,
  opts: { test: string; name?: string | null; base: string; command?: string | null; timeoutMs?: number },
): Promise<RegressionProof> {
  const name = opts.name ?? null;
  const command = opts.command ? opts.command.replace(/\{file\}/g, q(opts.test)).replace(/\{name\}/g, name ? q(name) : "") : testCommand(root, opts.test, name);
  const base = git(root, ["rev-parse", "--short", opts.base]).trim();
  const result = (status: ProofStatus, detail: string, before: RunOutcome | null = null, after: RunOutcome | null = null): RegressionProof => ({
    test: opts.test,
    name,
    command: command ?? "",
    base,
    before,
    after,
    status,
    detail,
  });
  if (!command) return result("unverified", `no known test runner for ${opts.test}; pass --cmd "<command with {file}>"`);
  if (!existsSync(join(root, opts.test))) return result("unverified", `${opts.test} doesn't exist`);
  const timeoutMs = opts.timeoutMs ?? 600_000;

  const dir = mkdtempSync(join(tmpdir(), "shippanda-regression-"));
  const wt = join(dir, "before");
  try {
    git(root, ["worktree", "add", "--detach", "--quiet", wt, opts.base]);
    // The task's test files (the test itself plus new fixtures and helpers), copied into the old code.
    const tests = new Set([opts.test, ...changedFiles(root, opts.base).filter((f) => isTestPath(f) && existsSync(join(root, f)))]);
    for (const f of tests) {
      mkdirSync(dirname(join(wt, f)), { recursive: true });
      copyFileSync(join(root, f), join(wt, f));
    }
    for (const d of DEP_DIRS) if (existsSync(join(root, d)) && !existsSync(join(wt, d))) symlinkSync(join(root, d), join(wt, d));

    const before = await run(command, wt, timeoutMs);
    const after = await run(command, root, timeoutMs);
    const b = `before (${base}): ${before.how}`;
    const a = `now: ${after.how}`;
    if (before.how === "passed") return result("not-proven", `${b}, so it doesn't prove the change fixed anything; ${a}`, before, after);
    if (after.how === "assertion failed" || after.how === "errored") return result("not-proven", `${a}; ${b}`, before, after);
    if (after.how !== "passed" || !["assertion failed", "errored"].includes(before.how)) return result("unverified", `${b}; ${a}`, before, after);
    return result("proven", `fails before the change (${before.how}, at ${base}), passes now`, before, after);
  } catch (e) {
    return result("unverified", `couldn't set up the old code: ${(e as Error).message.split("\n")[0]}`);
  } finally {
    try {
      git(root, ["worktree", "remove", "--force", wt]);
    } catch {
      /* already gone */
    }
    rmSync(dir, { recursive: true, force: true });
    try {
      git(root, ["worktree", "prune"]);
    } catch {
      /* ignore */
    }
  }
}

/** One Evidence line for the capsule. */
export function proofLine(p: RegressionProof, subject = "regression"): string {
  const sym = p.status === "proven" ? "✅" : p.status === "not-proven" ? "❌" : "⚠️";
  return `- ${subject} ${sym} ${p.test}${p.name ? ` "${p.name}"` : ""}: ${p.detail}`;
}
