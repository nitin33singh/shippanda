import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { parseUnifiedZero } from "../src/gate/changes.js";
import { enclosingSymbol, findDuplicates } from "../src/gate/duplicates.js";
import { runGate } from "../src/gate/gate.js";
import { isIndexable, updateIndex } from "../src/gate/repoIndex.js";
import { findSecrets } from "../src/gate/secrets.js";
import { stripComments, tokenize } from "../src/gate/tokens.js";
import { parseEslint, parseGitleaks, parsePhpLint, parseRuff, parseSemgrep, parseShellcheck } from "../src/gate/tools.js";
import { runPostEditHook } from "../src/hooks/postEdit.js";
import { parseConfig } from "../src/project/config.js";

beforeAll(() => {
  process.env.SHIPPANDA_CACHE_DIR = mkdtempSync(join(tmpdir(), "shippanda-cache-"));
});

// Fake secrets are assembled at runtime, so this file contains nothing that looks like a real key.
const AWS = ["AKIA", "IOSFODNN7", "EXAMPLQ"].join("");
const AWS2 = ["AKIA", "IOSFODNN7", "EXAMPLZ"].join("");
const GH = ["ghp", "_", "a".repeat(36)].join("");
const DB_URL = ["postgres://app", ":", "S3cr3tPw", "@db:5432/x"].join("");
const PEM = ["-----BEGIN RSA ", "PRIVATE KEY-----"].join("");
const PW = ["password = ", '"Xk9#mQ2vLp8w"'].join("");

const DATE_FN = `export function toDisplayDate(date: Date, locale = "en-US"): string {
  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const year = date.getFullYear();
  if (locale === "en-US") {
    return month + "/" + day + "/" + year;
  }
  return day + "." + month + "." + year;
}
`;

const RENAMED = `export function formatInvoiceDate(d: Date, lang = "de-DE"): string {
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  if (lang === "en-US") {
    return mm + "/" + dd + "/" + yyyy;
  }
  return dd + "." + mm + "." + yyyy;
}
`;

const UNRELATED = `export async function loadInvoice(id: string, db: Db) {
  const row = await db.invoices.find(id);
  if (!row) throw new NotFound("invoice " + id);
  return { ...row, total: row.lines.reduce((s, l) => s + l.amount, 0) };
}
`;

