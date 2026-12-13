import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { lintCapsule } from "../format/lint.js";

export async function cmdLint(files: string[]) {
  if (files.length === 0) {
    try {
      files = (await readdir(".capsule")).filter((f) => f.endsWith(".capsule.md")).map((f) => join(".capsule", f));
    } catch {
      /* no .capsule folder */
    }
    if (files.length === 0) {
      process.stderr.write("No capsule files found (looked in .capsule/*.capsule.md).\n");
      process.exitCode = 1;
      return;
    }
  }
  let errors = 0;
  for (const f of files) {
    const diags = lintCapsule(await readFile(f, "utf8"));
    for (const d of diags) {
      if (d.severity === "error") errors++;
      process.stdout.write(`${f}:${d.line}  ${d.severity === "error" ? "error  " : "warning"}  ${d.message}\n`);
    }
    if (diags.length === 0) process.stdout.write(`${f}  ok\n`);
  }
  if (errors) process.exitCode = 1;
}
