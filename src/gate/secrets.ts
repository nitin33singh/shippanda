/**
 * Built-in secret detection on changed lines. Specific key formats fail the
 * gate; generic "password = '…'" assignments only warn, since they are often
 * test values. Findings never include the secret itself.
 */

export interface SecretHit {
  line: number;
  rule: string;
  label: string;
  preview: string;
  certain: boolean;
}

const RULES: Array<{ rule: string; label: string; rx: RegExp }> = [
  { rule: "private-key", label: "private key", rx: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/ },
  { rule: "aws-access-key", label: "AWS access key", rx: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { rule: "github-token", label: "GitHub token", rx: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/ },
  { rule: "gitlab-token", label: "GitLab token", rx: /\bglpat-[A-Za-z0-9_-]{20,}\b/ },
  { rule: "slack-token", label: "Slack token", rx: /\bxox[abposr]-[A-Za-z0-9-]{10,}/ },
  { rule: "anthropic-key", label: "Anthropic API key", rx: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { rule: "openai-key", label: "OpenAI API key", rx: /\bsk-(?!ant-)(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/ },
  { rule: "stripe-key", label: "Stripe live key", rx: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/ },
  { rule: "google-api-key", label: "Google API key", rx: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { rule: "npm-token", label: "npm token", rx: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { rule: "url-credentials", label: "password in a URL", rx: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"]+:[^\s:/@'"]{6,}@[^\s'"]+/i },
];

const GENERIC = /\b(?:password|passwd|pwd|secret|api[_-]?key|apikey|access[_-]?token|auth[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*["']([^"'\s]{8,})["']/i;
const PLACEHOLDER =
  /example|sample|dummy|changeme|change_me|placeholder|your[_-]|xxx|\*\*\*|<|\$\{|\{\{|process\.env|getenv|environ|test|fake|mock|redacted|secret123|password123/i;

function entropy(s: string): number {
  const freq = new Map<string, number>();
  for (const c of s) freq.set(c, (freq.get(c) ?? 0) + 1);
  let e = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    e -= p * Math.log2(p);
  }
  return e;
}

const mask = (s: string) => (s.length <= 8 ? "…" : `${s.slice(0, 4)}…`);

/** Secrets on the given 1-based lines of `text`. */
export function findSecrets(text: string, lines: Iterable<number>): SecretHit[] {
  const all = text.split("\n");
  const out: SecretHit[] = [];
  for (const n of lines) {
    const l = all[n - 1];
    if (!l || l.length > 2000) continue;
    let hit = false;
    for (const r of RULES) {
      const m = r.rx.exec(l);
      if (!m) continue;
      if (r.rule === "url-credentials" && PLACEHOLDER.test(m[0])) continue;
      out.push({ line: n, rule: r.rule, label: r.label, preview: mask(m[0]), certain: true });
      hit = true;
      break;
    }
    if (hit) continue;
    const g = GENERIC.exec(l);
    if (g?.[1] && !PLACEHOLDER.test(g[1]) && entropy(g[1]) >= 3) {
      out.push({ line: n, rule: "hardcoded-secret", label: "hard-coded secret", preview: mask(g[1]), certain: false });
    }
  }
  return out;
}
