/**
 * Adapters for the project's own linters and scanners. Each runs only when the
 * tool is installed and (where it needs one) configured in the repo, on the
 * changed files only. ShipPanda never brings its own lint rules, and never runs
 * anything that needs the network (Semgrep only with local rule files).
 */
import { type ChildProcessByStdio, spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, extname, isAbsolute, join, relative } from "node:path";

export type Level = "fail" | "warn";
export type CheckKind = "lint" | "security" | "secret" | "typecheck" | "format";

export interface ToolFinding {
  tool: string;
  kind: CheckKind;
  level: Level;
  file: string;
  line: number;
  rule: string | null;
  message: string;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export function run(cmd: string, args: string[], cwd: string, timeoutMs: number): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" } });
    } catch {
      resolve({ code: null, stdout, stderr, timedOut });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (d) => (stdout += stdout.length < 8_000_000 ? d : ""));
    child.stderr.on("data", (d) => (stderr += stderr.length < 200_000 ? d : ""));
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

/** First executable named `name` on PATH, or null. */
export function onPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, name);
    if (existsSync(p)) return p;
  }
  return null;
}

const rel = (root: string, f: string) => (isAbsolute(f) ? relative(root, f) : f).replace(/^\.\//, "");
const exts = (list: string) => {
  const set = new Set(list.split(" "));
  return (f: string) => set.has(extname(f).toLowerCase());
};
const anyExists = (root: string, names: string[]) => names.find((n) => existsSync(join(root, n))) ?? null;
const json = (s: string): any => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

export interface Adapter {
  name: string;
  kind: CheckKind;
  /** Command to run, if the tool is available and set up for this repo. */
  detect(root: string): string | null;
  files(files: string[]): string[];
  exec(bin: string, root: string, files: string[], timeoutMs: number): Promise<ToolFinding[]>;
  /** Checks the whole project (typecheckers): skipped after each edit unless gate.typecheckOnEdit. */
  slow?: boolean;
  /** Its own time limit, for whole-project tools. */
  timeoutMs?: number;
}

// ---- parsers (exported for tests) -----------------------------------------

/** One finding from a tool's JSON entry; missing values get safe defaults. */
function finding(tool: string, kind: CheckKind, level: Level, root: string, f: { file: unknown; line: unknown; rule: unknown; message: unknown }): ToolFinding {
  return {
    tool,
    kind,
    level,
    file: rel(root, String(f.file ?? "")),
    line: Number(f.line) || 1,
    rule: f.rule == null ? null : String(f.rule),
    message: String(f.message ?? "")
      .replace(/\s+/g, " ")
      .trim(),
  };
}

const list = (out: string): any[] => {
  const data = json(out);
  return Array.isArray(data) ? data.filter((d) => d && typeof d === "object") : [];
};

export function parseEslint(out: string, root: string): ToolFinding[] {
  return list(out).flatMap((f) =>
    (Array.isArray(f.messages) ? f.messages : [])
      .filter((m: any) => m?.severity >= 1)
      .map((m: any) =>
        finding("eslint", "lint", m.severity >= 2 ? "fail" : "warn", root, { file: f.filePath, line: m.line, rule: m.ruleId, message: m.message }),
      ),
  );
}

export function parseRuff(out: string, root: string): ToolFinding[] {
  return list(out).map((d) => finding("ruff", "lint", "fail", root, { file: d.filename, line: d.location?.row, rule: d.code, message: d.message }));
}

export function parseShellcheck(out: string, root: string): ToolFinding[] {
  return list(out)
    .filter((d) => d.level === "error" || d.level === "warning")
    .map((d) =>
      finding("shellcheck", "lint", d.level === "error" ? "fail" : "warn", root, {
        file: d.file,
        line: d.line,
        rule: d.code ? `SC${d.code}` : null,
        message: d.message,
      }),
    );
}

export function parsePhpLint(out: string, file: string): ToolFinding[] {
  const m = /(?:PHP )?(?:Parse|Fatal) error:\s*(.+?) in .+? on line (\d+)/.exec(out);
  if (!m) return [];
  return [{ tool: "php -l", kind: "lint", level: "fail", file, line: Number(m[2]), rule: "syntax", message: m[1]!.trim() }];
}

export function parseGitleaks(out: string, root: string): ToolFinding[] {
  // Never pass on the secret itself: only where it is and what kind it is.
  return list(out).map((d) =>
    finding("gitleaks", "secret", "fail", root, {
      file: d.File,
      line: d.StartLine,
      rule: d.RuleID,
      message: `${String(d.Description ?? "possible secret").trim()} (value hidden)`,
    }),
  );
}

/** `src/a.ts(12,5): error TS2322: Type 'x' is not assignable…` */
export function parseTsc(out: string, root: string): ToolFinding[] {
  const re = /^(.+?)\((\d+),\d+\): error (TS\d+): (.+)$/gm;
  return [...out.matchAll(re)].map((m) => finding("tsc", "typecheck", "fail", root, { file: m[1], line: m[2], rule: m[3], message: m[4] }));
}

/** `app/a.py:12:5: error: Incompatible types…  [assignment]` */
export function parseMypy(out: string, root: string): ToolFinding[] {
  const re = /^(.+?):(\d+)(?::\d+)?: error: (.+?)(?:\s+\[([\w-]+)\])?$/gm;
  return [...out.matchAll(re)].map((m) => finding("mypy", "typecheck", "fail", root, { file: m[1], line: m[2], rule: m[4], message: m[3] }));
}

export function parsePhpstan(out: string, root: string): ToolFinding[] {
  const files = json(out)?.files;
  if (!files || typeof files !== "object") return [];
  return Object.entries(files).flatMap(([file, v]: [string, any]) =>
    (Array.isArray(v?.messages) ? v.messages : []).map((m: any) =>
      finding("phpstan", "typecheck", "fail", root, { file, line: m.line, rule: m.identifier ?? null, message: m.message }),
    ),
  );
}

/** `prettier --list-different` prints one unformatted file per line. */
export function parsePrettier(out: string, root: string): ToolFinding[] {
  return out
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("["))
    .map((f) => ({
      ...finding("prettier", "format", "warn", root, {
        file: f,
        line: 1,
        rule: "format",
        message: "not formatted with the project's Prettier settings (run prettier --write)",
      }),
    }));
}

