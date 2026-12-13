import { writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { branchSessions, loadSessions, verifyProject } from "../verify/sessions.js";
import { type ProjectInfo, projectInfo } from "../project/project.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { branchSlug, defaultCapsulePath, findCapsule, headCommit, newCapsule } from "../memory/capsuleFile.js";
import { applyCandidates, compileContext, contextLines, taskText } from "../memory/compile.js";
import { loadCapsule } from "../memory/load.js";
import { findSpec, importCriteria } from "../memory/specs.js";
import { saveCapsule } from "../memory/save.js";
import { onSkip, fullGateEvidence } from "./shared.js";

/** Adds the branch's spec criteria (Spec Kit, OpenSpec, Kiro) to the capsule. Returns whether a spec was found. */
function importSpecInto(project: ProjectInfo, path: string, from: string | undefined, quiet: boolean): boolean {
  const spec = findSpec(project.root, project.branch, from ? relative(project.root, resolve(from)) : undefined);
  if (!spec) {
    if (!quiet) process.stderr.write("No spec found for this branch (specs/, openspec/changes/ or .kiro/specs/). Point to one with --from <file>.\n");
    return false;
  }
  const full = join(project.root, path);
  const r = importCriteria(readFileSync(full, "utf8"), spec);
  writeFileSync(full, r.text);
  process.stdout.write(`Imported ${r.added} acceptance criteria from ${spec.files.join(", ")} (${spec.kind}).\n`);
  return true;
}

/** Finds reuse candidates for the task and writes them into the capsule's Context. */
function compileInto(project: ProjectInfo, path: string | null, task: string, opts: { max?: string; dryRun?: boolean }) {
  const max = Number(opts.max ?? 8);
  const c = compileContext(project.root, task, { max: Number.isInteger(max) && max > 0 ? max : 8, ignored: project.ignored });
  if (c.terms.length === 0) {
    process.stdout.write('No task words to search for yet. Fill in the task or Intent, or pass --task "…".\n');
    return;
  }
  const lines = contextLines(c);
  const shown =
    c.terms
      .slice(0, 10)
      .map((t) => `"${t}"`)
      .join(", ") + (c.terms.length > 10 ? `, +${c.terms.length - 10} more` : "");
  process.stdout.write(`Searched ${c.filesScanned} file(s) for ${shown}${c.complete ? "" : " (stopped early: large repo)"}.\n`);
  if (lines.length === 0) process.stdout.write("No existing code or installed library matches the task.\n");
  else process.stdout.write(`Reuse candidates:\n${lines.map((l) => `  ${l.slice(2)}`).join("\n")}\n`);
  if (opts.dryRun || !path) return;
  const full = join(project.root, path);
  writeFileSync(full, applyCandidates(readFileSync(full, "utf8"), lines));
  if (lines.length) process.stdout.write(`Written to the Context of ${path}; a new session loads them with the task.\n`);
}

/** A new capsule for this branch: the task, the branch's spec criteria, and reuse candidates. */
export async function createCapsule(project: ProjectInfo, task: string | undefined, opts: { from?: string; max?: string } = {}): Promise<string> {
  const path = defaultCapsulePath(project.branch);
  mkdirSync(dirname(join(project.root, path)), { recursive: true });
  await writeFile(
    join(project.root, path),
    newCapsule({
      id: branchSlug(project.branch ?? "main"),
      task: task ?? project.branch ?? "task",
      branch: project.branch,
      base: headCommit(project.root),
    }),
  );
  importSpecInto(project, path, opts.from, true);
  const text = readFileSync(join(project.root, path), "utf8");
  if (task || taskText(text).includes("\n")) compileInto(project, path, task ?? taskText(text), { max: opts.max });
  return path;
}

export async function cmdCapsule(args: string[]) {
  const [sub = "show", ...rest] = args;
  const { values } = parseArgs({
    args: rest,
    options: {
      task: { type: "string" },
      dir: { type: "string" },
      since: { type: "string" },
      max: { type: "string" },
      "dry-run": { type: "boolean" },
      from: { type: "string" },
    },
  });
  const project = projectInfo(process.cwd());
  for (const e of project.configErrors) process.stderr.write(`.shippanda.json: ${e}\n`);
  const found = findCapsule(project.root, project.branch);
  if (sub === "path") {
    process.stdout.write(`${found ?? defaultCapsulePath(project.branch)}\n`);
    return;
  }
  if (sub === "new") {
    if (found) {
      process.stderr.write(`This branch already has a capsule: ${found}\n`);
      process.exitCode = 1;
      return;
    }
    const path = await createCapsule(project, values.task, { from: values.from, max: values.max });
    process.stdout.write(`Created ${path}. Fill in Intent and Next, or let your agent do it.\n`);
    return;
  }
  if (sub === "import") {
    if (!found) {
      process.stderr.write("No capsule for this branch yet. Create one with: shippanda capsule new (it imports the spec too)\n");
      process.exitCode = 1;
      return;
    }
    if (!importSpecInto(project, found, values.from, false)) process.exitCode = 1;
    return;
  }
  if (sub === "compile" && (found || (values.task && values["dry-run"]))) {
    const text = found ? readFileSync(join(project.root, found), "utf8") : "";
    compileInto(project, found, values.task ?? taskText(text), { max: values.max, dryRun: values["dry-run"] || !found });
    return;
  }
  if (!found) {
    process.stderr.write('No capsule for this branch yet. Create one with: shippanda capsule new --task "…"\n');
    process.exitCode = 1;
    return;
  }
  if (sub === "save") {
    const since = values.since ?? new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
    const sessions = branchSessions(await loadSessions({ dir: values.dir, since, onSkip }), project);
    const r = saveCapsule(project, found, sessions, sessions.length ? verifyProject(sessions, project) : null, await fullGateEvidence(project));
    process.stdout.write(`Saved ${r.path}: ${r.refs} file outline(s), ${r.evidence} evidence item(s), from ${sessions.length} session(s).\n`);
    return;
  }
  if (sub !== "show") {
    process.stderr.write(`Unknown: shippanda capsule ${sub}. Use: show | new | import | compile | save | path\n`);
    process.exitCode = 2;
    return;
  }
  const loaded = loadCapsule(project.root, found);
  if (!loaded) return;
  process.stdout.write(`${loaded.text}\n\n`);
  process.stdout.write(
    `(${found}: about ${loaded.tokens} tokens to load · ${loaded.refs} reference(s), ${loaded.changed} changed, ${loaded.missing} missing)\n`,
  );
}
