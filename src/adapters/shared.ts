import type { Event } from "../session/types.js";
import { CHECK_CLASSES, analyzeCommand, writeTargets } from "../verify/commands.js";

export const OUTPUT_TAIL_CHARS = 4000;
export const tokensOf = (chars: number) => Math.round(chars / 4);

/**
 * Events for one shell command. Agents often edit through the shell (sed -i,
 * heredoc scripts, > file): that is recorded as an edit too, ordered relative
 * to any check in the same command.
 */
export function shellEvents(o: { t: string | null; cwd: string | null; call: number; cmd: string; exit: number | null; output: string }): Event[] {
  const outputTokens = tokensOf(o.output.length);
  const command: Event = {
    kind: "command",
    t: o.t,
    cwd: o.cwd,
    call: o.call,
    cmd: o.cmd,
    exit: o.exit,
    outputTokens,
    outputTail: o.output.slice(-OUTPUT_TAIL_CHARS),
  };
  const classes = analyzeCommand(o.cmd);
  const lastWrite = classes.lastIndexOf("write");
  if (lastWrite < 0) return [command];
  const edit: Event = { kind: "edit", t: o.t, cwd: o.cwd, call: o.call, files: writeTargets(o.cmd) ?? [], via: "shell", cmd: o.cmd };
  const firstCheck = classes.findIndex((k) => CHECK_CLASSES.has(k));
  return firstCheck >= 0 && lastWrite > firstCheck ? [command, edit] : [edit, command];
}
