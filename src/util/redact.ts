/** Best-effort redaction for anything we print or write from agent logs. */
const PATTERNS: Array<[RegExp, string]> = [
  [/\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASS|PWD|AUTH)[A-Z0-9_]*)=("[^"]*"|'[^']*'|\S+)/g, "$1=***"],
  [/\b(sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g, "***"],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1***"],
  [/(:\/\/[^:\s/]+:)[^@\s]+@/g, "$1***@"],
];

export function redact(s: string): string {
  return PATTERNS.reduce((acc, [rx, rep]) => acc.replace(rx, rep), s);
}
