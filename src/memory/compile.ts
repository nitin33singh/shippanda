/**
 * Context compiler: before coding, find the existing code and installed
 * libraries a task is about, so the agent starts from a short list of reuse
 * candidates instead of exploring the repo. Plain keyword ranking over
 * function/class names, paths and bodies: no AI, no network, and it never
 * suggests a library the project doesn't already declare.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isIndexable, isTestPath, looksMinified } from "../gate/repoIndex.js";
import { declarations } from "../gate/symbols.js";
import { parseCapsule } from "../format/capsule.js";
import { replaceSection, sectionLines } from "./capsuleFile.js";
import { hash8 } from "./refs.js";

const STOP = new Set(
  `the and for with that this from into when then than are was were has have had not but all any can will should must
  add adds added adding make makes use uses using new old get set fix fixes update updates change changes code file files
  test tests feature task each per via its it's our your their them they you who what which where how why also only just
  more less most least some such like same other into onto over under after before about would could need needs want
  ac1 ac2 ac3 ac4 ac5 goal next step steps done implement implemented support supports handle handles return returns`
    .split(/\s+/)
    .filter(Boolean),
);

/** camelCase / snake_case / kebab-case → lowercase word parts. */
export function words(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** A crude stem, enough to match "limits"/"limiting"/"limited" with "limit". */
export function stem(w: string): string {
  let x = w;
  if (x.length > 5 && x.endsWith("ing")) x = x.slice(0, -3);
  else if (x.length > 4 && x.endsWith("ies")) x = `${x.slice(0, -3)}y`;
  else if (x.length > 4 && /(?:ss|x|z|ch|sh)es$/.test(x)) x = x.slice(0, -2);
  else if (x.length > 4 && x.endsWith("ed")) x = x.slice(0, -2);
  else if (x.length > 3 && x.endsWith("s") && !x.endsWith("ss")) x = x.slice(0, -1);
  if (x.length > 5 && x.endsWith("er")) x = x.slice(0, -2); // limiter → limit, handler → handl(e)
  // "create", "created", "creates" and "creating" all end up as "creat".
  return x.length > 4 && x.endsWith("e") ? x.slice(0, -1) : x;
}

/** Search terms (stems), each with the first word of the task it came from. */
export const MAX_TERMS = 20;

/** Search terms, most frequent first (a long spec names its core ideas most often), at most MAX_TERMS. */
export function terms(text: string): Map<string, string> {
  const label = new Map<string, string>();
  const count = new Map<string, number>();
  for (const w of words(text)) {
    if (w.length < 3 || STOP.has(w) || /^\d+$/.test(w)) continue;
    const st = stem(w);
    if (!label.has(st)) label.set(st, w);
    count.set(st, (count.get(st) ?? 0) + 1);
  }
  const order = [...label.keys()].sort((a, b) => count.get(b)! - count.get(a)!);
  return new Map(order.slice(0, MAX_TERMS).map((st) => [st, label.get(st)!]));
}

export interface Candidate {
  path: string;
  symbol: string;
  kind: "class" | "function";
  line: number;
  end: number;
  hash: string;
  score: number;
  matched: string[];
}

export interface DepCandidate {
  name: string;
  version: string;
  matched: string[];
}

export interface Compiled {
  terms: string[];
  symbols: Candidate[];
  deps: DepCandidate[];
  filesScanned: number;
  complete: boolean;
}

const MAX_FILES = 8000;
const MAX_BYTES = 256 * 1024;
const PER_FILE = 2;

function sourceFiles(root: string, ignored: (p: string) => boolean, includeTests: boolean): string[] {
  try {
    return execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] })
      .split("\n")
      .filter((f) => f && isIndexable(f) && !f.startsWith(".capsule/") && !ignored(f) && (includeTests || !isTestPath(f)));
  } catch {
    return [];
  }
}

const hits = (have: Iterable<string>, want: Set<string>) => [...new Set([...have].filter((w) => want.has(w)))];

/** Ranks functions and classes by how well they match the task's terms. */
export function compileContext(
  root: string,
  task: string,
  opts: { max?: number; ignored?: (p: string) => boolean; includeTests?: boolean; budgetMs?: number } = {},
): Compiled {
  const labels = terms(task);
  const want = new Set(labels.keys());
  const label = (m: string[]) => m.map((x) => labels.get(x) ?? x);
  const max = opts.max ?? 8;
  const started = Date.now();
  const files = sourceFiles(root, opts.ignored ?? (() => false), opts.includeTests ?? false);
  const found: Candidate[] = [];
  let scanned = 0;
  let complete = files.length <= MAX_FILES;
  if (want.size > 0) {
    for (const f of files.slice(0, MAX_FILES)) {
      if (Date.now() - started > (opts.budgetMs ?? 4000)) {
        complete = false;
        break;
      }
      let text: string;
      try {
        if (statSync(join(root, f)).size > MAX_BYTES) continue;
        text = readFileSync(join(root, f), "utf8");
      } catch {
        continue;
      }
      if (looksMinified(text)) continue;
      scanned++;
      const pathHits = hits(words(f).map(stem), want);
      const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
      const decls = declarations(lines);
      const local: Candidate[] = [];
      decls.forEach((d, i) => {
        const end = decls[i + 1] ? decls[i + 1]!.line - 1 : lines.length;
        const nameHits = hits(words(d.name).map(stem), want);
        if (nameHits.length === 0 && pathHits.length === 0) return;
        const body = lines.slice(d.line - 1, end).join("\n");
        const bodyHits = hits(words(body).map(stem), want);
        if (nameHits.length === 0 && bodyHits.length < 2) return;
        const matched = [...new Set([...nameHits, ...pathHits, ...bodyHits])];
        // Functions are what gets reused; type definitions rank a little lower.
        const score =
          nameHits.length * 4 + pathHits.length * 1.5 + Math.min(bodyHits.length, 6) * 0.5 + (matched.length >= 2 ? 1 : 0) - (d.kind === "class" ? 1.5 : 0);
        if (score < 3) return;
        local.push({ path: f, symbol: d.name, kind: d.kind, line: d.line, end, hash: hash8(lines.slice(d.line - 1, end).join("\n")), score, matched: label(matched) });
      });
      local.sort((a, b) => b.score - a.score);
      found.push(...local.slice(0, PER_FILE));
    }
  }
  found.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  const deps = matchDeps(root, want).map((d) => ({ ...d, matched: label(d.matched) }));
  return { terms: [...labels.values()], symbols: found.slice(0, max), deps, filesScanned: scanned, complete };
}

