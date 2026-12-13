/**
 * Commands from a repo's own files never run until the user says so.
 *
 * A repo's .shippanda.json can turn the reviewer on, but the command it names
 * runs only after the user has approved that exact command for that repo, in
 * their own terminal. A command from the user's own settings (an environment
 * variable or their config folder) is theirs and always runs.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ReviewConfig } from "./config.js";

export type CommandSource = "env" | "user" | "repo";

export interface Reviewer {
  command: string;
  source: CommandSource;
  /** False only for a repo command the user hasn't approved yet. */
  trusted: boolean;
  onStop: boolean;
  minChangedLines?: number;
}

/** The user's own ShipPanda folder (never inside a repo). */
export function userConfigDir(): string {
  return process.env.SHIPPANDA_CONFIG_DIR ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "shippanda");
}

function readJson(path: string): any {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** review settings from the user's own config.json, ignoring anything malformed. */
export function userReviewConfig(): ReviewConfig {
  const r = readJson(join(userConfigDir(), "config.json"))?.review;
  if (!r || typeof r !== "object") return {};
  const out: ReviewConfig = {};
  if (typeof r.command === "string" && r.command.trim()) out.command = r.command;
  if (typeof r.onStop === "boolean") out.onStop = r.onStop;
  if (Number.isInteger(r.minChangedLines) && r.minChangedLines >= 0) out.minChangedLines = r.minChangedLines;
  return out;
}

function realRoot(root: string): string {
  try {
    return realpathSync(root);
  } catch {
    return root;
  }
}

const trustFile = () => join(userConfigDir(), "trusted.json");
const trustKey = (root: string, command: string) =>
  createHash("sha256")
    .update(`${realRoot(root)}\0${command}`)
    .digest("hex");

function trustedKeys(): string[] {
  const keys = readJson(trustFile())?.commands;
  return Array.isArray(keys) ? keys.filter((k) => typeof k === "string") : [];
}

export function isTrusted(root: string, command: string): boolean {
  return trustedKeys().includes(trustKey(root, command));
}

/** Remember that the user approved this exact command for this repo. */
export function trustCommand(root: string, command: string): void {
  const keys = new Set(trustedKeys());
  keys.add(trustKey(root, command));
  mkdirSync(userConfigDir(), { recursive: true, mode: 0o700 });
  writeFileSync(trustFile(), `${JSON.stringify({ commands: [...keys] }, null, 2)}\n`, { mode: 0o600 });
}

/**
 * Which reviewer to use, and whether it may run. The user's own command wins over
 * the repo's; the repo still decides whether the review runs when the agent stops.
 */
export function resolveReviewer(root: string, repo: ReviewConfig): Reviewer | null {
  const user = userReviewConfig();
  const env = process.env.SHIPPANDA_REVIEW_COMMAND?.trim();
  const onStop = repo.onStop ?? user.onStop ?? false;
  const minChangedLines = repo.minChangedLines ?? user.minChangedLines;
  if (env) return { command: env, source: "env", trusted: true, onStop, minChangedLines };
  if (user.command) return { command: user.command, source: "user", trusted: true, onStop, minChangedLines };
  if (repo.command) return { command: repo.command, source: "repo", trusted: isTrusted(root, repo.command), onStop, minChangedLines };
  return null;
}
