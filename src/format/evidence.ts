/**
 * Replaces the body of a capsule's `## Evidence` section (or adds the section
 * before `## Sessions`, or at the end), leaving everything else untouched.
 */
export function replaceEvidence(text: string, lines: string[]): string {
  const src = text.split(/\r?\n/);
  const body = lines.length ? lines : ["- (no evidence yet)"];
  const start = src.findIndex((l) => /^##\s+Evidence\s*$/.test(l));
  if (start >= 0) {
    let end = src.findIndex((l, i) => i > start && /^##\s+/.test(l));
    if (end < 0) end = src.length;
    while (end > start + 1 && !src[end - 1]?.trim()) end--;
    return [...src.slice(0, start + 1), ...body, ...src.slice(end)].join("\n");
  }
  const sessions = src.findIndex((l) => /^##\s+Sessions\s*$/.test(l));
  const block = ["## Evidence", ...body, ""];
  if (sessions >= 0) return [...src.slice(0, sessions), ...block, ...src.slice(sessions)].join("\n");
  const trimmed = text.replace(/\s*$/, "");
  return `${trimmed}\n\n${block.join("\n")}`;
}
