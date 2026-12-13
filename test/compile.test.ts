import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyCandidates, compileContext, contextLines, declaredDeps, stem, taskText, terms, words } from "../src/memory/compile.js";
import { newCapsule, replaceSection, sectionLines } from "../src/memory/capsuleFile.js";
import { loadCapsule } from "../src/memory/load.js";

function repo(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "shippanda-ctx-")));
  execFileSync("git", ["init", "-q"], { cwd: root });
  mkdirSync(join(root, "src/mw"), { recursive: true });
  mkdirSync(join(root, "test"));
  writeFileSync(
    join(root, "src/mw/throttle.ts"),
    [
      "export function slidingWindow(key: string, limit: number) {",
      "  // counts requests per key in a Redis sorted set",
      "  return { allowed: true, retryAfter: 0 };",
      "}",
      "",
      "export function rateLimitMiddleware(limit: number) {",
      "  return (req: unknown) => slidingWindow(String(req), limit);",
      "}",
    ].join("\n"),
  );
  writeFileSync(join(root, "src/date.ts"), "export function toDisplayDate(d: Date) {\n  return d.toISOString();\n}\n");
  writeFileSync(join(root, "test/throttle.test.ts"), 'it("rate limit works", () => {});\n');
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ dependencies: { "rate-limiter-flexible": "^5.0.0", ioredis: "^5.4.0" }, devDependencies: { vitest: "^3.0.0" } }),
  );
  writeFileSync(join(root, "requirements.txt"), "requests==2.32.0\n# comment\nflask-limiter>=3.5\n");
  return root;
}

describe("context compiler", () => {
  it("splits and stems words consistently", () => {
    expect(words("rateLimitMiddleware send_email-now")).toEqual(["rate", "limit", "middleware", "send", "email", "now"]);
    expect(["duplicate", "duplicates", "created", "creating", "limiting"].map(stem)).toEqual(["duplicat", "duplicat", "creat", "creat", "limit"]);
    expect([...terms("Add rate limiting to the login, with tests").values()]).toEqual(["rate", "limiting", "login"]);
  });

  it("finds existing functions and installed libraries for the task, skipping tests", () => {
    const root = repo();
    const c = compileContext(root, "Rate-limit failed logins with a sliding window");
    expect(c.symbols.map((s) => s.symbol).sort()).toEqual(["rateLimitMiddleware", "slidingWindow"]);
    expect(c.symbols.find((s) => s.symbol === "slidingWindow")).toMatchObject({ path: "src/mw/throttle.ts", kind: "function", line: 1, end: 5 });
    expect(c.deps.map((d) => d.name)).toEqual(["rate-limiter-flexible", "flask-limiter"]);
    const lines = contextLines(c);
    expect(lines.find((l) => l.includes("#slidingWindow@"))).toMatch(
      /^- ref src\/mw\/throttle\.ts#slidingWindow@[0-9a-f]{8} — function, L1-L5; candidate for reuse, matches "sliding", "window"/,
    );
    expect(lines).toContain('- dep rate-limiter-flexible@^5.0.0 — installed; candidate for reuse, matches "rate", "limit"');
  });

  it("finds nothing for unrelated tasks, and nothing to search in an empty task", () => {
    const root = repo();
    expect(compileContext(root, "Translate the checkout page to German").symbols).toEqual([]);
    expect(compileContext(root, "Add it to the code").terms).toEqual([]);
  });

  it("reads declared dependencies from several ecosystems", () => {
    const root = repo();
    writeFileSync(join(root, "go.mod"), "module x\n\nrequire (\n\tgithub.com/redis/go-redis/v9 v9.5.1\n)\n");
    const deps = declaredDeps(root);
    expect(deps.get("ioredis")).toBe("^5.4.0");
    expect(deps.get("flask-limiter")).toBe(">=3.5");
    expect(deps.get("github.com/redis/go-redis/v9")).toBe("v9.5.1");
  });

  it("writes candidates into the capsule, replaces them on recompile, and a new session loads them", () => {
    const root = repo();
    let text = newCapsule({ id: "t", task: "Rate-limit logins", branch: "b", base: null });
    text = replaceSection(text, "Intent", ["Goal: limit failed logins with a sliding window.", "- [AC1] (a testable acceptance criterion)"]);
    expect(taskText(text)).toBe("Rate-limit logins\nGoal: limit failed logins with a sliding window.");
    text = replaceSection(text, "Context", ["- cmd test: npm test"]);
    text = applyCandidates(text, contextLines(compileContext(root, taskText(text))));
    text = applyCandidates(text, contextLines(compileContext(root, taskText(text))));
    const ctx = sectionLines(text, "Context");
    expect(ctx[0]).toBe("- cmd test: npm test");
    expect(ctx.filter((l) => l.includes("slidingWindow"))).toHaveLength(1);
    mkdirSync(join(root, ".capsule"));
    writeFileSync(join(root, ".capsule/t.capsule.md"), text);
    const loaded = loadCapsule(root, ".capsule/t.capsule.md")!;
    expect(loaded.text).toContain("slidingWindow");
    expect(loaded.text).toContain("rate-limiter-flexible");
    expect(loaded.changed).toBe(0);
  });
});
