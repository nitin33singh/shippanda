import { describe, expect, it } from "vitest";
import { parseClippy, parseGolangci, parseMypy, parsePhpstan, parsePrettier, parseTsc } from "../src/gate/tools.js";

const root = "/w";

describe("typecheck and format parsers", () => {
  it("tsc", () => {
    expect(parseTsc("src/a.ts(2,14): error TS2322: Type 'string' is not assignable to type 'number'.\nFound 1 error.", root)).toEqual([
      {
        tool: "tsc",
        kind: "typecheck",
        level: "fail",
        file: "src/a.ts",
        line: 2,
        rule: "TS2322",
        message: "Type 'string' is not assignable to type 'number'.",
      },
    ]);
  });

  it("mypy, ignoring notes", () => {
    const out = 'app/a.py:12:5: error: Incompatible return value type (got "str", expected "int")  [return-value]\napp/a.py:12:5: note: see here';
    expect(parseMypy(out, root)).toMatchObject([
      { tool: "mypy", file: "app/a.py", line: 12, rule: "return-value", message: 'Incompatible return value type (got "str", expected "int")' },
    ]);
  });

  it("phpstan, with absolute paths", () => {
    const out = JSON.stringify({
      totals: {},
      files: { "/w/src/A.php": { errors: 1, messages: [{ message: "Undefined variable: $x", line: 7, identifier: "variable.undefined" }] } },
    });
    expect(parsePhpstan(out, root)).toMatchObject([{ tool: "phpstan", file: "src/A.php", line: 7, rule: "variable.undefined" }]);
  });

  it("prettier lists unformatted files as warnings", () => {
    expect(parsePrettier("src/a.ts\n[warn] Code style issues found\n", root)).toMatchObject([
      { tool: "prettier", kind: "format", level: "warn", file: "src/a.ts", line: 1 },
    ]);
  });

  it("golangci-lint, with typecheck errors as type problems", () => {
    const out = JSON.stringify({
      Issues: [
        { FromLinter: "typecheck", Text: "undefined: x", Pos: { Filename: "pkg/a.go", Line: 3 } },
        { FromLinter: "errcheck", Text: "unchecked", Severity: "warning", Pos: { Filename: "pkg/a.go", Line: 9 } },
      ],
    });
    expect(parseGolangci(out, root)).toMatchObject([
      { kind: "typecheck", level: "fail", line: 3, rule: "typecheck" },
      { kind: "lint", level: "warn", line: 9, rule: "errcheck" },
    ]);
  });

  it("clippy, one JSON message per line", () => {
    const msg = (level: string) =>
      JSON.stringify({
        reason: "compiler-message",
        message: { level, message: `${level} here`, code: { code: "E0308" }, spans: [{ is_primary: true, file_name: "src/main.rs", line_start: 4 }] },
      });
    const out = [msg("error"), msg("warning"), msg("note"), JSON.stringify({ reason: "build-finished" })].join("\n");
    expect(parseClippy(out, root)).toMatchObject([
      { kind: "typecheck", level: "fail", file: "src/main.rs", line: 4, rule: "E0308" },
      { kind: "lint", level: "warn" },
    ]);
  });
});

import type { GateResult } from "../src/gate/gate.js";
import { gateEvidence } from "../src/gate/render.js";

