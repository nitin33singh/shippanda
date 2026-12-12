import { replaceSection } from "../memory/capsuleFile.js";

/**
 * Replaces the body of a capsule's `## Evidence` section (or adds the section
 * before `## Sessions`, or at the end), leaving everything else untouched.
 */
export function replaceEvidence(text: string, lines: string[]): string {
  return replaceSection(text, "Evidence", lines.length ? lines : ["- (no evidence yet)"], "Sessions");
}
