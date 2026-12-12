/**
 * Fingerprint index of the repository's code, for duplicate detection.
 * Cached outside the repo (~/.cache/shippanda) by file mtime and size, so
 * after the first run only changed files are re-read.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { kgramHashes, tokenize, winnow } from "./tokens.js";

export const K = 15;
export const W = 10;
const INDEX_VERSION = 1;
const MAX_FILE_BYTES = 300_000;
const MAX_FILES = 25_000;

const CODE_EXT = new Set(
  (
    ".js .jsx .mjs .cjs .ts .tsx .mts .cts .vue .svelte .py .pyi .rb .php .go .rs .java .kt .kts .scala .swift .m .mm " +
    ".c .h .cc .cpp .cxx .hpp .hh .cs .fs .ex .exs .erl .clj .dart .lua .pl .r .jl .sh .bash .zsh .sql .groovy .hs .ml .nim .zig"
  ).split(" "),
);
const SKIP_PATH = /(?:^|\/)(?:node_modules|vendor|dist|build|out|target|coverage|\.next|\.nuxt|\.venv|venv|__pycache__|\.git|third_party|generated|gen)\/|\.min\.[a-z]+$|(?:^|\/)[^/]*(?:\.generated|\.pb|_pb2|\.g)\.[a-z]+$/i;

export const isIndexable = (path: string) => CODE_EXT.has(extname(path).toLowerCase()) && !SKIP_PATH.test(path);

const TEST_PATH = /(?:^|\/)(?:tests?|__tests__|specs?|e2e|fixtures?|__mocks__|testdata)\/|\.(?:test|spec|e2e)\.[a-z]+$|_(?:test|spec)\.[a-z]+$|(?:^|\/)test_[^/]*\.py$|Tests?\.(?:php|java|kt|cs|swift|scala)$/;
/** Test code repeats setup on purpose, so it is left out of duplicate checks by default. */
export const isTestPath = (path: string) => TEST_PATH.test(path);

export interface IndexedFile {
  m: number;
  s: number;
  /** Flat [hash, tokenPos, hash, tokenPos, …]. */
  fp: number[];
}

export interface RepoIndex {
  version: number;
  files: Record<string, IndexedFile>;
  /** False when the time budget ran out before every file was indexed. */
  complete: boolean;
}

export function cacheDir(root: string): string {
  const base = process.env.SHIPPANDA_CACHE_DIR ?? join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "shippanda");
  return join(base, createHash("sha1").update(root).digest("hex").slice(0, 16));
}

function trackedFiles(root: string): string[] {
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.split("\0").filter(Boolean);
  } catch {
    return [];
  }
}

/** Fingerprints of one file's text. */
export function fingerprints(text: string, path: string): number[] {
  const fp: number[] = [];
  for (const [h, pos] of winnow(kgramHashes(tokenize(text, path), K), W)) fp.push(h, pos);
  return fp;
}

/** Minified or generated-looking text isn't worth indexing. */
export function looksMinified(text: string): boolean {
  const lines = text.split("\n");
  return lines.length > 0 && text.length / lines.length > 300;
}

export function loadIndex(root: string): RepoIndex {
  try {
    const idx = JSON.parse(readFileSync(join(cacheDir(root), "index.json"), "utf8")) as RepoIndex;
    if (idx.version === INDEX_VERSION && idx.files) return idx;
  } catch {
    /* no cache yet */
  }
  return { version: INDEX_VERSION, files: {}, complete: false };
}

function saveIndex(root: string, idx: RepoIndex) {
  try {
    const dir = cacheDir(root);
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `index.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify(idx));
    renameSync(tmp, join(dir, "index.json"));
  } catch {
    /* cache is best-effort */
  }
}

/**
 * Brings the index up to date. Stops early when `budgetMs` runs out (the
 * index is then marked incomplete and continues on the next run).
 */
export function updateIndex(
  root: string,
  opts: { budgetMs?: number; ignored?: (path: string) => boolean; files?: string[]; first?: string[] } = {},
): RepoIndex {
  const started = Date.now();
  const idx = loadIndex(root);
  const listed = (opts.files ?? trackedFiles(root)).filter((f) => isIndexable(f) && !opts.ignored?.(f)).slice(0, MAX_FILES);
  // Files that must be current (the ones being checked) go first, so a time budget never skips them.
  const first = (opts.first ?? []).filter((f) => listed.includes(f));
  const files = [...first, ...listed.filter((f) => !first.includes(f))];
  const keep = new Set(files);
  let changed = false;
  for (const f of Object.keys(idx.files)) {
    if (!keep.has(f)) {
      delete idx.files[f];
      changed = true;
    }
  }
  let complete = true;
  for (const f of files) {
    if (opts.budgetMs !== undefined && Date.now() - started > opts.budgetMs) {
      complete = false;
      break;
    }
    let st;
    try {
      st = statSync(join(root, f));
    } catch {
      continue;
    }
    const prev = idx.files[f];
    if (prev && prev.m === st.mtimeMs && prev.s === st.size) continue;
    changed = true;
    if (st.size > MAX_FILE_BYTES) {
      idx.files[f] = { m: st.mtimeMs, s: st.size, fp: [] };
      continue;
    }
    let text: string;
    try {
      text = readFileSync(join(root, f), "utf8");
    } catch {
      continue;
    }
    idx.files[f] = { m: st.mtimeMs, s: st.size, fp: looksMinified(text) ? [] : fingerprints(text, f) };
  }
  if (idx.complete !== complete) changed = true;
  idx.complete = complete;
  if (changed) saveIndex(root, idx);
  return idx;
}

/** hash → [(file, tokenPos)] lookup over the whole index. */
export function lookupTable(idx: RepoIndex): Map<number, Array<[string, number]>> {
  const table = new Map<number, Array<[string, number]>>();
  for (const [file, entry] of Object.entries(idx.files)) {
    const fp = entry.fp;
    for (let i = 0; i < fp.length; i += 2) {
      const h = fp[i]!;
      const list = table.get(h);
      if (list) list.push([file, fp[i + 1]!]);
      else table.set(h, [[file, fp[i + 1]!]]);
    }
  }
  return table;
}
