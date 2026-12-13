import type { CheckClass } from "./scripts.js";

/** A check the agent says passed, taken from its final message. */
export interface CheckClaim {
  check: CheckClass;
  /** The sentence the claim came from, trimmed. */
  text: string;
}

const PATTERNS: Array<[CheckClass, RegExp]> = [
  [
    "test",
    /\b(?:all\s+(?:the\s+)?)?(?:\d+\s+)?(?:unit\s+|integration\s+|e2e\s+)?(?:tests?|specs?|test suite)\s+(?:now\s+|all\s+|still\s+)?(?:pass(?:es|ed|ing)?|are passing|is passing|(?:are|is) green|succeed(?:s|ed)?)\b|\b\d+\s*(?:\/\s*\d+\s*)?(?:tests?\s+)?passed\b|\btests? (?:are|is) all green\b/i,
  ],
  [
    "typecheck",
    /\b(?:type[- ]?check(?:s|ing)?|tsc|mypy|pyright|phpstan|types)\s+(?:now\s+|still\s+)?(?:pass(?:es|ed)?|(?:is\s+)?clean|succeed(?:s|ed)?|ok)\b|\bno (?:type|TS|typescript) errors\b|\bcompiles? without (?:type )?errors\b/i,
  ],
  [
    "lint",
    /\b(?:lint(?:ing|er)?|eslint|ruff|linters?)\s+(?:now\s+|still\s+)?(?:pass(?:es|ed)?|(?:is\s+)?clean|succeed(?:s|ed)?|ok)\b|\bno lint(?:ing)? (?:errors|warnings|issues)\b/i,
  ],
  [
    "build",
    /\b(?:the\s+)?build\s+(?:now\s+|still\s+)?(?:pass(?:es|ed)?|succeed(?:s|ed)?|works|is green|is clean)\b|\bbuilds?\s+(?:successfully|cleanly|fine)\b/i,
  ],
];

const NEGATION =
  /\b(?:not|never|no longer|except|unable|cannot|without running|unverified|if you|once you|after you|to make|to get|make sure|ensure|verify that|check that|should now|will)\b|n't\b/i;
/** Some failures reported in the same sentence ("41 passed, 1 failed"). */
const SOME_FAILED = /\b[1-9]\d* (?:tests? )?(?:fail(?:ed|ing|ures?)?|errors?)\b/i;

function sentences(text: string): string[] {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[\s*>#-]+|\*\*/g, "").trim())
    .filter(Boolean);
}

/** Extracts positive "X passes" claims; skips negated, conditional or future-tense sentences. */
/** `skip` drops sentences that aren't about this repo (e.g. they name another one). */
export function extractClaims(text: string, skip?: (sentence: string) => boolean): CheckClaim[] {
  const out: CheckClaim[] = [];
  const seen = new Set<CheckClass>();
  for (const s of sentences(text)) {
    if (skip?.(s)) continue;
    for (const [check, rx] of PATTERNS) {
      if (seen.has(check) || !rx.test(s) || NEGATION.test(s) || SOME_FAILED.test(s)) continue;
      seen.add(check);
      out.push({ check, text: s.length > 140 ? `${s.slice(0, 139)}…` : s });
    }
  }
  return out;
}
