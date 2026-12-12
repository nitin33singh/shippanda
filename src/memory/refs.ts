/**
 * Capsule context references: content hashes (SPEC §3.2) and compact file
 * outlines, so a restored session knows where things are without re-reading
 * whole files, and is told when a file changed since the capsule was saved.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Ref } from "../format/capsule.js";
import { declarations } from "../gate/symbols.js";

/** Line endings → \n, trailing whitespace trimmed on each line (SPEC §3.2). */
export const normalize = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .join("\n");

export const hash8 = (text: string) => createHash("sha256").update(normalize(text)).digest("hex").slice(0, 8);

function read(root: string, path: string): string[] | null {
  try {
    return readFileSync(join(root, path), "utf8").replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  } catch {
    return null;
  }
}

const MAX_NAMES = 10;

/** `ref <path>@<hash8> — <outline>` for a whole file, or null if it can't be read. */
export function fileRef(root: string, path: string): string | null {
  const lines = read(root, path);
  if (!lines) return null;
  const decls = declarations(lines);
  const names: string[] = [];
  for (const d of decls) {
    const n = d.kind === "class" ? d.name : `${d.name}()`;
    if (!names.includes(n)) names.push(n);
  }
  const shown = names.slice(0, MAX_NAMES).join(", ");
  const more = names.length > MAX_NAMES ? `, +${names.length - MAX_NAMES} more` : "";
  const outline = names.length ? `${shown}${more} (${lines.length} lines)` : `${lines.length} lines`;
  return `ref ${path}@${hash8(lines.join("\n"))} — ${outline}`;
}

export type RefState = "current" | "changed" | "missing";

/** Recomputes a reference's hash: by line range, by symbol (declaration to the next one), or whole file. */
export function refState(root: string, ref: Pick<Ref, "path" | "symbol" | "lines" | "hash">): RefState {
  const lines = read(root, ref.path);
  if (!lines) return "missing";
  let slice: string[];
  if (ref.lines) {
    const [a, b] = ref.lines;
    if (a < 1 || b > lines.length || a > b) return "changed";
    slice = lines.slice(a - 1, b);
  } else if (ref.symbol) {
    const decls = declarations(lines);
    const i = decls.findIndex((d) => d.name === ref.symbol);
    if (i < 0) return "missing";
    const end = decls[i + 1] ? decls[i + 1]!.line - 1 : lines.length;
    slice = lines.slice(decls[i]!.line - 1, end);
  } else slice = lines;
  return hash8(slice.join("\n")) === ref.hash.toLowerCase() ? "current" : "changed";
}
