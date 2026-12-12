/**
 * Acceptance criteria → the tests that prove them. A test is linked to a
 * criterion when it mentions the criterion's id (`it("AC1: blocks after 5")`)
 * or when the criterion names it (`- [AC1] … (test: "blocks after 5")`).
 * Linking is plain text search: no AI, no guessing.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { parseCapsule } from "../format/capsule.js";
import { isIndexable, isTestPath } from "../gate/repoIndex.js";

export interface TestLink {
  file: string;
  line: number;
  /** The linking line, trimmed (a test name, usually). */
  text: string;
}

export interface Criterion {
  id: string;
  text: string;
  tests: TestLink[];
}

const MAX_FILE_BYTES = 512 * 1024;
const MAX_LINKS = 5;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `(test: "name")` or `(test: path/to/file.test.ts)` hints in a criterion's text. */
export function testHints(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\btests?:\s*(?:"([^"]+)"|'([^']+)'|`([^`]+)`|([\w./-]+))/g)) out.push((m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").trim());
  return out.filter((h) => h.length >= 3);
}

function testFiles(root: string): string[] {
  try {
    return execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] })
      .split("\n")
      .filter((f) => f && isTestPath(f) && isIndexable(f));
  } catch {
    return [];
  }
}

/** Reads the capsule's acceptance criteria and finds the tests linked to each. */
export function linkCriteria(root: string, capsuleText: string): Criterion[] {
  const parsed = parseCapsule(capsuleText).criteria.filter((c) => !/^\(.*\)$/.test(c.text.trim()));
  if (parsed.length === 0) return [];
  const files = testFiles(root);
  const matchers = parsed.map((c) => {
    const hints = testHints(c.text);
    const fileHints = hints.filter((h) => /[/.]/.test(h) && !/\s/.test(h));
    const nameHints = hints.filter((h) => !fileHints.includes(h));
    return { c, id: new RegExp(`(?<![\\w-])${esc(c.id)}(?![\\w])`), names: nameHints, files: fileHints, tests: [] as TestLink[] };
  });
  for (const f of files) {
    let text: string;
    try {
      if (statSync(join(root, f)).size > MAX_FILE_BYTES) continue;
      text = readFileSync(join(root, f), "utf8");
    } catch {
      continue;
    }
    const lines = text.split("\n");
    for (const m of matchers) {
      if (m.tests.length >= MAX_LINKS) continue;
      if (m.files.some((h) => f === h || f.endsWith(`/${h}`) || basename(f) === h)) {
        m.tests.push({ file: f, line: 1, text: basename(f) });
        continue;
      }
      lines.forEach((l, i) => {
        if (m.tests.length >= MAX_LINKS) return;
        if (m.id.test(l) || m.names.some((n) => l.includes(n))) m.tests.push({ file: f, line: i + 1, text: l.trim().slice(0, 100) });
      });
    }
  }
  return matchers.map((m) => ({ id: m.c.id, text: m.c.text, tests: m.tests }));
}

/** The name inside a test declaration line, e.g. `it("AC1: blocks", …)` → `AC1: blocks`. */
export function testName(line: string): string | null {
  return /(?:\b(?:it|test|describe|context|specify)\s*\(|def\s+test_|func\s+Test)\s*["'`]?([^"'`(]+)/.exec(line)?.[1]?.trim() ?? null;
}

/** Whether a (possibly filtered) test command includes this linked test. */
export function runCovers(cmd: string, link: TestLink, id: string): boolean {
  const stem = basename(link.file).replace(/\.[^.]+$/, "");
  if (cmd.includes(link.file) || cmd.includes(basename(link.file)) || cmd.includes(stem)) return true;
  const name = testName(link.text);
  if (name && cmd.includes(name.slice(0, 30))) return true;
  return new RegExp(`(?<![\\w-])${esc(id)}(?![\\w])`).test(cmd);
}

const FAIL_LINE = /\b(?:FAIL|FAILED|failed|Error)\b|[✗×✕✖]/;

/** Whether a failed run's output names this criterion's test as failing. */
export function outputBlames(tail: string, c: Criterion): boolean {
  const keys = [c.id, ...c.tests.map((t) => testName(t.text)).filter((n): n is string => !!n && n.length >= 6)];
  return tail.split("\n").some((l) => FAIL_LINE.test(l) && keys.some((k) => l.includes(k)));
}
