/**
 * The independent reviewer's answer, read back in: findings with severity,
 * stored per diff (by hash) so a review of an older diff never counts for a
 * newer one. ShipPanda runs only the reviewer command the user configured.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cacheDir } from "../gate/repoIndex.js";
import { redact } from "../util/redact.js";
import { reviewDiff } from "./review.js";

export type Severity = "high" | "medium" | "low";

export interface ReviewFinding {
  severity: Severity;
  file: string | null;
  line: number | null;
  message: string;
}

export interface StoredReview {
  diffHash: string;
  at: string;
  command: string;
  findings: ReviewFinding[];
}

const SEVERITY: Record<string, Severity> = { high: "high", critical: "high", blocker: "high", medium: "medium", major: "medium", low: "low", minor: "low" };

/** Reads `- [high] path:line: problem → fix` lines; anything else in the answer is ignored. */
export function parseReview(text: string): ReviewFinding[] {
  const out: ReviewFinding[] = [];
  for (const raw of text.split("\n")) {
    const m = /^\s*(?:[-*]|\d+\.)?\s*(?:\*\*)?\[?\s*(critical|blocker|high|major|medium|minor|low)\s*\]?(?:\*\*)?\s*[:\-–—]?\s*(.+)$/i.exec(raw);
    if (!m) continue;
    const rest = m[2]!.trim();
    const loc = /^`?([\w./@-]+\.[\w]+)(?::(\d+)(?:-\d+)?)?`?\s*[:\-–—]\s*(.+)$/.exec(rest);
    out.push({
      severity: SEVERITY[m[1]!.toLowerCase()]!,
      file: loc ? loc[1]! : null,
      line: loc?.[2] ? Number(loc[2]) : null,
      message: redact(loc ? loc[3]! : rest)
        .replace(/\s+/g, " ")
        .slice(0, 300),
    });
  }
  return out;
}

/** Hash of the reviewable diff (lockfiles and capsules left out), and its size in changed lines. */
export function diffState(root: string, base: string): { hash: string; changedLines: number } {
  const { diff } = reviewDiff(root, base, Number.MAX_SAFE_INTEGER);
  const changedLines = diff.split("\n").filter((l) => /^[+-](?![+-]{2})/.test(l)).length;
  return { hash: createHash("sha256").update(diff).digest("hex").slice(0, 16), changedLines };
}

const reviewPath = (root: string) => join(cacheDir(root), "review.json");

export function storeReview(root: string, r: StoredReview): void {
  mkdirSync(cacheDir(root), { recursive: true });
  writeFileSync(reviewPath(root), JSON.stringify(r, null, 2));
}

/** The stored review, and whether it is for the current diff. */
export function storedReview(root: string, hash: string): { review: StoredReview; current: boolean } | null {
  try {
    const review = JSON.parse(readFileSync(reviewPath(root), "utf8")) as StoredReview;
    if (!Array.isArray(review.findings)) return null;
    return { review, current: review.diffHash === hash };
  } catch {
    return null;
  }
}

/** Runs the reviewer command with the brief on its input; output is shown live and returned. */
export function runReviewer(command: string, brief: string, cwd: string, echo: boolean): Promise<{ code: number | null; output: string }> {
  return new Promise((done) => {
    const child = spawn(command, { shell: true, cwd, stdio: ["pipe", "pipe", "inherit"] });
    let output = "";
    child.stdout.on("data", (d: Buffer) => {
      output += d;
      if (echo) process.stdout.write(d);
    });
    child.on("error", () => done({ code: null, output }));
    child.on("close", (code) => done({ code, output }));
    child.stdin.end(brief);
  });
}

/** Same, blocking, for hooks; gives up after `timeoutMs`. */
export function runReviewerSync(command: string, brief: string, cwd: string, timeoutMs: number): { code: number | null; output: string } {
  const r = spawnSync(command, {
    shell: true,
    cwd,
    input: brief,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["pipe", "pipe", "ignore"],
  });
  return { code: r.status, output: r.stdout ?? "" };
}

const ICON: Record<Severity, string> = { high: "❌", medium: "⚠️", low: "⚠️" };
const where = (f: ReviewFinding) => (f.file ? `${f.file}${f.line ? `:${f.line}` : ""} ` : "");

/** Capsule Evidence lines for the review of the current diff. */
export function reviewEvidence(stored: { review: StoredReview; current: boolean } | null): string[] {
  if (!stored?.current) return [];
  const fs = stored.review.findings.filter((f) => f.severity !== "low");
  if (fs.length === 0) return ["- review ✅ the independent review found nothing to fix in this diff"];
  return fs.slice(0, 5).map((f) => `- review ${ICON[f.severity]} [${f.severity}] ${where(f)}${f.message.slice(0, 120)}`);
}

export function reviewLine(f: ReviewFinding): string {
  return `[${f.severity}] ${where(f)}${f.message}`;
}

/** Evidence lines for the review on record, if it covers the current diff. */
export function currentReviewEvidence(root: string, base: string): string[] {
  try {
    return reviewEvidence(storedReview(root, diffState(root, base).hash));
  } catch {
    return [];
  }
}
