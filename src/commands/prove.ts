import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { projectInfo } from "../project/project.js";
import { proofLine, proveRegression } from "../verify/regression.js";
import { readFileSync, writeFileSync } from "node:fs";
import { defaultBase } from "../gate/changes.js";
import { findCapsule, replaceSection, sectionLines } from "../memory/capsuleFile.js";

export async function cmdProve(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      name: { type: "string" },
      base: { type: "string" },
      cmd: { type: "string" },
      criterion: { type: "string" },
      timeout: { type: "string" },
      json: { type: "boolean" },
    },
  });
  const project = projectInfo(process.cwd());
  const file = positionals[0];
  if (!file) {
    process.stderr.write('Usage: shippanda prove <test-file> [--name "<test name>"] [--base <ref>] [--cmd "<command with {file}>"]\n');
    process.exitCode = 2;
    return;
  }
  const base = values.base ?? defaultBase(project.root);
  const minutes = Number(values.timeout ?? 10);
  if (!values.json) process.stderr.write(`Running ${file} on the code before the task (${base.slice(0, 9)}) and now…\n`);
  const p = await proveRegression(project.root, {
    test: relative(project.root, resolve(file)),
    name: values.name ?? null,
    base,
    command: values.cmd ?? null,
    timeoutMs: (Number.isFinite(minutes) && minutes > 0 ? minutes : 10) * 60_000,
  });
  const found = findCapsule(project.root, project.branch);
  if (found) {
    const full = join(project.root, found);
    const line = proofLine(p, values.criterion ?? "regression");
    const subject = line.split(" ").slice(0, 2).join(" ");
    const kept = sectionLines(readFileSync(full, "utf8"), "Evidence").filter(
      (l) => !(l.startsWith(`${subject} `) && l.includes(` ${p.test}`)) && !/^-\s+\(.*\)$/.test(l.trim()),
    );
    writeFileSync(full, replaceSection(readFileSync(full, "utf8"), "Evidence", [...kept, line]));
  }
  if (values.json) process.stdout.write(`${JSON.stringify(p, null, 2)}\n`);
  else {
    const sym = p.status === "proven" ? "✅ Proven" : p.status === "not-proven" ? "❌ Not proven" : "⚠️ Unverified";
    process.stdout.write(`${sym}: ${p.test}${p.name ? ` "${p.name}"` : ""}\n  ${p.detail}\n  command: ${p.command || "(none)"}\n`);
    if (found) process.stdout.write(`Evidence written to ${found}\n`);
  }
  if (p.status !== "proven") process.exitCode = 1;
}
