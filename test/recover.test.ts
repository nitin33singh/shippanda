import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { parseClaudeSession } from "../src/adapters/claude-code.js";
import { runSessionStartHook } from "../src/hooks/memory.js";
import { recapFor } from "../src/memory/recover.js";
import { projectInfo } from "../src/project/project.js";
import { session } from "./helpers.js";

beforeEach(() => {
  process.env.SHIPPANDA_CACHE_DIR = mkdtempSync(join(tmpdir(), "shippanda-cache-"));
});

/** A repo on branch feat/x with one committed file, plus a folder for session logs. */
function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "shippanda-rec-")));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/a.ts"), "export const a = 1;\n");
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
  git("add", "-A");
  git("commit", "-qm", "init");
  git("checkout", "-qb", "feat/x");
  const logs = mkdtempSync(join(tmpdir(), "shippanda-logs-"));
  return { root, logs };
}

// A made-up key, assembled at run time so no key-shaped text sits in the repo.
const FAKE_KEY = ["sk", "ant", "api03", "SECRET".repeat(4)].join("-");

/** A session that edits src/a.ts and whose last test run failed. */
function brokenSession(root: string, id = "old-session") {
  writeFileSync(join(root, "src/a.ts"), "export const a = 2;\n");
  return session({ cwd: root, branch: "feat/x", id })
    .prompt("make a configurable")
    .call(20_000)
    .tool("Edit", { file_path: join(root, "src/a.ts"), old_string: "1", new_string: "2" })
    .call(21_000)
    .bash(`npm test -- --token=${FAKE_KEY}`, { exit: 1, text: "1 failed: expected 1 to be 2" })
    .call(22_000);
}

describe("crash-safe recovery", () => {
  it("tells a new session where a broken-off session stopped, from its log only", async () => {
    const { root, logs } = setup();
    writeFileSync(join(logs, "old-session.jsonl"), brokenSession(root).jsonl());
    writeFileSync(join(logs, "new-session.jsonl"), "");
    const out = await runSessionStartHook({ cwd: root, source: "startup", session_id: "new-session", transcript_path: join(logs, "new-session.jsonl") });
    const text = (out as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
    expect(text).toContain("## Where you left off");
    expect(text).toContain("old-sess");
    expect(text).toContain("Changed and not committed: `src/a.ts`");
    expect(text).toMatch(/Last failing command: `npm test.*` \(exit 1\)/);
    expect(text).not.toContain("SECRETSECRET"); // redacted
    expect(text).not.toContain("make a configurable"); // never the user's prompt
    expect(text).not.toContain("expected 1 to be 2"); // never command output
  });

  it("says nothing when the work was committed and nothing failed", async () => {
    const { root, logs } = setup();
    writeFileSync(join(root, "src/a.ts"), "export const a = 2;\n");
    execFileSync("git", ["commit", "-qam", "done"], { cwd: root });
    const ok = session({ cwd: root, branch: "feat/x", id: "old-session" })
      .call(20_000)
      .tool("Edit", { file_path: join(root, "src/a.ts"), old_string: "1", new_string: "2" })
      .call(21_000)
      .bash("npm test", { exit: 0, text: "Tests 3 passed (3)" })
      .call(22_000);
    writeFileSync(join(logs, "old-session.jsonl"), ok.jsonl());
    expect(await runSessionStartHook({ cwd: root, source: "startup", session_id: "new", transcript_path: join(logs, "new.jsonl") })).toBeNull();
  });

  it("ignores other branches, sessions that only read, and compactions", async () => {
    const { root, logs } = setup();
    writeFileSync(
      join(logs, "other.jsonl"),
      session({ cwd: root, branch: "feat/other", id: "other" })
        .call(1000)
        .tool("Edit", { file_path: join(root, "src/a.ts") })
        .jsonl(),
    );
    const input = { cwd: root, session_id: "new", transcript_path: join(logs, "new.jsonl") };
    expect(await runSessionStartHook({ ...input, source: "startup" })).toBeNull();
    writeFileSync(join(logs, "old-session.jsonl"), brokenSession(root).jsonl());
    writeFileSync(
      join(logs, "reader.jsonl"),
      session({ cwd: root, branch: "feat/x", id: "reader" })
        .call(1000)
        .tool("Read", { file_path: join(root, "src/a.ts") })
        .jsonl(),
    );
    utimesSync(join(logs, "old-session.jsonl"), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    // the newest log only read files: recovery looks past it to the session that edited
    const out = await runSessionStartHook({ ...input, source: "startup" });
    expect(JSON.stringify(out)).toContain("old-sess");
    expect(await runSessionStartHook({ ...input, source: "compact" })).toBeNull();
  });

  it("stays quiet when the capsule was saved after the session's last step", () => {
    const { root } = setup();
    const s = parseClaudeSession(brokenSession(root).lines)!;
    const project = projectInfo(root);
    expect(recapFor(s, project, null)).not.toBeNull();
    expect(recapFor(s, project, Date.parse(s.endedAt ?? "") + 1000)).toBeNull();
    expect(recapFor(s, project, Date.parse(s.endedAt ?? "") - 1000)).not.toBeNull();
  });
});
