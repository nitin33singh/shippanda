/**
 * Adapters for the project's own linters and scanners. Each runs only when the
 * tool is installed and (where it needs one) configured in the repo, on the
 * changed files only. ShipPanda never brings its own lint rules, and never runs
 * anything that needs the network (Semgrep only with local rule files).
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, extname, isAbsolute, join, relative } from "node:path";

export type Level = "fail" | "warn";
export type CheckKind = "lint" | "security" | "secret";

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
    let child;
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
    message: String(f.message ?? "").replace(/\s+/g, " ").trim(),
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
      .map((m: any) => finding("eslint", "lint", m.severity >= 2 ? "fail" : "warn", root, { file: f.filePath, line: m.line, rule: m.ruleId, message: m.message })),
  );
}

export function parseRuff(out: string, root: string): ToolFinding[] {
  return list(out).map((d) => finding("ruff", "lint", "fail", root, { file: d.filename, line: d.location?.row, rule: d.code, message: d.message }));
}

export function parseShellcheck(out: string, root: string): ToolFinding[] {
  return list(out)
    .filter((d) => d.level === "error" || d.level === "warning")
    .map((d) => finding("shellcheck", "lint", d.level === "error" ? "fail" : "warn", root, { file: d.file, line: d.line, rule: d.code ? `SC${d.code}` : null, message: d.message }));
}

export function parsePhpLint(out: string, file: string): ToolFinding[] {
  const m = /(?:PHP )?(?:Parse|Fatal) error:\s*(.+?) in .+? on line (\d+)/.exec(out);
  if (!m) return [];
  return [{ tool: "php -l", kind: "lint", level: "fail", file, line: Number(m[2]), rule: "syntax", message: m[1]!.trim() }];
}

export function parseGitleaks(out: string, root: string): ToolFinding[] {
  // Never pass on the secret itself: only where it is and what kind it is.
  return list(out).map((d) =>
    finding("gitleaks", "secret", "fail", root, { file: d.File, line: d.StartLine, rule: d.RuleID, message: `${String(d.Description ?? "possible secret").trim()} (value hidden)` }),
  );
}

export function parseSemgrep(out: string, root: string): ToolFinding[] {
  const results = json(out)?.results;
  return (Array.isArray(results) ? results : [])
    .filter((r: any) => r?.extra?.severity === "ERROR" || r?.extra?.severity === "WARNING")
    .map((r: any) => finding("semgrep", "security", r.extra.severity === "ERROR" ? "fail" : "warn", root, { file: r.path, line: r.start?.line, rule: r.check_id, message: r.extra.message }));
}

// ---- adapters ---------------------------------------------------------------

const ESLINT_CONFIGS = [
  "eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts", "eslint.config.mts", "eslint.config.cts",
  ".eslintrc", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json", ".eslintrc.yml", ".eslintrc.yaml",
];

function hasRuffConfig(root: string): boolean {
  if (anyExists(root, ["ruff.toml", ".ruff.toml"])) return true;
  try {
    return /^\[tool\.ruff/m.test(readFileSync(join(root, "pyproject.toml"), "utf8"));
  } catch {
    return false;
  }
}

export const ADAPTERS: Adapter[] = [
  {
    name: "eslint",
    kind: "lint",
    detect: (root) => {
      const bin = join(root, "node_modules", ".bin", "eslint");
      return existsSync(bin) && anyExists(root, ESLINT_CONFIGS) ? bin : null;
    },
    files: (f) => f.filter(exts(".js .jsx .mjs .cjs .ts .tsx .mts .cts .vue .svelte")),
    exec: async (bin, root, files, t) =>
      parseEslint((await run(bin, ["--format", "json", "--no-error-on-unmatched-pattern", ...files], root, t)).stdout, root),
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
    exec: async (bin, root, files, t) =>
      parseRuff((await run(bin, ["check", "--output-format", "json", "--quiet", "--no-fix", ...files], root, t)).stdout, root),
  },
  {
    name: "shellcheck",
    kind: "lint",
    detect: () => onPath("shellcheck"),
    files: (f) => f.filter(exts(".sh .bash")),
    exec: async (bin, root, files, t) => parseShellcheck((await run(bin, ["-f", "json", ...files], root, t)).stdout, root),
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
