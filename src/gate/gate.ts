/**
 * The quality, security and reuse gate: checks changed lines of changed files
 * for duplicated code, secrets, and the project's own lint and security rules.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathMatcher, type GateConfig } from "../verify/config.js";
import { changedRanges, type Ranges } from "./changes.js";
import { findDuplicates } from "./duplicates.js";
import { isIndexable, isTestPath, lookupTable, updateIndex } from "./repoIndex.js";
import { findSecrets } from "./secrets.js";
import { ADAPTERS, type Level, type ToolFinding } from "./tools.js";

export type Check = "duplicate" | "secret" | "lint" | "security" | "typecheck" | "format" | "dependency";

export interface Finding {
  check: Check;
  level: Level;
  tool: string;
  file: string;
  line: number;
  endLine?: number;
  rule: string | null;
  message: string;
  hint: string | null;
}

export interface GateResult {
  files: string[];
  findings: Finding[];
  toolsRun: string[];
  /** Duplicate index wasn't finished within the time budget (continues next run). */
  indexIncomplete: boolean;
}

export interface GateOptions {
  root: string;
  /** Files to check, relative to root. */
  files: string[];
  /** Compare against this ref (default HEAD). */
  base?: string;
  /** Override changed ranges (for tests). */
  ranges?: Map<string, Ranges>;
  config?: GateConfig;
  /** Paths whose edits don't count (docs etc.); not indexed for duplicates. */
  ignored?: (path: string) => boolean;
  /** Time budget for (re)building the duplicate index. */
  indexBudgetMs?: number;
  toolTimeoutMs?: number;
  /** Skip external tools (built-in checks only). */
  noTools?: boolean;
  /** After a single edit: skip whole-project tools (typecheckers) unless gate.typecheckOnEdit. */
  fast?: boolean;
}

const inRanges = (ranges: Ranges, line: number) => ranges.some(([a, b]) => line >= a && line <= b);

function isText(root: string, file: string): string | null {
  try {
    const buf = readFileSync(join(root, file));
    if (buf.subarray(0, 8000).includes(0)) return null;
    return buf.toString("utf8");
  } catch {
    return null;
  }
}

const KIND_TO_CHECK: Record<ToolFinding["kind"], Check> = {
  lint: "lint",
  security: "security",
  secret: "secret",
  typecheck: "typecheck",
  format: "format",
};