describe("gate evidence for the capsule", () => {
  const base: GateResult = { files: ["src/a.ts"], findings: [], toolsRun: [], indexIncomplete: false };

  it("✅ only for checks that ran; no linter is ⚠️", () => {
    expect(gateEvidence(base)).toEqual([
      "- security ✅ no secrets in the changed lines",
      "- quality ⚠️ no linter or typechecker is set up for the changed files",
      "- reuse ✅ no copied code in the changed lines",
    ]);
    expect(gateEvidence({ ...base, toolsRun: ["eslint", "tsc", "gitleaks"] })[1]).toBe("- quality ✅ no lint, type or format problems (eslint, tsc)");
    expect(gateEvidence({ ...base, files: [] })).toEqual([]);
  });

  it("lists findings by area, capped", () => {
    const f = (check: "secret" | "typecheck" | "duplicate", level: "fail" | "warn", line: number) =>
      ({ check, level, tool: "x", file: "src/a.ts", line, rule: null, message: `${check} problem`, hint: null }) as const;
    const ev = gateEvidence({
      ...base,
      toolsRun: ["tsc"],
      findings: [f("secret", "fail", 1), ...[2, 3, 4, 5].map((n) => f("typecheck", "fail", n)), f("duplicate", "warn", 9)],
    });
    expect(ev).toEqual([
      "- security ❌ secret src/a.ts:1 secret problem",
      "- quality ❌ type src/a.ts:2 typecheck problem",
      "- quality ❌ type src/a.ts:3 typecheck problem",
      "- quality ❌ type src/a.ts:4 typecheck problem",
      "- quality ❌ +1 more (run shippanda check)",
      "- reuse ⚠️ duplicate src/a.ts:9 duplicate problem",
    ]);
  });
});

import { auditFindings, parseComposerAudit, parseNpmAudit, parseOsv, parsePipAudit } from "../src/gate/audit.js";

describe("dependency audit parsers", () => {
  it("npm audit: reports packages with their own advisory, not ones affected through another", () => {
    const out = JSON.stringify({
      vulnerabilities: {
        lodash: {
          severity: "high",
          range: "<4.17.21",
          fixAvailable: true,
          via: [{ title: "Prototype Pollution", url: "https://github.com/advisories/GHSA-p6mc-m468-83gw" }],
        },
        "some-wrapper": { severity: "high", fixAvailable: false, via: ["lodash"] },
      },
    });
    const a = parseNpmAudit(out);
    expect(a).toEqual([
      {
        tool: "npm audit",
        manifest: "package-lock.json",
        pkg: "lodash",
        version: "<4.17.21",
        id: "GHSA-p6mc-m468-83gw",
        title: "Prototype Pollution",
        severity: "high",
        fix: true,
      },
    ]);
    expect(auditFindings(a)[0]).toMatchObject({ check: "dependency", level: "fail", message: "lodash <4.17.21: Prototype Pollution (high, fix available)" });
  });

  it("pip-audit, composer audit and osv-scanner", () => {
    expect(
      parsePipAudit(
        JSON.stringify({
          dependencies: [{ name: "flask", version: "2.0.0", vulns: [{ id: "PYSEC-1", fix_versions: ["2.2.5"], description: "Cookie leak" }] }],
        }),
        "requirements.txt",
      ),
    ).toMatchObject([{ pkg: "flask", id: "PYSEC-1", severity: "unknown", fix: true }]);
    expect(
      parseComposerAudit(JSON.stringify({ advisories: { "guzzlehttp/guzzle": [{ cve: "CVE-2022-1", title: "Header leak", severity: "medium" }] } })),
    ).toMatchObject([{ pkg: "guzzlehttp/guzzle", id: "CVE-2022-1", severity: "moderate" }]);
    expect(parseComposerAudit(JSON.stringify({ advisories: [] }))).toEqual([]);
    const osv = {
      results: [
        {
          source: { path: "/w/go.sum" },
          packages: [
            {
              package: { name: "x/net", version: "0.1" },
              groups: [{ ids: ["GO-1"], max_severity: "9.8" }],
              vulnerabilities: [{ id: "GO-1", summary: "HTTP/2 reset", affected: [{ ranges: [{ events: [{ fixed: "0.17" }] }] }] }],
            },
          ],
        },
      ],
    };
    expect(parseOsv(JSON.stringify(osv))).toMatchObject([{ manifest: "go.sum", pkg: "x/net", severity: "critical", fix: true }]);
  });

  it("warns, rather than fails, without a fix or below high", () => {
    const base = { tool: "t", manifest: "m", pkg: "p", version: null, id: "i", title: "t" };
    expect(
      auditFindings([
        { ...base, severity: "critical", fix: false },
        { ...base, severity: "moderate", fix: true },
      ]).map((f) => f.level),
    ).toEqual(["warn", "warn"]);
  });
});
