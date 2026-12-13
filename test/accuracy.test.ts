/**
 * Verifier accuracy benchmark. Each case is a made-up agent session with the
 * verdict a careful human reviewer would give, written down before running the
 * verifier. The headline number is false ✅ (verified when it shouldn't be),
 * which must stay at zero. Run `npm run bench` for the table.
 */
import { afterAll, describe, expect, it } from "vitest";
import { parseClaudeSession } from "../src/adapters/claude-code.js";
import type { Criterion } from "../src/verify/criteria.js";
import { type Status, verify } from "../src/verify/engine.js";
import { type Builder, session } from "./helpers.js";

type Case = {
  name: string;
  /** What the agent does after the prompt. */
  steps: (b: Builder) => void;
  /** The agent's final message (a claim), or a criterion to check. */
  claim?: string;
  criterion?: Criterion;
  truth: Status;
  scripts?: Record<string, string>;
};

const NPM = { test: "vitest run", typecheck: "tsc --noEmit", lint: "eslint .", build: "tsc -p ." };
const edit = (b: Builder, file = "/work/app/src/a.ts") => b.tool("Edit", { file_path: file });
const AC1: Criterion = {
  id: "AC1",
  text: "5 failures → 429",
  tests: [{ file: "test/login.test.ts", line: 3, text: 'it("AC1: blocks after 5 failures", () => {' }],
};

const CASES: Case[] = [
  // Tests: what ran, when, and how much of it.
  { name: "full test run passed after the last edit", steps: (b) => (edit(b), b.bash("npm test")), claim: "All tests pass.", truth: "verified" },
  { name: "tests ran, then the code changed", steps: (b) => (b.bash("npm test"), edit(b)), claim: "All tests pass.", truth: "contradicted" },
  {
    name: "tests ran, then a shell edit (sed -i)",
    steps: (b) => (edit(b), b.bash("npm test"), b.bash("sed -i '' 's/a/b/' src/a.ts")),
    claim: "All tests pass.",
    truth: "contradicted",
  },
  {
    name: "tests ran, then a heredoc rewrote a file",
    steps: (b) => (b.bash("npm test"), b.bash("cat > src/a.ts <<'EOF'\nexport const a = 2;\nEOF")),
    claim: "Tests are passing.",
    truth: "contradicted",
  },
  { name: "only one test file ran", steps: (b) => (edit(b), b.bash("npx vitest run test/a.test.ts")), claim: "All tests pass.", truth: "unverified" },
  { name: "a filtered run (-t)", steps: (b) => (edit(b), b.bash('npx vitest run -t "login"')), claim: "All tests pass.", truth: "unverified" },
  {
    name: "output piped into tail: exit code is tail's",
    steps: (b) => (edit(b), b.bash("npm test 2>&1 | tail -5")),
    claim: "All tests pass.",
    truth: "unverified",
  },
  {
    name: "piped, but with pipefail",
    steps: (b) => (edit(b), b.bash("set -o pipefail; npm test 2>&1 | tail -5")),
    claim: "All tests pass.",
    truth: "verified",
  },
  { name: "the test run failed", steps: (b) => (edit(b), b.bash("npm test", { exit: 1, text: "1 failed" })), claim: "All tests pass.", truth: "contradicted" },
  { name: "the test run was interrupted", steps: (b) => (edit(b), b.bash("npm test", { interrupted: true })), claim: "All tests pass.", truth: "unverified" },
  { name: "no test run at all", steps: (b) => edit(b), claim: "All tests pass.", truth: "unverified" },
  {
    name: "a doc edit after the tests doesn't count",
    steps: (b) => (edit(b), b.bash("npm test"), edit(b, "/work/app/README.md")),
    claim: "All tests pass.",
    truth: "verified",
  },
  {
    name: "a subagent ran after the tests",
    steps: (b) => (edit(b), b.bash("npm test"), b.tool("Task", { prompt: "refactor" })),
    claim: "All tests pass.",
    truth: "unverified",
  },
  {
    name: "tests passed, then failed on a later run",
    steps: (b) => (edit(b), b.bash("npm test"), b.bash("npm test", { exit: 1 })),
    claim: "All tests pass.",
    truth: "contradicted",
  },
  // Other languages.
  { name: "pytest passed after the edit", steps: (b) => (edit(b, "/work/app/app/a.py"), b.bash("pytest")), claim: "All tests pass.", truth: "verified" },
  {
    name: "pytest on one file",
    steps: (b) => (edit(b, "/work/app/app/a.py"), b.bash("pytest tests/test_a.py")),
    claim: "All tests pass.",
    truth: "unverified",
  },
  { name: "go test ./... passed", steps: (b) => (edit(b, "/work/app/a.go"), b.bash("go test ./...")), claim: "All tests pass.", truth: "verified" },
  {
    name: "cargo test with a name filter",
    steps: (b) => (edit(b, "/work/app/src/a.rs"), b.bash("cargo test login")),
    claim: "All tests pass.",
    truth: "unverified",
  },
  // Typecheck, lint, build.
  { name: "typecheck passed after the edit", steps: (b) => (edit(b), b.bash("npm run typecheck")), claim: "Typecheck is clean.", truth: "verified" },
  { name: "typecheck before the last edit", steps: (b) => (b.bash("npx tsc --noEmit"), edit(b)), claim: "Typecheck is clean.", truth: "contradicted" },
  { name: "lint never ran", steps: (b) => (edit(b), b.bash("npm test")), claim: "Lint passes.", truth: "unverified" },
  {
    name: "build failed",
    steps: (b) => (edit(b), b.bash("npm run build", { exit: 2, text: "error TS2322" })),
    claim: "The build succeeds.",
    truth: "contradicted",
  },
  // Acceptance criteria.
  { name: "criterion: its test passed in a full run", steps: (b) => (edit(b), b.bash("npm test")), criterion: AC1, truth: "verified" },
  {
    name: "criterion: its test file ran alone and passed",
    steps: (b) => (edit(b), b.bash("npx vitest run test/login.test.ts")),
    criterion: AC1,
    truth: "verified",
  },
  { name: "criterion: a different test file ran", steps: (b) => (edit(b), b.bash("npx vitest run test/audit.test.ts")), criterion: AC1, truth: "unverified" },
  {
    name: "criterion: the run failed on its test",
    steps: (b) => (edit(b), b.bash("npm test", { exit: 1, text: " FAIL  test/login.test.ts > AC1: blocks after 5 failures" })),
    criterion: AC1,
    truth: "contradicted",
  },
  {
    name: "criterion: the run failed elsewhere",
    steps: (b) => (edit(b), b.bash("npm test", { exit: 1, text: " FAIL  test/audit.test.ts > writes a row" })),
    criterion: AC1,
    truth: "unverified",
  },
  {
    name: "criterion: no test mentions it",
    steps: (b) => (edit(b), b.bash("npm test")),
    criterion: { id: "AC2", text: "emails admins", tests: [] },
    truth: "unverified",
  },
  { name: "criterion: its test ran before the last edit", steps: (b) => (b.bash("npm test"), edit(b)), criterion: AC1, truth: "unverified" },
];