function repo(files: Record<string, string>, commit = true): string {
  const root = mkdtempSync(join(tmpdir(), "shippanda-gate-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: root });
  execFileSync("git", ["config", "user.name", "t"], { cwd: root });
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(join(root, p, ".."), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  if (commit) {
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "init", "--allow-empty"], { cwd: root });
  }
  return root;
}

const write = (root: string, p: string, text: string) => {
  mkdirSync(join(root, p, ".."), { recursive: true });
  writeFileSync(join(root, p), text);
};

describe("tokens", () => {
  it("drops comments but keeps line numbers", () => {
    const t = tokenize("a = 1 // note\n/* x\ny */ b = 2\n", "x.ts");
    expect(t.map((x) => x.raw)).toEqual(["a", "=", "1", "b", "=", "2"]);
    expect(t.find((x) => x.raw === "b")!.line).toBe(3);
  });
  it("keeps // inside strings and handles # comments in Python", () => {
    expect(stripComments('u = "http://x" # c\n', "a.py")).toBe('u = "http://x"    \n');
    expect(tokenize('url = "https://a.b"', "a.ts").map((x) => x.norm)).toEqual(["I", "=", "S"]);
  });
  it("normalizes names but keeps keywords", () => {
    expect(tokenize("if (count > 3) return total;", "a.ts").map((x) => x.norm)).toEqual(["if", "(", "I", ">", "N", ")", "return", "I", ";"]);
  });
});

describe("duplicate detection", () => {
  it("finds a copy with renamed names and points to the original", () => {
    const root = repo({ "src/date.ts": DATE_FN });
    write(root, "src/invoice.ts", `import x from "y";\n\n${RENAMED}\n${UNRELATED}`);
    const idx = updateIndex(root);
    const d = findDuplicates(root, "src/invoice.ts", [[1, 20]], idx);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ symbol: "formatInvoiceDate", other: "src/date.ts", otherSymbol: "toDisplayDate", otherStart: 1, identical: false });
    expect(d[0]!.startLine).toBe(3);
  });

  it("marks identical copies", () => {
    const root = repo({ "src/a.ts": DATE_FN });
    write(root, "src/b.ts", DATE_FN.replace("toDisplayDate", "toDisplayDate2"));
    const d = findDuplicates(root, "src/b.ts", [[1, 9]], updateIndex(root));
    expect(d[0]?.identical).toBe(false);
    write(root, "src/c.ts", `\n${DATE_FN}`);
    const c = findDuplicates(root, "src/c.ts", [[1, 10]], updateIndex(root));
    expect(c.some((x) => x.identical)).toBe(true);
  });

  it("only reports duplicates that touch changed lines", () => {
    const root = repo({ "src/date.ts": DATE_FN });
    write(root, "src/invoice.ts", `${RENAMED}\n${UNRELATED}`);
    const idx = updateIndex(root);
    expect(findDuplicates(root, "src/invoice.ts", [[11, 15]], idx)).toEqual([]);
  });

  it("ignores unrelated code and short snippets", () => {
    const root = repo({ "src/date.ts": DATE_FN });
    write(root, "src/invoice.ts", UNRELATED);
    write(root, "src/small.ts", `const day = String(date.getDate()).padStart(2, "0");\n`);
    const idx = updateIndex(root);
    expect(findDuplicates(root, "src/invoice.ts", [[1, 5]], idx)).toEqual([]);
    expect(findDuplicates(root, "src/small.ts", [[1, 1]], idx)).toEqual([]);
  });

  it("finds repeated code inside the same file", () => {
    const root = repo({});
    write(root, "src/two.ts", `${DATE_FN}\n${RENAMED}`);
    const d = findDuplicates(root, "src/two.ts", [[11, 19]], updateIndex(root));
    expect(d[0]).toMatchObject({ other: "src/two.ts", otherSymbol: "toDisplayDate" });
  });

  it("skips vendored, generated and non-code files", () => {
    expect(isIndexable("src/a.ts")).toBe(true);
    expect(isIndexable("node_modules/x/a.js")).toBe(false);
    expect(isIndexable("vendor/lib/a.php")).toBe(false);
    expect(isIndexable("web/app.min.js")).toBe(false);
    expect(isIndexable("README.md")).toBe(false);
  });

  it("finds function names in many languages", () => {
    expect(enclosingSymbol(["def total(items):", "  return 1"], 2)).toBe("total");
    expect(enclosingSymbol(["func (s *Svc) Load(id string) error {", "x"], 2)).toBe("Load");
    expect(enclosingSymbol(["    public function handle(Request $r)", "    {", "x"], 3)).toBe("handle");
    expect(enclosingSymbol(["pub fn parse(s: &str) -> u32 {", "x"], 2)).toBe("parse");
    expect(enclosingSymbol(["const sum = (a, b) => {", "x"], 2)).toBe("sum");
    expect(enclosingSymbol(["  public static int count(List<String> xs) {", "x"], 2)).toBe("count");
  });
});

describe("secrets", () => {
  it("fails on known key formats and hides the value", () => {
    const text = `const k = "${AWS}";\nconst t = "${GH}";\n`;
    const s = findSecrets(text, [1, 2]);
    expect(s.map((x) => x.rule)).toEqual(["aws-access-key", "github-token"]);
    expect(s.every((x) => x.certain)).toBe(true);
    expect(JSON.stringify(s)).not.toContain("IOSFODNN7");
  });
  it("warns on hard-coded passwords, but not placeholders or env lookups", () => {
    expect(findSecrets(PW, [1])[0]).toMatchObject({ rule: "hardcoded-secret", certain: false });
    expect(findSecrets(`password = "changeme123"`, [1])).toEqual([]);
    expect(findSecrets(`api_key = process.env.API_KEY`, [1])).toEqual([]);
    expect(findSecrets(`password: "\${DB_PASSWORD}"`, [1])).toEqual([]);
  });
  it("finds passwords in URLs and private keys", () => {
    expect(findSecrets(`DB=${DB_URL}`, [1])[0]?.rule).toBe("url-credentials");
    expect(findSecrets(PEM, [1])[0]?.rule).toBe("private-key");
  });
  it("only looks at the given lines", () => {
    expect(findSecrets(`x\nconst k = "${AWS}";`, [1])).toEqual([]);
  });
});