export async function runGate(opts: GateOptions): Promise<GateResult> {
  const { root } = opts;
  const cfg = opts.config ?? {};
  const disabled = new Set((cfg.disable ?? []).map((d) => d.toLowerCase()));
  const texts = new Map<string, string>();
  for (const f of opts.files) {
    const t = isText(root, f);
    if (t !== null) texts.set(f, t);
  }
  const files = [...texts.keys()];
  const ranges = opts.ranges ?? changedRanges(root, files, opts.base ?? "HEAD");
  const findings: Finding[] = [];

  // Secrets (built-in).
  if (!disabled.has("secrets")) {
    for (const f of files) {
      for (const s of findSecrets(texts.get(f)!, lineList(ranges.get(f) ?? []))) {
        findings.push({
          check: "secret",
          level: s.certain ? "fail" : "warn",
          tool: "shippanda",
          file: f,
          line: s.line,
          rule: s.rule,
          message: `${s.label} (${s.preview})`,
          hint: "move it to an environment variable or secret store; if it was ever committed or pushed, rotate it",
        });
      }
    }
  }

  // Duplicates (built-in).
  let indexIncomplete = false;
  const dupLevel = cfg.duplicates ?? "warn";
  const withTests = cfg.duplicatesInTests ?? false;
  const skipDup = (f: string) => !!opts.ignored?.(f) || (!withTests && isTestPath(f));
  const codeFiles = files.filter((f) => isIndexable(f) && !skipDup(f) && (ranges.get(f) ?? []).length > 0);
  if (dupLevel !== "off" && !disabled.has("duplicates") && codeFiles.length) {
    const idx = updateIndex(root, { budgetMs: opts.indexBudgetMs, ignored: skipDup, first: codeFiles });
    indexIncomplete = !idx.complete;
    const table = lookupTable(idx);
    const reported = new Set<string>();
    for (const f of codeFiles) {
      for (const d of findDuplicates(root, f, ranges.get(f)!, idx, { minLines: cfg.minDuplicateLines, minTokens: cfg.minDuplicateTokens }, table)) {
        // When both copies changed, report the pair once.
        const here = `${d.file}:${d.startLine}`;
        const there = `${d.other}:${d.otherStart}`;
        if (reported.has(`${there}|${here}`)) continue;
        reported.add(`${here}|${there}`);
        const what = d.symbol ? `${d.symbol}()` : "This code";
        const where = `${d.other}:${d.otherStart}-${d.otherEnd}`;
        const target = d.otherSymbol ? `${d.otherSymbol}() in ${where}` : where;
        findings.push({
          check: "duplicate",
          level: dupLevel,
          tool: "shippanda",
          file: f,
          line: d.startLine,
          endLine: d.endLine,
          rule: d.identical ? "identical-copy" : "renamed-copy",
          message: `${what} ${d.identical ? "is a copy of" : "has the same code as"} ${target}${d.identical ? "" : " (with renamed names)"}`,
          hint: d.otherSymbol ? `reuse ${d.otherSymbol}() instead, or extract a shared helper` : "reuse the existing code, or extract a shared helper",
        });
      }
    }
  }

  // The project's own tools.
  const toolsRun: string[] = [];
  if (!opts.noTools) {
    const jobs = ADAPTERS.filter(
      (a) => !disabled.has(a.name.split(" ")[0]!.toLowerCase()) && !(a.slow && opts.fast && !cfg.typecheckOnEdit),
    ).flatMap((a) => {
      const subset = a.files(files).filter((f) => (ranges.get(f) ?? []).length > 0);
      if (subset.length === 0) return [];
      const bin = a.detect(root);
      if (!bin) return [];
      toolsRun.push(a.name);
      return [a.exec(bin, root, subset, a.timeoutMs ?? opts.toolTimeoutMs ?? 20_000).catch(() => [] as ToolFinding[])];
    });
    for (const list of await Promise.all(jobs)) {
      for (const t of list) {
        // Type and format problems count anywhere in a changed file: an edit can break untouched lines.
        const wholeFile = t.kind === "typecheck" || t.kind === "format";
        if (wholeFile ? !ranges.has(t.file) : !inRanges(ranges.get(t.file) ?? [], t.line)) continue;
        const check = KIND_TO_CHECK[t.kind];
        if (check === "secret" && findings.some((x) => x.check === "secret" && x.file === t.file && x.line === t.line)) continue;
        findings.push({ check, level: t.level, tool: t.tool, file: t.file, line: t.line, rule: t.rule, message: t.message, hint: null });
      }
    }
  }

  // Project ignores (each needs a reason) and warn-only mode.
  const ignores = (cfg.ignore ?? []).map((i) => ({ ...i, match: pathMatcher([i.path]) }));
  const kept = findings
    .filter((f) => !ignores.some((i) => i.match(f.file) && (!i.check || i.check === f.check) && (!i.rule || i.rule === f.rule)))
    .map((f) => (cfg.warnOnly ? { ...f, level: "warn" as const } : f))
    .sort((a, b) => (a.level === b.level ? a.file.localeCompare(b.file) || a.line - b.line : a.level === "fail" ? -1 : 1));
  return { files, findings: kept, toolsRun, indexIncomplete };
}

function lineList(r: Ranges): number[] {
  const out: number[] = [];
  for (const [a, b] of r) for (let i = a; i <= b && out.length < 100_000; i++) out.push(i);
  return out;
}
