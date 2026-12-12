import { readFileSync } from "node:fs";
import { Ajv } from "ajv";
import { KNOWN_SECTIONS, estimateLoadTokens, parseCapsule } from "./capsule.js";

export interface Diagnostic {
  severity: "error" | "warning";
  line: number;
  message: string;
}

const schema = JSON.parse(readFileSync(new URL("../../schema/capsule-1.json", import.meta.url), "utf8"));
const validate = new Ajv({ allErrors: true }).compile(schema);

const DEFAULT_BUDGET = 800;

export function lintCapsule(text: string): Diagnostic[] {
  const cap = parseCapsule(text);
  const d: Diagnostic[] = [];
  const err = (line: number, message: string) => d.push({ severity: "error", line, message });
  const warn = (line: number, message: string) => d.push({ severity: "warning", line, message });

  if (cap.frontMatterError) err(1, cap.frontMatterError);
  else if (cap.frontMatter && !validate(cap.frontMatter)) {
    for (const e of validate.errors ?? []) {
      const where = e.instancePath ? e.instancePath.slice(1) : "front matter";
      err(1, `${where}: ${e.message}${e.params && "allowedValues" in e.params ? ` (${(e.params.allowedValues as unknown[]).join(", ")})` : ""}`);
    }
  }

  const names = cap.sections.map((s) => s.name);
  if (!names.includes("Intent")) err(1, 'missing required section "## Intent"');
  const seen = new Set<string>();
  for (const s of cap.sections) {
    if (!(KNOWN_SECTIONS as readonly string[]).includes(s.name)) warn(s.line, `unknown section "## ${s.name}"`);
    if (seen.has(s.name)) err(s.line, `duplicate section "## ${s.name}"`);
    seen.add(s.name);
  }
  const intent = cap.sections.find((s) => s.name === "Intent");
  if (intent && cap.criteria.length === 0) warn(intent.line, "no acceptance criteria (- [AC1] …); verification will have nothing to check");

  const dupes = (ids: Array<{ id: string; line: number }>, what: string) => {
    const s = new Set<string>();
    for (const x of ids) {
      if (s.has(x.id)) err(x.line, `duplicate ${what} id "${x.id}"`);
      s.add(x.id);
    }
  };
  dupes(cap.criteria, "criterion");
  dupes(cap.decisions, "decision");

  for (const u of cap.unknownContext) {
    warn(u.line, 'context item is not a "ref", "dep" or "cmd" line; it will be loaded as plain text and never hash-checked');
  }
  for (const s of cap.sections.filter((x) => x.name === "Evidence")) {
    for (const b of s.body) {
      if (b.text.startsWith("-") && !/^-\s+\(no evidence yet\)\s*$/.test(b.text) && !cap.evidence.some((e) => e.line === b.line)) {
        warn(b.line, "evidence item has no status (✅ ⚠️ ❌ 🔍)");
      }
    }
  }
  for (const s of cap.sections.filter((x) => x.name === "Decisions")) {
    for (const b of s.body) {
      if (b.text.startsWith("-") && !cap.decisions.some((x) => x.line === b.line)) {
        warn(b.line, 'decision should start with an id, e.g. "- D3 …"');
      }
    }
  }

  const budget = typeof cap.frontMatter?.budget === "number" ? cap.frontMatter.budget : DEFAULT_BUDGET;
  const est = estimateLoadTokens(text, cap);
  if (est > budget) warn(1, `estimated load size ~${est} tokens exceeds budget ${budget}; \`load\` will have to summarize`);

  return d.sort((a, b) => a.line - b.line);
}
