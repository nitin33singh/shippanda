import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { parseCodexSession, patchFiles } from "../src/adapters/codex.js";
import { lintCapsule } from "../src/format/lint.js";
import { autoCompactWindow, compactInstructions, runPreCompactHook, runSessionStartHook } from "../src/hooks/memory.js";
import { runStopHook } from "../src/hooks/stop.js";
import { branchSlug, findCapsule, newCapsule, replaceSection, sectionLines } from "../src/memory/capsuleFile.js";
import { loadCapsule } from "../src/memory/load.js";
import { fileRef, hash8, refState } from "../src/memory/refs.js";
import { session } from "./helpers.js";

beforeAll(() => {
  process.env.SHIPPANDA_CACHE_DIR = mkdtempSync(join(tmpdir(), "shippanda-cache-"));
});

const SRC = `export class Limiter {
  check(ip: string) {
    return true;
  }
}

export function slidingWindow(key: string, limit: number) {
  return { allowed: true, retryAfter: 0 };
}
`;

function repo(branch = "feat/rate-limit"): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "shippanda-mem-")));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", branch);
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/limit.ts"), SRC);
  git("add", "-A");
  git("commit", "-qm", "init");
  return root;
}

function transcript(root: string, build: (b: ReturnType<typeof session>) => void): string {
  const b = session({ cwd: root, branch: "feat/rate-limit", id: `s-${Math.random().toString(36).slice(2, 10)}` });
  build(b);
  const p = join(mkdtempSync(join(tmpdir(), "shippanda-tx-")), "t.jsonl");
  writeFileSync(p, b.jsonl());
  return p;
}

describe("capsule references", () => {
  it("hashes normalized text and outlines a file", () => {
    expect(hash8("a  \r\nb")).toBe(hash8("a\nb"));
    const root = repo();
    expect(fileRef(root, "src/limit.ts")).toMatch(/^ref src\/limit\.ts@[0-9a-f]{8} — Limiter, check\(\), slidingWindow\(\) \(9 lines\)$/);
  });

  it("detects changed and missing references", () => {
    const root = repo();
    const ref = fileRef(root, "src/limit.ts")!;
    const hash = /@([0-9a-f]{8})/.exec(ref)![1]!;
    expect(refState(root, { path: "src/limit.ts", symbol: null, lines: null, hash })).toBe("current");
    const symHash = hash8(SRC.split("\n").slice(6, 9).join("\n"));
    expect(refState(root, { path: "src/limit.ts", symbol: "slidingWindow", lines: null, hash: symHash })).toBe("current");
    writeFileSync(join(root, "src/limit.ts"), SRC.replace("limit: number", "limit: number, windowMs = 1000"));
    expect(refState(root, { path: "src/limit.ts", symbol: null, lines: null, hash })).toBe("changed");
    expect(refState(root, { path: "src/gone.ts", symbol: null, lines: null, hash })).toBe("missing");
  });
});

describe("capsule files", () => {
  it("slugs branches into valid ids", () => {
    expect(branchSlug("feat/Rate-Limit")).toBe("feat-rate-limit");
    expect(branchSlug("__x")).toBe("x");
    expect(branchSlug("///")).toBe("task-main");
  });

  it("creates a valid template and edits sections in place", () => {
    const text = newCapsule({ id: "feat-x", task: "Add X", branch: "feat/x", base: "abc1234" });
    expect(lintCapsule(text).filter((d) => d.severity === "error")).toEqual([]);
    const edited = replaceSection(text, "Next", ["- write the tests"]);
    expect(sectionLines(edited, "Next")).toEqual(["- write the tests"]);
    expect(sectionLines(edited, "Intent")).toEqual(sectionLines(text, "Intent"));
  });

  it("finds a capsule by its branch, else by file name", () => {
    const root = repo();
    mkdirSync(join(root, ".capsule"));
    writeFileSync(join(root, ".capsule/other.capsule.md"), newCapsule({ id: "other", task: "t", branch: "feat/rate-limit", base: null }));
    expect(findCapsule(root, "feat/rate-limit")).toBe(".capsule/other.capsule.md");
    expect(findCapsule(root, "feat/none")).toBeNull();
  });
});