export function parseGolangci(out: string, root: string): ToolFinding[] {
  const issues = json(out)?.Issues;
  return (Array.isArray(issues) ? issues : []).map((i: any) =>
    finding("golangci-lint", i.FromLinter === "typecheck" ? "typecheck" : "lint", i.Severity === "warning" ? "warn" : "fail", root, {
      file: i.Pos?.Filename,
      line: i.Pos?.Line,
      rule: i.FromLinter,
      message: i.Text,
    }),
  );
}

/** `cargo clippy --message-format=json`: one JSON message per line. */
export function parseClippy(out: string, root: string): ToolFinding[] {
  const outFindings: ToolFinding[] = [];
  for (const line of out.split("\n")) {
    const d = json(line);
    const m = d?.reason === "compiler-message" ? d.message : null;
    if (!m || (m.level !== "error" && m.level !== "warning")) continue;
    const span = (Array.isArray(m.spans) ? m.spans : []).find((x: any) => x?.is_primary);
    if (!span) continue;
    outFindings.push(
      finding("clippy", m.level === "error" ? "typecheck" : "lint", m.level === "error" ? "fail" : "warn", root, {
        file: span.file_name,
        line: span.line_start,
        rule: m.code?.code ?? null,
        message: m.message,
      }),
    );
  }
  return outFindings;
}

export function parseSemgrep(out: string, root: string): ToolFinding[] {
  const results = json(out)?.results;
  return (Array.isArray(results) ? results : [])
    .filter((r: any) => r?.extra?.severity === "ERROR" || r?.extra?.severity === "WARNING")
    .map((r: any) =>
      finding("semgrep", "security", r.extra.severity === "ERROR" ? "fail" : "warn", root, {
        file: r.path,
        line: r.start?.line,
        rule: r.check_id,
        message: r.extra.message,
      }),
    );
}

// ---- adapters ---------------------------------------------------------------

