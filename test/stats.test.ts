import { describe, expect, it } from "vitest";
import { parseClaudeSession } from "../src/adapters/claude-code.js";
import { computeStats, simulateCheckpoint } from "../src/stats/compute.js";
import type { Session } from "../src/session/types.js";
import { session } from "./helpers.js";

const parse = (lines: string[]) => parseClaudeSession(lines) as Session;

describe("simulateCheckpoint", () => {
  it("restarts at the threshold, charging the save turn and the capsule", () => {
    const b = session().prompt("x");
    for (const c of [50_000, 100_000, 150_000, 200_000, 250_000]) b.call(c);
    const r = simulateCheckpoint([parse(b.lines)], 120_000, 2_000);
    // actual 750k; simulated 50k, 100k, (150k save) 52k, 102k, (152k save) 52k = 658k
    expect(r.restarts).toBe(2);
    expect(r.savedShare).toBeCloseTo(1 - 658_000 / 750_000, 5);
    expect(r.costSavedShare).toBeLessThan(r.savedShare); // a cold cache costs more than cached re-sends
  });

  it("charges a re-read for files read before a restart and touched after it", () => {
    const b = session()
      .prompt("x")
      .call(50_000)
      .tool("Read", { file_path: "/w/a.ts" }, { text: "x".repeat(40_000) })
      .call(110_000)
      .call(130_000);
    b.tool("Edit", { file_path: "/w/a.ts" }).call(140_000);
    const r = simulateCheckpoint([parse(b.lines)], 120_000, 2_000);
    expect(r.restarts).toBe(1);
    expect(r.rereadTokens).toBe(10_000);
  });

  it("saves nothing when context never crosses the threshold", () => {
    const s = parse(session().prompt("x").call(10_000).call(20_000).lines);
    expect(simulateCheckpoint([s], 100_000, 2_000)).toMatchObject({ savedShare: 0, restarts: 0, rereadTokens: 0 });
  });
});

describe("computeStats", () => {
  const verified = session({ id: "a", branch: "feat/a" })
    .prompt("task")
    .call(50_000)
    .tool("Read", { file_path: "a.ts" })
    .tool("Grep", { pattern: "x" })
    .call(55_000)
    .tool("Edit", { file_path: "a.ts" })
    .call(56_000)
    .bash("npm test")
    .call(57_000, { text: "All tests pass." })
    .cost(2);

  const stale = session({ id: "b", branch: "feat/a" })
    .prompt("continue")
    .call(50_000)
    .bash("npm test")
    .tool("Edit", { file_path: "a.ts" })
    .call(60_000, { text: "Fixed it, tests pass." })
    .cost(1);

  const partial = session({ id: "c", branch: "feat/c" })
    .prompt("task")
    .call(40_000)
    .tool("Write", { file_path: "b.ts" })
    .bash("npx vitest run src/b.test.ts")
    .call(41_000, { text: "Tests pass." });

  const unchecked = session({ id: "d", branch: "feat/d" }).prompt("t").call(30_000).tool("Edit", { file_path: "c.ts" }).call(31_000);

  const r = computeStats(
    [verified, stale, partial, unchecked].map((b) => parse(b.lines)),
    { home: "/nowhere" },
  );

  it("aggregates totals", () => {
    expect(r.sessions).toBe(4);
    expect(r.costUSD).toBe(3);
    expect(r.context.baselineMedian).toBe(45_000);
  });

  it("classifies the verification gap", () => {
    expect(r.verification).toMatchObject({
      editingSessions: 4,
      noChecks: 1,
      checksOnlyBeforeLastEdit: 1,
      checkedAfterLastEdit: 2,
    });
  });

  it("only backs 'tests pass' with a full, passing run after the last edit", () => {
    expect(r.verification).toMatchObject({
      testsPassClaims: 3,
      testsPassBacked: 1,
      testsPassNoRunAfterEdit: 1, // stale
      testsPassPartialOnly: 1,
      testsPassFailedOrUnknown: 0,
    });
  });

  it("finds follow-up sessions on the same project and branch", () => {
    expect(r.reRamp).toMatchObject({ tasks: 3, multiSessionTasks: 1, followUpSessions: 1 });
  });

  it("counts exploration before the first edit", () => {
    expect(r.exploration.readsBeforeFirstEditP90).toBe(2);
  });

  it("cost shares sum to 1", () => {
    const s = r.costShare;
    expect(s.input + s.cacheWrite + s.cacheRead + s.output).toBeCloseTo(1, 6);
  });
});