describe("checkpoint and restart", () => {
  it("does nothing while the context is small", async () => {
    const root = repo();
    const t = transcript(root, (b) =>
      b
        .prompt("add rate limiting")
        .call(40_000)
        .tool("Edit", { file_path: join(root, "src/limit.ts") })
        .call(41_000, { text: "Done." }),
    );
    expect(await runStopHook({ transcript_path: t, cwd: root, session_id: "small" })).toBeNull();
  });

  it("asks the agent once to save the task, then tells the user to /clear", async () => {
    const root = repo();
    const path = join(root, ".capsule/feat-rate-limit.capsule.md");
    const t1 = transcript(root, (b) =>
      b
        .prompt("add rate limiting")
        .call(120_000)
        .tool("Edit", { file_path: join(root, "src/limit.ts") })
        .bash("npm test")
        .call(160_000, { text: "Working on it." }),
    );
    const first = await runStopHook({ transcript_path: t1, cwd: root, session_id: "big" });
    expect(first).toMatchObject({ decision: "block" });
    expect((first as { reason: string }).reason).toContain(".capsule/feat-rate-limit.capsule.md");
    // ShipPanda already filled the facts: file outlines and check commands.
    const saved = readFileSync(path, "utf8");
    expect(saved).toMatch(/- ref src\/limit\.ts@[0-9a-f]{8} — Limiter/);
    expect(saved).toContain("- cmd test: npm test");

    // Not asked again right away.
    expect(await runStopHook({ transcript_path: t1, cwd: root, session_id: "big" })).toBeNull();

    // The agent fills the capsule; the next stop tells the user to /clear.
    writeFileSync(
      path,
      replaceSection(replaceSection(saved, "Intent", ["Goal: limit failed logins.", "- [AC1] 5 failures per IP → 429"]), "Next", ["- add the reset test"]),
    );
    const t2 = transcript(root, (b) =>
      b.prompt("add rate limiting").call(160_000).tool("Edit", { file_path: path }).call(165_000, { text: "Saved the capsule." }),
    );
    const second = await runStopHook({ transcript_path: t2, cwd: root, session_id: "big2" });
    expect(second).toMatchObject({ systemMessage: expect.stringContaining("/clear") });
  });

  it("restarts on its own when Claude Code's auto-compact window is set", async () => {
    const root = repo();
    const path = join(root, ".capsule/feat-rate-limit.capsule.md");
    const t1 = transcript(root, (b) =>
      b
        .prompt("add rate limiting")
        .call(160_000)
        .tool("Edit", { file_path: join(root, "src/limit.ts") })
        .call(161_000, { text: "Working." }),
    );
    await runStopHook({ transcript_path: t1, cwd: root, session_id: "auto" });
    writeFileSync(path, replaceSection(readFileSync(path, "utf8"), "Intent", ["Goal: limit failed logins.", "- [AC1] 5 failures per IP → 429"]));
    const t2 = transcript(root, (b) => b.prompt("add rate limiting").call(162_000).tool("Edit", { file_path: path }).call(163_000, { text: "Saved." }));
    process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = "180000";
    try {
      const out = await runStopHook({ transcript_path: t2, cwd: root, session_id: "auto2" });
      expect((out as { systemMessage: string }).systemMessage).toMatch(/restart lean on its own/);
    } finally {
      delete process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
    }

    // Before compaction: the capsule is refreshed and the summary is told to stay tiny.
    const instructions = await runPreCompactHook({ transcript_path: t2, cwd: root, trigger: "auto" });
    expect(instructions).toBe(compactInstructions(".capsule/feat-rate-limit.capsule.md"));
    // A user's own /compact instructions win.
    expect(await runPreCompactHook({ transcript_path: t2, cwd: root, trigger: "manual", custom_instructions: "focus on the tests" })).toBeNull();
    // After compaction, the capsule comes back.
    expect(await runSessionStartHook({ cwd: root, source: "compact" })).toMatchObject({
      hookSpecificOutput: { additionalContext: expect.stringContaining("limit failed logins") },
    });
  });

  it("sets the auto-compact window a little above the checkpoint, never below Claude Code's minimum", () => {
    expect(autoCompactWindow()).toBe(180_000);
    expect(autoCompactWindow(60_000)).toBe(100_000);
    expect(autoCompactWindow(300_000)).toBe(360_000);
  });

  it("reloads the capsule at session start, compact and marked when files changed", async () => {
    const root = repo();
    mkdirSync(join(root, ".capsule"));
    const ref = fileRef(root, "src/limit.ts")!;
    let text = newCapsule({ id: "feat-rate-limit", task: "Rate-limit login", branch: "feat/rate-limit", base: null });
    text = replaceSection(text, "Intent", ["Goal: limit failed logins.", "- [AC1] 5 failures per IP → 429"]);
    text = replaceSection(text, "Next", ["- add the reset test"]);
    text = replaceSection(text, "Context", [`- ${ref}`, "- cmd test: npm test"]);
    text = replaceSection(text, "Evidence", ["- AC1 ⚠️ no test covers it", "- claim ✅ lint passed"]);
    writeFileSync(join(root, ".capsule/feat-rate-limit.capsule.md"), text);

    const out = await runSessionStartHook({ cwd: root, source: "clear" });
    const ctx = (out as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
    expect(ctx).toContain("Task: Rate-limit login");
    expect(ctx).toContain("- [AC1] 5 failures per IP → 429");
    expect(ctx).toContain("- add the reset test");
    expect(ctx).toContain("AC1 ⚠️ no test covers it");
    expect(ctx).not.toContain("lint passed");
    expect(ctx).not.toContain("[changed since");

    writeFileSync(join(root, "src/limit.ts"), `${SRC}\nexport const x = 1;\n`);
    const loaded = loadCapsule(root, ".capsule/feat-rate-limit.capsule.md")!;
    expect(loaded.changed).toBe(1);
    expect(loaded.text).toContain("[changed since the capsule was saved");
    expect(loaded.tokens).toBeLessThan(600);
  });

  it("stays out of the way with memory off or no capsule", async () => {
    const root = repo();
    expect(await runSessionStartHook({ cwd: root })).toBeNull();
    writeFileSync(join(root, ".shippanda.json"), JSON.stringify({ memory: { enabled: false } }));
    mkdirSync(join(root, ".capsule"));
    writeFileSync(join(root, ".capsule/feat-rate-limit.capsule.md"), newCapsule({ id: "feat-rate-limit", task: "t", branch: "feat/rate-limit", base: null }));
    expect(await runSessionStartHook({ cwd: root })).toBeNull();
  });
});

describe("codex sessions (experimental)", () => {
  const line = (type: string, payload: object, s = 0) => JSON.stringify({ timestamp: `2026-01-01T10:00:${String(s).padStart(2, "0")}Z`, type, payload });

  it("reads prompts, shell commands with exit codes, patches and token usage", () => {
    const s = parseCodexSession([
      line("session_meta", { id: "abc-123", cwd: "/work/app", git: { branch: "feat/x" } }, 0),
      line("event_msg", { type: "user_message", message: "add rate limiting" }, 1),
      line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>cwd</environment_context>" }] }, 1),
      line(
        "response_item",
        { type: "custom_tool_call", name: "apply_patch", call_id: "c1", input: "*** Begin Patch\n*** Update File: src/limit.ts\n@@\n-a\n+b\n*** End Patch" },
        2,
      ),
      line("response_item", { type: "custom_tool_call_output", call_id: "c1", output: "Success. Updated the following files:\nM src/limit.ts" }, 3),
      line(
        "response_item",
        { type: "function_call", name: "shell", call_id: "c2", arguments: JSON.stringify({ command: ["bash", "-lc", "npm test"], workdir: "/work/app" }) },
        4,
      ),
      line("response_item", { type: "function_call_output", call_id: "c2", output: JSON.stringify({ output: "1 failed", metadata: { exit_code: 1 } }) }, 5),
      line(
        "event_msg",
        {
          type: "token_count",
          info: { total_token_usage: { total_tokens: 900 }, last_token_usage: { input_tokens: 800, cached_input_tokens: 600, output_tokens: 100 } },
        },
        6,
      ),
      line(
        "event_msg",
        {
          type: "token_count",
          info: { total_token_usage: { total_tokens: 900 }, last_token_usage: { input_tokens: 800, cached_input_tokens: 600, output_tokens: 100 } },
        },
        6,
      ),
      line("event_msg", { type: "agent_message", message: "All tests pass." }, 7),
    ])!;
    expect(s).toMatchObject({ agent: "codex", id: "abc-123", cwd: "/work/app", branch: "feat/x" });
    expect(s.turns.map((t) => [t.prompt, t.finalText])).toEqual([["add rate limiting", "All tests pass."]]);
    expect(s.events.map((e) => e.kind)).toEqual(["edit", "command"]);
    expect(s.events[0]).toMatchObject({ files: ["/work/app/src/limit.ts"] });
    expect(s.events[1]).toMatchObject({ cmd: "npm test", exit: 1 });
    expect(s.calls).toEqual([{ t: "2026-01-01T10:00:06Z", usage: { input: 200, cacheWrite: 0, cacheRead: 600, output: 100 }, context: 800 }]);
  });

  it("reads exit codes from plain-text output and patch file lists", () => {
    const s = parseCodexSession([
      line("session_meta", { id: "x", cwd: "/w" }),
      line("response_item", { type: "function_call", name: "exec_command", call_id: "a", arguments: JSON.stringify({ cmd: "pytest -q" }) }),
      line("response_item", { type: "function_call_output", call_id: "a", output: "Exit code: 0\nWall time: 1s\nOutput:\n3 passed" }),
    ])!;
    expect(s.events[0]).toMatchObject({ kind: "command", cmd: "pytest -q", exit: 0 });
    expect(patchFiles("*** Add File: a.ts\n*** Update File: b.ts\n*** Move to: c.ts\n*** Delete File: d.ts")).toEqual(["a.ts", "b.ts", "c.ts", "d.ts"]);
    expect(parseCodexSession(["not json", ""])).toBeNull();
  });
});