const ESLINT_CONFIGS = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  "eslint.config.mts",
  "eslint.config.cts",
  ".eslintrc",
  ".eslintrc.js",
  ".eslintrc.cjs",
  ".eslintrc.json",
  ".eslintrc.yml",
  ".eslintrc.yaml",
];

function hasRuffConfig(root: string): boolean {
  if (anyExists(root, ["ruff.toml", ".ruff.toml"])) return true;
  try {
    return /^\[tool\.ruff/m.test(readFileSync(join(root, "pyproject.toml"), "utf8"));
  } catch {
    return false;
  }
}

const textOf = (root: string, f: string) => {
  try {
    return readFileSync(join(root, f), "utf8");
  } catch {
    return "";
  }
};
const localBin = (root: string, ...parts: string[]) => (existsSync(join(root, ...parts)) ? join(root, ...parts) : null);

function hasMypyConfig(root: string): boolean {
  if (anyExists(root, ["mypy.ini", ".mypy.ini"])) return true;
  return /^\[mypy\]/m.test(textOf(root, "setup.cfg")) || /^\[tool\.mypy\]/m.test(textOf(root, "pyproject.toml"));
}

const PRETTIER_CONFIGS = [
  ".prettierrc",
  ".prettierrc.json",
  ".prettierrc.yml",
  ".prettierrc.yaml",
  ".prettierrc.json5",
  ".prettierrc.js",
  ".prettierrc.cjs",
  ".prettierrc.mjs",
  ".prettierrc.toml",
  "prettier.config.js",
  "prettier.config.cjs",
  "prettier.config.mjs",
  "prettier.config.ts",
];
const hasPrettierConfig = (root: string) => !!anyExists(root, PRETTIER_CONFIGS) || json(textOf(root, "package.json"))?.prettier !== undefined;

/** Runs a whole-project tool and keeps findings in the files being checked. */
const wholeProject =
  (args: string[], parse: (out: string, root: string) => ToolFinding[]) =>
  async (bin: string, root: string, files: string[], t: number): Promise<ToolFinding[]> => {
    const want = new Set(files);
    return parse((await run(bin, args, root, t)).stdout, root).filter((x) => want.has(x.file));
  };

/** Runs a tool on the files being checked and parses its output. */
const onFiles =
  (args: string[], parse: (out: string, root: string) => ToolFinding[]) =>
  async (bin: string, root: string, files: string[], t: number): Promise<ToolFinding[]> =>
    parse((await run(bin, [...args, ...files], root, t)).stdout, root);

export const ADAPTERS: Adapter[] = [
  {
    name: "eslint",
    kind: "lint",
    detect: (root) => {
      const bin = join(root, "node_modules", ".bin", "eslint");
      return existsSync(bin) && anyExists(root, ESLINT_CONFIGS) ? bin : null;
    },
    files: (f) => f.filter(exts(".js .jsx .mjs .cjs .ts .tsx .mts .cts .vue .svelte")),
    exec: onFiles(["--format", "json", "--no-error-on-unmatched-pattern"], parseEslint),
  },
  {
    name: "ruff",
    kind: "lint",
    detect: (root) => {
      if (!hasRuffConfig(root)) return null;
      const venv = join(root, ".venv", "bin", "ruff");
      return existsSync(venv) ? venv : onPath("ruff");
    },
    files: (f) => f.filter(exts(".py .pyi")),
    exec: onFiles(["check", "--output-format", "json", "--quiet", "--no-fix"], parseRuff),
  },
  {
    name: "shellcheck",
    kind: "lint",
    detect: () => onPath("shellcheck"),
    files: (f) => f.filter(exts(".sh .bash")),
    exec: onFiles(["-f", "json"], parseShellcheck),
  },
  {
    name: "php -l",
    kind: "lint",
    detect: () => onPath("php"),
    files: (f) => f.filter(exts(".php")),
    exec: async (bin, root, files, t) => {
      const results = await Promise.all(files.map((f) => run(bin, ["-l", f], root, t)));
      return results.flatMap((r, i) => parsePhpLint(`${r.stdout}\n${r.stderr}`, files[i]!));
    },
  },
  {
    name: "gitleaks",
    kind: "secret",
    detect: () => onPath("gitleaks"),
    files: (f) => f,
    exec: async (bin, root, files, t) => {
      const dir = mkdtempSync(join(tmpdir(), "shippanda-gitleaks-"));
      try {
        const out: ToolFinding[] = [];
        for (const [i, f] of files.entries()) {
          const report = join(dir, `${i}.json`);
          await run(bin, ["detect", "--no-git", "--no-banner", "--source", f, "--report-format", "json", "--report-path", report, "--exit-code", "0"], root, t);
          let text = "";
          try {
            text = readFileSync(report, "utf8");
          } catch {
            /* no report */
          }
          // gitleaks reports the scanned path for single-file sources; map it back.
          out.push(...parseGitleaks(text, root).map((x) => ({ ...x, file: x.file && x.file !== "." ? x.file : f })));
        }
        return out;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: "tsc",
    kind: "typecheck",
    slow: true,
    timeoutMs: 180_000,
    detect: (root) => (existsSync(join(root, "tsconfig.json")) ? localBin(root, "node_modules", ".bin", "tsc") : null),
    files: (f) => f.filter(exts(".ts .tsx .mts .cts")),
    exec: wholeProject(["--noEmit", "--pretty", "false", "-p", "tsconfig.json"], parseTsc),
  },
  {
    name: "mypy",
    kind: "typecheck",
    slow: true,
    timeoutMs: 180_000,
    detect: (root) => (hasMypyConfig(root) ? (localBin(root, ".venv", "bin", "mypy") ?? onPath("mypy")) : null),
    files: (f) => f.filter(exts(".py .pyi")),
    exec: onFiles(["--no-error-summary", "--show-column-numbers", "--no-color-output", "--hide-error-context"], parseMypy),
  },
  {
    name: "phpstan",
    kind: "typecheck",
    slow: true,
    timeoutMs: 180_000,
    detect: (root) => (anyExists(root, ["phpstan.neon", "phpstan.neon.dist", "phpstan.dist.neon"]) ? localBin(root, "vendor", "bin", "phpstan") : null),
    files: (f) => f.filter(exts(".php")),
    exec: onFiles(["analyse", "--error-format=json", "--no-progress", "--no-interaction"], parsePhpstan),
  },
  {
    name: "prettier",
    kind: "format",
    detect: (root) => (hasPrettierConfig(root) ? localBin(root, "node_modules", ".bin", "prettier") : null),
    files: (f) => f.filter(exts(".js .jsx .mjs .cjs .ts .tsx .mts .cts .json .css .scss .less .html .vue .svelte .md .yml .yaml .graphql")),
    exec: onFiles(["--list-different", "--no-error-on-unmatched-pattern"], parsePrettier),
  },
  {
    name: "golangci-lint",
    kind: "lint",
    slow: true,
    timeoutMs: 300_000,
    detect: (root) => (anyExists(root, [".golangci.yml", ".golangci.yaml", ".golangci.toml", ".golangci.json"]) ? onPath("golangci-lint") : null),
    files: (f) => f.filter(exts(".go")),
    exec: wholeProject(["run", "--out-format", "json", "./..."], parseGolangci),
  },
  {
    name: "clippy",
    kind: "lint",
    slow: true,
    timeoutMs: 600_000,
    detect: (root) => (existsSync(join(root, "Cargo.toml")) ? onPath("cargo") : null),
    files: (f) => f.filter(exts(".rs")),
    exec: wholeProject(["clippy", "--quiet", "--message-format=json"], parseClippy),
  },
  {
    name: "semgrep",
    kind: "security",
    detect: (root) => (anyExists(root, [".semgrep.yml", ".semgrep.yaml", ".semgrep"]) ? onPath("semgrep") : null),
    files: (f) => f,
    exec: async (bin, root, files, t) => {
      const cfg = anyExists(root, [".semgrep.yml", ".semgrep.yaml", ".semgrep"])!;
      const r = await run(bin, ["scan", "--config", cfg, "--json", "--quiet", "--metrics", "off", "--disable-version-check", ...files], root, t);
      return parseSemgrep(r.stdout, root);
    },
  },
];
