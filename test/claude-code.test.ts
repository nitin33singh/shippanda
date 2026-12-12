import { describe, expect, it } from "vitest";
import { parseClaudeSession } from "../src/adapters/claude-code.js";
import { session } from "./helpers.js";

describe("parseClaudeSession", () => {
  it("normalizes calls, events, turns and cost", () => {
    const b = session()
      .prompt("add rate limiting")
      .call(50_000)
      .tool("Read", { file_path: "/work/app/src/a.ts" }, { text: "x".repeat(400) })
      .call(60_000)
      .tool("Edit", { file_path: "/work/app/src/a.ts" })
      .call(61_000)
      .bash("npm test", { exit: 1 })
      .call(62_000, { text: "Done, all tests pass." })
      .cost(1.5);
    const s = parseClaudeSession(b.lines)!;
    expect(s.cwd).toBe("/work/app");
    expect(s.branch).toBe("feat/x");
    expect(s.costUSD).toBe(1.5);
    expect(s.calls.map((c) => c.context)).toEqual([50_000, 60_000, 61_000, 62_000]);
    expect(s.events.map((e) => e.kind)).toEqual(["read", "edit", "command"]);
    expect(s.events[0]).toMatchObject({ kind: "read", outputTokens: 100 });
    expect(s.events[2]).toMatchObject({ kind: "command", exit: 1 });
    expect(s.turns).toHaveLength(1);
    expect(s.turns[0]?.finalText).toBe("Done, all tests pass.");
  });

  it("counts each API message once even when streamed over several lines", () => {
    const usage = { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 999, output_tokens: 5 };
    const line = (content: unknown[]) =>
      JSON.stringify({ type: "assistant", message: { id: "msg_same", usage, content } });
    const s = parseClaudeSession([
      JSON.stringify({ type: "user", message: { content: "hi" } }),
      line([{ type: "thinking", thinking: "" }]),
      line([{ type: "text", text: "hello" }]),
    ])!;
    expect(s.calls).toHaveLength(1);
    expect(s.turns[0]?.finalText).toBe("hello");
  });

  it("infers exit codes; interrupted commands are unknown", () => {
    const s = parseClaudeSession(
      session().prompt("x").call(1000).bash("npm test").bash("npm test", { exit: 2 }).bash("npm test", { interrupted: true }).lines,
    )!;
    expect(s.events.map((e) => (e.kind === "command" ? e.exit : "-"))).toEqual([0, 2, null]);
  });

  it("records shell writes as edits, ordered around checks", () => {
    const s = parseClaudeSession(
      session().prompt("x").call(1000).bash("sed -i 's/a/b/' src/a.ts && npm test").bash("npm test && echo x > out.txt").lines,
    )!;
    expect(s.events.map((e) => e.kind)).toEqual(["edit", "command", "command", "edit"]);
    expect(s.events[0]).toMatchObject({ via: "shell" });
  });

  it("ignores failed edits, sidechains and non-prompt user lines", () => {
    const b = session()
      .prompt("<command-name>/clear</command-name>")
      .prompt("real prompt")
      .call(1000)
      .tool("Edit", { file_path: "a.ts" }, { error: true });
    b.lines.push(JSON.stringify({ type: "assistant", isSidechain: true, message: { id: "side", usage: { input_tokens: 9 } } }));
    const s = parseClaudeSession(b.lines)!;
    expect(s.turns.map((t) => t.prompt)).toEqual(["real prompt"]);
    expect(s.events).toHaveLength(0);
    expect(s.calls).toHaveLength(1);
  });

  it("returns null for empty or garbage input", () => {
    expect(parseClaudeSession(["", "not json"])).toBeNull();
  });
});
