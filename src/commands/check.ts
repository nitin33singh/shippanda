import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { projectInfo } from "../project/project.js";
import { changedFiles, defaultBase } from "../gate/changes.js";
import { runGate } from "../gate/gate.js";
import { renderGate } from "../gate/render.js";

export async function cmdCheck(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      base: { type: "string" },
      json: { type: "boolean" },
      "warn-only": { type: "boolean" },
      "no-tools": { type: "boolean" },
    },
  });
  const project = projectInfo(process.cwd());
  for (const e of project.configErrors) process.stderr.write(`.shippanda.json: ${e}\n`);
  const base = values.base ?? defaultBase(project.root);
  const files = positionals.length ? positionals.map((f) => relative(project.root, resolve(process.cwd(), f))) : changedFiles(project.root, base);
  const result = await runGate({
    root: project.root,
    files,
    base,
    config: { ...project.config.gate, ...(values["warn-only"] ? { warnOnly: true } : {}) },
    ignored: project.ignored,
    noTools: values["no-tools"] ?? false,
  });
  const shortBase = /^[0-9a-f]{40}$/.test(base) ? base.slice(0, 7) : base;
  process.stdout.write(values.json ? `${JSON.stringify(result, null, 2)}\n` : renderGate(result, { base: shortBase }));
  if (result.findings.some((f) => f.level === "fail")) process.exitCode = 1;
}