describe("changed lines", () => {
  it("parses unified=0 diffs into new-side ranges", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -3,0 +4,2 @@",
      "+x",
      "+y",
      "@@ -10 +12 @@",
      "-a",
      "+b",
      "@@ -20,3 +21,0 @@",
      "diff --git a/old.ts b/old.ts",
      "--- a/old.ts",
      "+++ /dev/null",
    ].join("\n");
    expect(parseUnifiedZero(diff).get("src/a.ts")).toEqual([
      [4, 5],
      [12, 12],
    ]);
  });
});

describe("tool output parsers", () => {
  const root = "/repo";
  it("eslint: errors fail, warnings warn", () => {
    const out = JSON.stringify([
      {
        filePath: "/repo/src/a.ts",
        messages: [
          { severity: 2, line: 3, ruleId: "no-undef", message: "x is not defined" },
          { severity: 1, line: 4, ruleId: "no-console", message: "Unexpected console" },
        ],
      },
    ]);
    expect(parseEslint(out, root)).toEqual([
      { tool: "eslint", kind: "lint", level: "fail", file: "src/a.ts", line: 3, rule: "no-undef", message: "x is not defined" },
      { tool: "eslint", kind: "lint", level: "warn", file: "src/a.ts", line: 4, rule: "no-console", message: "Unexpected console" },
    ]);
    expect(parseEslint("not json", root)).toEqual([]);
  });
  it("ruff, shellcheck, php -l, gitleaks, semgrep", () => {
    expect(parseRuff(JSON.stringify([{ filename: "/repo/a.py", location: { row: 2 }, code: "F401", message: "unused import" }]), root)[0]).toMatchObject({
      file: "a.py",
      line: 2,
      rule: "F401",
      level: "fail",
    });
    expect(parseShellcheck(JSON.stringify([{ file: "s.sh", line: 5, level: "warning", code: 2086, message: "Quote this" }]), root)[0]).toMatchObject({
      rule: "SC2086",
      level: "warn",
    });
    expect(parsePhpLint('PHP Parse error:  syntax error, unexpected "}" in a.php on line 7', "a.php")[0]).toMatchObject({ line: 7, level: "fail" });
    expect(
      parseGitleaks(JSON.stringify([{ File: "/repo/c.env", StartLine: 1, RuleID: "generic-api-key", Description: "Generic API Key", Secret: "abc" }]), root)[0],
    ).toMatchObject({ kind: "secret", file: "c.env" });
    expect(JSON.stringify(parseGitleaks(JSON.stringify([{ File: "c", StartLine: 1, Secret: "TOPSECRET" }]), root))).not.toContain("TOPSECRET");
    const sg = {
      results: [
        { path: "a.py", start: { line: 9 }, check_id: "sqli", extra: { severity: "ERROR", message: "SQL injection" } },
        { path: "a.py", start: { line: 1 }, check_id: "info", extra: { severity: "INFO", message: "x" } },
      ],
    };
    expect(parseSemgrep(JSON.stringify(sg), root)).toEqual([
      { tool: "semgrep", kind: "security", level: "fail", file: "a.py", line: 9, rule: "sqli", message: "SQL injection" },
    ]);
  });
});

describe("gate config", () => {
  it("parses gate settings and requires a reason for every ignore", () => {
    const { config, errors } = parseConfig(
      JSON.stringify({
        gate: {
          warnOnly: true,
          duplicates: "fail",
          minDuplicateLines: 8,
          disable: ["semgrep", "nope"],
          ignore: [{ path: "test/fixtures/", check: "secret", reason: "fake keys used by tests" }, { path: "src/x.ts" }],
        },
      }),
    );
    expect(config.gate).toEqual({
      warnOnly: true,
      duplicates: "fail",
      minDuplicateLines: 8,
      disable: ["semgrep"],
      ignore: [{ path: "test/fixtures/", check: "secret", reason: "fake keys used by tests" }],
    });
    expect(errors.some((e) => e.includes('"nope"'))).toBe(true);
    expect(errors.some((e) => e.includes('needs a "reason"'))).toBe(true);
  });
});