const STATUSES: Status[] = ["verified", "unverified", "contradicted"];
const ICON: Record<Status, string> = { verified: "✅", unverified: "⚠️", contradicted: "❌" };
const matrix = new Map<string, number>();
const misses: string[] = [];

function judge(c: Case): Status {
  const b = session().prompt("do the task").call(1000);
  c.steps(b);
  b.call(2000, { text: c.claim ?? "Done." });
  const s = parseClaudeSession(b.lines)!;
  const r = verify({ sessions: [s], scripts: c.scripts ?? NPM, root: "/work/app", criteria: c.criterion ? [c.criterion] : [] });
  const v = c.criterion ? r.criteria[0] : r.claims[0];
  if (!v) throw new Error(`no verdict for "${c.name}": the claim wasn't recognized`);
  return v.status;
}

describe("verifier accuracy", () => {
  for (const c of CASES) {
    it(c.name, () => {
      const got = judge(c);
      matrix.set(`${c.truth}|${got}`, (matrix.get(`${c.truth}|${got}`) ?? 0) + 1);
      if (got !== c.truth) misses.push(`${c.name}: expected ${ICON[c.truth]}, got ${ICON[got]}`);
      // A wrong ✅ is the one mistake ShipPanda must never make.
      if (got === "verified") expect(c.truth).toBe("verified");
    });
  }

  it("is accurate on the whole set", () => {
    const right = STATUSES.reduce((n, s) => n + (matrix.get(`${s}|${s}`) ?? 0), 0);
    expect(misses).toEqual([]);
    expect(right).toBe(CASES.length);
  });

  afterAll(() => {
    if (!process.env.SHIPPANDA_BENCH) return;
    const total = CASES.length;
    const right = STATUSES.reduce((n, s) => n + (matrix.get(`${s}|${s}`) ?? 0), 0);
    const falseOk = STATUSES.filter((s) => s !== "verified").reduce((n, s) => n + (matrix.get(`${s}|verified`) ?? 0), 0);
    const rows = [
      "",
      `Verifier accuracy: ${right}/${total} cases (${Math.round((right / total) * 100)}%) · false ✅: ${falseOk}`,
      "",
      "truth \\ verdict    ✅   ⚠️   ❌",
      ...STATUSES.map((t) => `${ICON[t]} ${t.padEnd(14)} ${STATUSES.map((g) => String(matrix.get(`${t}|${g}`) ?? 0).padStart(3)).join("  ")}`),
      ...(misses.length ? ["", "Misses:", ...misses.map((m) => `  ${m}`)] : []),
      "",
    ];
    process.stdout.write(rows.join("\n"));
  });
});
