/**
 * Reads the project's task definitions so `make ci`, `just test`, `composer test`
 * etc. resolve to the commands they run. Keys are `<runner>:<name>`; package.json
 * scripts are also stored under their bare name.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { Scripts } from "../project/project.js";

function read(root: string, ...names: string[]): string | null {
  for (const n of names) {
    try {
      return readFileSync(join(root, n), "utf8");
    } catch {
      /* try the next name */
    }
  }
  return null;
}

const json = (text: string | null): any => {
  if (!text) return null;
  try {
    // Tolerate JSONC (deno.jsonc): strip comments outside strings, then trailing commas.
    return JSON.parse(text);
  } catch {
    try {
      const stripped = text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str) => str ?? "");
      return JSON.parse(stripped.replace(/,(\s*[}\]])/g, "$1"));
    } catch {
      return null;
    }
  }
};

function packageScripts(root: string, out: Scripts) {
  const s = json(read(root, "package.json"))?.scripts;
  if (s && typeof s === "object") {
    for (const [k, v] of Object.entries(s)) {
      if (typeof v !== "string") continue;
      out[k] = v;
      out[`npm:${k}`] = v;
    }
  }
}

/** Makefile: a target's recipe lines, plus `make <dep>` for each prerequisite. */
export function parseMakefile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.replace(/\\\n/g, " ").split("\n");
  let current: string[] = [];
  for (const line of lines) {
    const target = /^([\w.-]+(?:\s+[\w.-]+)*)\s*:(?![=:])\s*([^;#]*)/.exec(line);
    if (target && !line.startsWith("\t")) {
      const names = (target[1] ?? "").split(/\s+/).filter((n) => !n.startsWith("."));
      const deps = (target[2] ?? "").trim().split(/\s+/).filter(Boolean);
      current = names;
      for (const n of names) out[n] = deps.map((d) => `make ${d}`).join("\n");
      continue;
    }
    if (line.startsWith("\t") && current.length) {
      const cmd = line
        .trim()
        .replace(/^[@+-]+/, "")
        .replace(/\$\(MAKE\)|\$\{MAKE\}/g, "make");
      for (const n of current) out[n] = out[n] ? `${out[n]}\n${cmd}` : cmd;
      continue;
    }
    if (line.trim() && !line.startsWith("#") && !line.startsWith(" ")) current = [];
  }
  return out;
}

/** justfile: `name args: deps` followed by indented recipe lines. */
export function parseJustfile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let current: string | null = null;
  for (const line of text.split("\n")) {
    const head = /^@?([\w-]+)(?:\s+[^:=]*)?:(?!=)\s*(.*)$/.exec(line);
    if (head && !/^\s/.test(line)) {
      current = head[1] ?? null;
      const deps = (head[2] ?? "").replace(/#.*$/, "").trim().split(/\s+/).filter(Boolean);
      if (current) out[current] = deps.map((d) => `just ${d.replace(/[()'"]/g, "")}`).join("\n");
      continue;
    }
    if (/^\s+\S/.test(line) && current) {
      const cmd = line.trim().replace(/^[@-]+/, "");
      if (!cmd.startsWith("#")) out[current] = out[current] ? `${out[current]}\n${cmd}` : cmd;
      continue;
    }
    if (line.trim()) current = null;
  }
  return out;
}

/** Taskfile.yml: `tasks.<name>.cmds` (strings, `{cmd}` or `{task}`) and `deps`. */
export function parseTaskfile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let doc: any;
  try {
    doc = parseYaml(text);
  } catch {
    return out;
  }
  for (const [name, t] of Object.entries<any>(doc?.tasks ?? {})) {
    const items: string[] = [];
    const add = (c: any) => {
      if (typeof c === "string") items.push(c);
      else if (typeof c?.cmd === "string") items.push(c.cmd);
      else if (typeof c?.task === "string") items.push(`task ${c.task}`);
    };
    if (typeof t === "string") items.push(t);
    else if (Array.isArray(t)) t.forEach(add);
    else {
      for (const d of Array.isArray(t?.deps) ? t.deps : []) add(typeof d === "string" ? { task: d } : d);
      for (const c of Array.isArray(t?.cmds) ? t.cmds : []) add(c);
    }
    out[name] = items.join("\n");
  }
  return out;
}

function composerScripts(root: string, out: Scripts) {
  const s = json(read(root, "composer.json"))?.scripts;
  for (const [k, v] of Object.entries<any>(s && typeof s === "object" ? s : {})) {
    const items = (Array.isArray(v) ? v : [v]).filter((x) => typeof x === "string");
    out[`composer:${k}`] = items
      .map((x: string) => (x.startsWith("@php ") ? `php ${x.slice(5)}` : x.startsWith("@") ? `composer ${x.slice(1)}` : x))
      .join("\n");
  }
}

function denoTasks(root: string, out: Scripts) {
  const t = json(read(root, "deno.json", "deno.jsonc"))?.tasks;
  for (const [k, v] of Object.entries<any>(t && typeof t === "object" ? t : {})) {
    const cmd = typeof v === "string" ? v : typeof v?.command === "string" ? v.command : null;
    if (cmd) out[`deno:${k}`] = cmd;
  }
}

/** pyproject.toml `[tool.pdm.scripts]`, `[tool.poe.tasks]`, `[tool.hatch.envs.default.scripts]`: simple `name = "cmd"` entries. */
export function parsePyprojectTasks(text: string): Scripts {
  const out: Scripts = {};
  const sections: Record<string, string> = {
    "tool.pdm.scripts": "pdm",
    "tool.poe.tasks": "poe",
    "tool.hatch.envs.default.scripts": "hatch",
  };
  let runner: string | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const sec = /^\[([^\]]+)\]$/.exec(line);
    if (sec) {
      runner = sections[sec[1] ?? ""] ?? null;
      continue;
    }
    if (!runner) continue;
    const kv = /^([\w.-]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|'([^']*)'|\[(.*)\])/.exec(line);
    if (!kv?.[1]) continue;
    const list = kv[4]?.match(/"((?:\\.|[^"\\])*)"|'([^']*)'/g)?.map((x) => x.slice(1, -1));
    const value = kv[2] ?? kv[3] ?? list?.join("\n");
    if (value) out[`${runner}:${kv[1]}`] = value;
  }
  return out;
}

export function readTasks(root: string): Scripts {
  const out: Scripts = {};
  packageScripts(root, out);
  const make = read(root, "GNUmakefile", "makefile", "Makefile");
  if (make) for (const [k, v] of Object.entries(parseMakefile(make))) out[`make:${k}`] = v;
  const just = read(root, "justfile", "Justfile", ".justfile");
  if (just) for (const [k, v] of Object.entries(parseJustfile(just))) out[`just:${k}`] = v;
  const task = read(root, "Taskfile.yml", "Taskfile.yaml", "taskfile.yml", "taskfile.yaml");
  if (task) for (const [k, v] of Object.entries(parseTaskfile(task))) out[`task:${k}`] = v;
  composerScripts(root, out);
  denoTasks(root, out);
  const py = read(root, "pyproject.toml");
  if (py) Object.assign(out, parsePyprojectTasks(py));
  return out;
}