describe("runGate", () => {
  it("checks only changed lines and sorts must-fix first", async () => {
    const root = repo({ "src/date.ts": DATE_FN, "src/old.ts": `const legacy = "${AWS}";\n` });
    write(root, "src/old.ts", `const legacy = "${AWS}";\nexport const ok = 1;\n`);
    write(root, "src/invoice.ts", `${RENAMED}const k = "${AWS2}";\n`);
    const r = await runGate({ root, files: ["src/old.ts", "src/invoice.ts"], noTools: true });
    expect(r.findings.map((f) => [f.check, f.level, f.file])).toEqual([
      ["secret", "fail", "src/invoice.ts"],
      ["duplicate", "warn", "src/invoice.ts"],
    ]);
  });

  it("applies ignores, warn-only and disable", async () => {
    const root = repo({ "src/date.ts": DATE_FN });
    write(root, "test/fixtures/keys.ts", `export const k = "${AWS}";\n`);
    write(root, "src/invoice.ts", RENAMED);
    const files = ["test/fixtures/keys.ts", "src/invoice.ts"];
    const ignored = await runGate({ root, files, noTools: true, config: { ignore: [{ path: "test/fixtures/", check: "secret", reason: "test data" }] } });
    expect(ignored.findings.map((f) => f.check)).toEqual(["duplicate"]);
    const warn = await runGate({ root, files, noTools: true, config: { warnOnly: true } });
    expect(warn.findings.every((f) => f.level === "warn")).toBe(true);
    const off = await runGate({ root, files, noTools: true, config: { disable: ["duplicates", "secrets"] } });
    expect(off.findings).toEqual([]);
  });

  it("treats untracked files as entirely new", async () => {
    const root = repo({ "src/date.ts": DATE_FN });
    write(root, "src/new.ts", RENAMED);
    const r = await runGate({ root, files: ["src/new.ts"], noTools: true });
    expect(r.findings.map((f) => f.rule)).toEqual(["renamed-copy"]);
  });
});

describe("post-edit hook", () => {
  it("blocks on must-fix findings and ignores other tools", async () => {
    const root = repo({ "src/date.ts": DATE_FN });
    write(root, "src/k.ts", `export const k = "${AWS}";\n`);
    const out = await runPostEditHook({ session_id: "a", cwd: root, tool_name: "Write", tool_input: { file_path: join(root, "src/k.ts") } });
    expect(out).toMatchObject({ decision: "block" });
    expect((out as { reason: string }).reason).toContain("AWS access key");
    expect(await runPostEditHook({ cwd: root, tool_name: "Read", tool_input: { file_path: join(root, "src/k.ts") } })).toBeNull();
    expect(await runPostEditHook({ cwd: root, tool_name: "Write", tool_input: { file_path: "/elsewhere/x.ts" } })).toBeNull();
  });

  it("shows a warning once per session as context, without blocking", async () => {
    const root = repo({ "src/date.ts": DATE_FN });
    write(root, "src/invoice.ts", RENAMED);
    const input = { session_id: "warn-once", cwd: root, tool_name: "Edit", tool_input: { file_path: join(root, "src/invoice.ts") } };
    const first = await runPostEditHook(input);
    expect(first).toMatchObject({ hookSpecificOutput: { hookEventName: "PostToolUse" } });
    expect(JSON.stringify(first)).toContain("reuse toDisplayDate()");
    expect(await runPostEditHook(input)).toBeNull();
  });

  it("stays quiet on clean edits", async () => {
    const root = repo({ "src/date.ts": DATE_FN });
    write(root, "src/invoice.ts", UNRELATED);
    expect(await runPostEditHook({ cwd: root, tool_name: "Write", tool_input: { file_path: join(root, "src/invoice.ts") } })).toBeNull();
  });
});
