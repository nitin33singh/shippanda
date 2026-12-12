import { describe, expect, it } from "vitest";
import { analyzeCommand, classifyCommand, isPartialTestRun, writeTargets } from "../src/verify/commands.js";

describe("classifyCommand", () => {
  it.each([
    ["npm test", "test"],
    ["cd app && yarn test 2>&1 | tail -20", "test"],
    ["npx vitest run", "test"],
    ["vendor/bin/phpunit", "test"],
    ["docker compose exec app php artisan test", "test"],
    ["python -m pytest -q", "test"],
    ["go test ./...", "test"],
    ["npx tsc --noEmit", "typecheck"],
    ["yarn lint:tsc", "typecheck"],
    ["yarn lint", "lint"],
    ["ruff check .", "lint"],
    ["npm run build", "build"],
    ["sed -i '' 's/a/b/' src/x.ts", "write"],
    ["yarn prettier --write src/a.ts", "write"],
    ["echo hi > src/a.ts", "write"],
    ["cat src/a.ts", "read"],
    ["grep -rn vitest src", "read"],
    ["curl -s https://example.com", "other"],
  ])("%s → %s", (cmd, cls) => {
    expect(classifyCommand(cmd)).toBe(cls);
  });

  it("ignores tool names inside heredoc bodies", () => {
    const cmd = "python3 - <<'EOF'\nprint('run vitest and jest later')\nEOF";
    expect(classifyCommand(cmd)).toBe("other");
  });

  it("detects heredoc scripts that write files", () => {
    const cmd = "python3 - <<'EOF'\np='src/a.test.ts'\ns=open(p).read()\nopen(p,'w').write(s.replace('a','b'))\nEOF";
    expect(classifyCommand(cmd)).toBe("write");
  });

  it("ignores tool names inside quoted strings", () => {
    expect(classifyCommand('grep "npm test" README.md')).toBe("read");
  });

  it("does not treat stderr/null redirects as writes", () => {
    expect(classifyCommand("ls src 2>/dev/null")).toBe("read");
    expect(classifyCommand("npm test 2>&1")).toBe("test");
  });

  it("returns segment classes in order", () => {
    expect(analyzeCommand("sed -i 's/a/b/' x.ts && npm test")).toEqual(["write", "test"]);
  });
});

describe("isPartialTestRun", () => {
  it.each([
    ["npx vitest run src/a.test.ts", true],
    ["pytest -k login", true],
    ["vendor/bin/phpunit tests/Api/LoginTest.php", true],
    ["go test -run TestLogin ./...", true],
    ["npm test", false],
    ["pytest tests/", false],
    ["yarn test 2>&1 | tail -5", false],
  ])("%s → %s", (cmd, partial) => {
    expect(isPartialTestRun(cmd)).toBe(partial);
  });
});

describe("temp-file writes", () => {
  it.each([
    ["curl -s https://x > /tmp/out.json", "other"],
    ["echo hi > $TMPDIR/a.txt", "other"],
    ["rm -rf /tmp/build-cache", "other"],
    ["cp src/a.ts /tmp/a.ts", "write"],
    ["rm src/old.ts", "write"],
  ])("%s → %s", (cmd, cls) => {
    expect(classifyCommand(cmd)).toBe(cls);
  });
});

describe("writeTargets", () => {
  it.each([
    ["echo x >> ~/.claude/memory/MEMORY.md", ["~/.claude/memory/MEMORY.md"]],
    ["sed -i '' 's/a/b/' src/a.ts src/b.ts", ["src/a.ts", "src/b.ts"]],
    ["cp a.ts src/b.ts", ["src/b.ts"]],
    ["python3 - <<'EOF'\np='src/a.test.ts'\nopen(p,'w').write('x')\nEOF", ["src/a.test.ts"]],
    ["npm test", []],
    ["git apply fix.patch", null],
  ])("%s", (cmd, targets) => {
    expect(writeTargets(cmd)).toEqual(targets);
  });

  it("treats git stash + pop in one command as no edit", () => {
    expect(writeTargets("git stash -q && npx eslint src; git stash pop -q")).toEqual([]);
  });
});