function readJson(path: string): any {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** Dependencies the project declares (name → version or range). */
export function declaredDeps(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const pkg = readJson(join(root, "package.json"));
  for (const k of ["dependencies", "devDependencies", "peerDependencies"]) {
    for (const [n, v] of Object.entries(pkg?.[k] ?? {})) {
      const installed = readJson(join(root, "node_modules", n, "package.json"))?.version;
      out.set(n, String(installed ?? v));
    }
  }
  const composer = readJson(join(root, "composer.json"));
  for (const k of ["require", "require-dev"]) for (const [n, v] of Object.entries(composer?.[k] ?? {})) if (n.includes("/")) out.set(n, String(v));
  for (const f of ["requirements.txt", "requirements-dev.txt"]) {
    if (!existsSync(join(root, f))) continue;
    for (const l of readFileSync(join(root, f), "utf8").split("\n")) {
      const m = /^\s*([A-Za-z0-9][\w.-]*)\s*(?:\[[^\]]*\])?\s*([=<>~!]=?\s*[\w.*]+)?/.exec(l);
      if (m && !l.trim().startsWith("#") && !l.trim().startsWith("-")) out.set(m[1]!, (m[2] ?? "").replace(/\s/g, "") || "*");
    }
  }
  if (existsSync(join(root, "pyproject.toml"))) {
    const py = readFileSync(join(root, "pyproject.toml"), "utf8");
    const block = /\bdependencies\s*=\s*\[([\s\S]*?)\]/.exec(py)?.[1] ?? "";
    for (const m of block.matchAll(/["']([A-Za-z0-9][\w.-]*)\s*([^"']*)["']/g)) out.set(m[1]!, m[2]!.trim() || "*");
  }
  if (existsSync(join(root, "go.mod"))) {
    for (const m of readFileSync(join(root, "go.mod"), "utf8").matchAll(/^\s*(?:require\s+)?([\w.-]+\.[\w.-]+\/[\w./-]+)\s+(v[\w.+-]+)/gm)) out.set(m[1]!, m[2]!);
  }
  return out;
}

function matchDeps(root: string, want: Set<string>): DepCandidate[] {
  if (want.size === 0) return [];
  const out: DepCandidate[] = [];
  for (const [name, version] of declaredDeps(root)) {
    const matched = hits(words(name.replace(/^@[^/]+\//, "")).map(stem), want);
    if (matched.length) out.push({ name, version, matched });
  }
  return out.sort((a, b) => b.matched.length - a.matched.length).slice(0, 5);
}

export const CANDIDATE_MARK = "candidate for reuse";

/** Capsule Context lines for the compiled candidates (SPEC §3.2). */
export function contextLines(c: Compiled): string[] {
  const q = (m: string[]) => m.map((x) => `"${x}"`).join(", ");
  return [
    ...c.symbols.map(
      (s) => `- ref ${s.path}#${s.symbol}@${s.hash} — ${s.kind === "class" ? "type" : "function"}, L${s.line}-L${s.end}; ${CANDIDATE_MARK}, matches ${q(s.matched)}`,
    ),
    ...c.deps.map((d) => `- dep ${d.name}@${d.version.replace(/\s+/g, "") || "*"} — installed; ${CANDIDATE_MARK}, matches ${q(d.matched)}`),
  ];
}

const PLACEHOLDER = /^(?:Goal:\s*|-\s+(?:\[[^\]]+\]\s+)?)?\([^)]*\)$/;

/** What the task is about, from the capsule: its title, intent and next steps (template lines skipped). */
export function taskText(capsuleText: string): string {
  const task = parseCapsule(capsuleText).frontMatter?.task;
  const lines = [...sectionLines(capsuleText, "Intent"), ...sectionLines(capsuleText, "Next")].filter((l) => !PLACEHOLDER.test(l.trim()));
  return [typeof task === "string" ? task : "", ...lines].join("\n");
}

/** Replaces earlier candidates in the capsule's Context with new ones; other lines stay. */
export function applyCandidates(capsuleText: string, lines: string[]): string {
  const keep = sectionLines(capsuleText, "Context").filter((l) => !l.includes(CANDIDATE_MARK) && !/^-\s+\(.*\)$/.test(l.trim()));
  return replaceSection(capsuleText, "Context", [...keep, ...lines].length ? [...keep, ...lines] : ["- (nothing yet)"]);
}
