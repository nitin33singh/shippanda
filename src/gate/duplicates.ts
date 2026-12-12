/**
 * Finds code in changed lines that duplicates code elsewhere in the repo:
 * identical copies and copies with renamed variables (same structure).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { K, lookupTable, type RepoIndex } from "./repoIndex.js";
import { kgramHashes, type Token, tokenize } from "./tokens.js";

export interface Duplicate {
  file: string;
  startLine: number;
  endLine: number;
  symbol: string | null;
  other: string;
  otherStart: number;
  otherEnd: number;
  otherSymbol: string | null;
  /** Same tokens, not just the same structure. */
  identical: boolean;
  tokens: number;
}

export interface DuplicateOptions {
  /** Minimum duplicated size, in tokens. */
  minTokens?: number;
  /** Minimum duplicated size, in lines. */
  minLines?: number;
}

const DECLS: RegExp[] = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/,
  /\bfunction\s+&?([A-Za-z_]\w*)\s*\(/,
  /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/,
  /^\s*def\s+(?:self\.)?([A-Za-z_]\w*[?!]?)/,
  /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/,
  /^\s*(?:(?:public|private|protected|internal|override|suspend|inline|open)\s+)*fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)\s*\(/,
  /^\s*(?:(?:public|private|protected|internal|static|final|abstract|async|override|virtual|synchronized|readonly)\s+)+[\w<>[\],.?\s]*?\b([A-Za-z_]\w*)\s*\([^;{}]*\)?\s*(?:throws\s+[\w.,\s]+)?\{?\s*$/,
  /^\s*(?!(?:if|elseif|for|foreach|while|switch|catch|return|else|do|try|with|function|using|lock|synchronized|unless|until|match|when|fixed|checked)\b)([A-Za-z_$][\w$]*)\s*\([^;{}()]*\)\s*(?::\s*[^={;]+)?\{\s*$/,
];

/** Name of the function or method that contains `line` (1-based), if one can be found above it. */
export function enclosingSymbol(lines: string[], line: number): string | null {
  for (let i = Math.min(line, lines.length) - 1; i >= 0 && i >= line - 200; i--) {
    const l = lines[i] ?? "";
    for (const rx of DECLS) {
      const m = rx.exec(l);
      if (m?.[1]) return m[1];
    }
  }
  return null;
}

/** A clone's own name: the declaration on its first lines, or the function it sits in. */
function symbolAt(lines: string[], start: number, end: number): string | null {
  for (let i = start - 1; i < Math.min(end, start + 3); i++) {
    for (const rx of DECLS) {
      const m = rx.exec(lines[i] ?? "");
      if (m?.[1]) return m[1];
    }
  }
  return enclosingSymbol(lines, start);
}

const MAX_HITS = 12;
const CLOSERS = new Set([")", "]", "}", ";", ","]);
const OPENERS = new Set(["(", "[", "{", ",", "=", "=>", ":"]);

/**
 * Real logic has varied structure. Lists of getters/setters, constants or
 * imports repeat one small pattern, so most of their 5-token sequences repeat.
 */
function substantial(T: Token[], a: number, b: number): boolean {
  const distinct = new Set<string>();
  for (let i = a; i < b; i++) distinct.add(T[i]!.norm);
  if (distinct.size < 12) return false;
  const grams = new Set<string>();
  let total = 0;
  for (let i = a; i + 5 <= b; i++, total++) grams.add(`${T[i]!.norm} ${T[i + 1]!.norm} ${T[i + 2]!.norm} ${T[i + 3]!.norm} ${T[i + 4]!.norm}`);
  return total > 0 && grams.size / total >= 0.55;
}

const BOILERPLATE_LINE = /^\s*(?:$|[{}()[\];,]+$|<\?php|namespace\b|package\b|import\b|from\s+\S+\s+import\b|use\s+[\w\\]+(?:\s+as\s+\w+)?\s*;|using\s+[\w.]+\s*;|#include\b|require(?:_once)?\b|include(?:_once)?\b|export\s+\*|@\w+|\*|\/\/|#)/;

/** Lines in [start, end] that hold logic, not imports, braces or annotations. */
function meaningfulLines(lines: string[], start: number, end: number): number {
  let n = 0;
  for (let i = start - 1; i < end; i++) if (!BOILERPLATE_LINE.test(lines[i] ?? "")) n++;
  return n;
}

function readTokens(root: string, path: string, cache: Map<string, { tokens: Token[]; lines: string[] } | null>) {
  if (!cache.has(path)) {
    try {
      const text = readFileSync(join(root, path), "utf8");
      cache.set(path, { tokens: tokenize(text, path), lines: text.split("\n") });
    } catch {
      cache.set(path, null);
    }
  }
  return cache.get(path) ?? null;
}

/**
 * Duplicates of code in `file` (relative to root) that overlap `changed`
 * line ranges (inclusive). `index` must be up to date for `file`.
 */
export function findDuplicates(
  root: string,
  file: string,
  changed: Array<[number, number]>,
  index: RepoIndex,
  opts: DuplicateOptions = {},
  table = lookupTable(index),
): Duplicate[] {
  const minTokens = opts.minTokens ?? 60;
  const minLines = opts.minLines ?? 6;
  const cache = new Map<string, { tokens: Token[]; lines: string[] } | null>();
  const self = readTokens(root, file, cache);
  if (!self || changed.length === 0) return [];
  const T = self.tokens;
  const isChanged = (line: number) => changed.some(([a, b]) => line >= a && line <= b);
  const hashes = kgramHashes(T, K);

  // Seeds grouped by (other file, diagonal offset).
  const seeds = new Map<string, { other: string; offset: number; positions: number[] }>();
  for (let i = 0; i < hashes.length; i++) {
    let touches = false;
    for (let j = i; j < i + K && !touches; j++) touches = isChanged(T[j]!.line);
    if (!touches) continue;
    const hits = table.get(hashes[i]!);
    // A fingerprint found in many places is boilerplate (getters, imports, config), not a reuse opportunity.
    if (!hits || hits.length > MAX_HITS) continue;
    for (const [other, pos] of hits) {
      if (other === file && Math.abs(pos - i) < K) continue;
      const key = `${other}\u0000${pos - i}`;
      const g = seeds.get(key);
      if (g) g.positions.push(i);
      else seeds.set(key, { other, offset: pos - i, positions: [i] });
    }
  }

  const found: Duplicate[] = [];
  for (const { other, offset, positions } of seeds.values()) {
    const o = readTokens(root, other, cache);
    if (!o) continue;
    const U = o.tokens;
    let coveredUntil = -1;
    for (const seed of positions.sort((a, b) => a - b)) {
      if (seed < coveredUntil) continue;
      let a = seed;
      let b = seed + offset;
      if (b < 0 || b + K > U.length || T[a]?.norm !== U[b]?.norm) continue;
      while (a > 0 && b > 0 && T[a - 1]!.norm === U[b - 1]!.norm) {
        a--;
        b--;
      }
      let endA = seed;
      let endB = seed + offset;
      while (endA < T.length && endB < U.length && T[endA]!.norm === U[endB]!.norm) {
        endA++;
        endB++;
      }
      coveredUntil = endA;
      // A match never starts with the end of the code before it ("});"), nor ends with the start of the next.
      while (a < endA && CLOSERS.has(T[a]!.raw)) {
        a++;
        b++;
      }
      while (endA > a && OPENERS.has(T[endA - 1]!.raw)) {
        endA--;
        endB--;
      }
      const len = endA - a;
      if (len < minTokens) continue;
      const startLine = T[a]!.line;
      const endLine = T[endA - 1]!.line;
      const otherStart = U[b]!.line;
      const otherEnd = U[endB - 1]!.line;
      if (endLine - startLine + 1 < minLines || otherEnd - otherStart + 1 < minLines) continue;
      if (other === file && !(endLine < otherStart || otherEnd < startLine)) continue;
      let overlapsChange = false;
      for (let l = startLine; l <= endLine && !overlapsChange; l++) overlapsChange = isChanged(l);
      if (!overlapsChange) continue;
      if (!substantial(T, a, endA)) continue;
      if (meaningfulLines(self.lines, startLine, endLine) < minLines) continue;
      let identical = true;
      for (let i = 0; i < len && identical; i++) identical = T[a + i]!.raw === U[b + i]!.raw;
      found.push({
        file,
        startLine,
        endLine,
        symbol: symbolAt(self.lines, startLine, endLine),
        other,
        otherStart,
        otherEnd,
        otherSymbol: symbolAt(o.lines, otherStart, otherEnd),
        identical,
        tokens: len,
      });
    }
  }

  // Keep the largest match per region of this file, and drop duplicate pairs.
  found.sort((x, y) => y.tokens - x.tokens);
  const kept: Duplicate[] = [];
  for (const d of found) {
    const same = kept.filter((k) => k.startLine <= d.endLine && d.startLine <= k.endLine);
    // At most two other places per region; never the same other place twice.
    if (same.length >= 2 || same.some((k) => k.other === d.other)) continue;
    kept.push(d);
  }
  return kept.sort((x, y) => x.startLine - y.startLine);
}
