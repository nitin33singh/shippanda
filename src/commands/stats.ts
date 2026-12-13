import { stat } from "node:fs/promises";
import { parseArgs } from "node:util";
import { defaultClaudeDir, listClaudeSessionFiles, readClaudeSession } from "../adapters/claude-code.js";
import { loadSessions } from "../verify/sessions.js";
import { computeStats } from "../stats/compute.js";
import { renderStats } from "../stats/render.js";
import { renderTimeline } from "../stats/timeline.js";
import { onSkip } from "./shared.js";

export async function cmdStats(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: "string" },
      project: { type: "string" },
      since: { type: "string" },
      json: { type: "boolean" },
    },
  });
  const sessions = await loadSessions({ dir: values.dir, project: values.project, since: values.since, onSkip });
  const report = computeStats(sessions);
  process.stdout.write(values.json ? `${JSON.stringify(report, null, 2)}\n` : renderStats(report));
}

export async function cmdTimeline(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { dir: { type: "string" }, session: { type: "string" }, all: { type: "boolean" } },
  });
  const files = await listClaudeSessionFiles(values.dir ?? defaultClaudeDir());
  let pick: string | undefined;
  if (values.session) {
    pick = files.find((f) =>
      f
        .split("/")
        .pop()
        ?.startsWith(values.session ?? ""),
    );
  } else {
    let newest = -1;
    for (const f of files) {
      const m = (await stat(f)).mtimeMs;
      if (m > newest) [newest, pick] = [m, f];
    }
  }
  if (!pick) {
    process.stderr.write(values.session ? `No session matching "${values.session}".\n` : "No sessions found.\n");
    process.exitCode = 1;
    return;
  }
  const s = await readClaudeSession(pick);
  if (!s) {
    process.stderr.write("Session has no readable activity.\n");
    process.exitCode = 1;
    return;
  }
  process.stdout.write(renderTimeline(s, { all: values.all ?? false }));
}
