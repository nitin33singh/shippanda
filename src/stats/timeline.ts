import type { Session } from "../session/types.js";
import { CHECK_CLASSES, classifyCommand, isPartialTestRun } from "../verify/commands.js";
import { redact } from "../util/redact.js";
import { fmtTokens } from "./render.js";

const time = (t: string | null) => (t ? t.slice(11, 19) : "--:--:--");
const short = (s: string, n: number) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};
const rel = (f: string, cwd: string | null) => (cwd && f.startsWith(cwd + "/") ? f.slice(cwd.length + 1) : f);

/** Edits vs. checks in order: shows whether checks ran after the last edit. */
export function renderTimeline(s: Session, opts: { all?: boolean } = {}): string {
  const lastEdit = s.events.map((e) => e.kind).lastIndexOf("edit");
  const out: string[] = [
    `Session ${s.id.slice(0, 8)} · ${s.cwd ?? "?"}${s.branch ? ` @ ${s.branch}` : ""} · ${s.calls.length} API calls` +
      (s.costUSD !== null ? ` · $${s.costUSD.toFixed(2)}` : ""),
    "",
  ];
  let hidden = 0;
  s.events.forEach((e, i) => {
    const ctx = s.calls[Math.max(0, e.call - 1)]?.context ?? 0;
    const prefix = `${time(e.t)}  ${fmtTokens(ctx).padStart(5)}  `;
    if (e.kind === "edit") {
      const what = e.via === "shell" ? "(via shell command)" : e.files.map((f) => rel(f, s.cwd)).join(", ");
      out.push(`${prefix}✎ edit     ${what}${i === lastEdit ? "   ← last edit" : ""}`);
    } else if (e.kind === "command") {
      const cls = classifyCommand(e.cmd);
      if (CHECK_CLASSES.has(cls)) {
        const status = e.exit === 0 ? "✓" : e.exit === null ? "?" : "✗";
        const partial = cls === "test" && isPartialTestRun(e.cmd) ? " (partial)" : "";
        const stale = i < lastEdit ? "  · stale (edited after)" : "";
        out.push(`${prefix}${status} ${cls.padEnd(9)}${short(redact(e.cmd), 70)}${partial}${stale}`);
      } else if (opts.all) out.push(`${prefix}· ${cls.padEnd(9)}${short(redact(e.cmd), 70)}`);
      else hidden++;
    } else if (opts.all) {
      out.push(`${prefix}· ${(e.kind === "read" ? "read" : e.name).padEnd(9)}${e.kind === "read" ? e.files.map((f) => rel(f, s.cwd)).join(", ") : ""}`);
    } else hidden++;
  });
  if (s.events.length === 0) out.push("(no tool activity)");
  if (hidden) out.push("", `${hidden} reads/other commands hidden; use --all to show them.`);
  out.push("", "Columns: time · context tokens carried at that point · event");
  return out.join("\n") + "\n";
}
