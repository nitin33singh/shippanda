/** Posting the receipt to the branch's pull request, through the user's own `gh` CLI. */
import { execFileSync } from "node:child_process";
import { RECEIPT_MARKER } from "./receipt.js";

function gh(root: string, args: string[], input?: string): string {
  return execFileSync("gh", args, {
    cwd: root,
    encoding: "utf8",
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
}

/** Creates the receipt comment on the PR, or updates ShipPanda's earlier one. Returns the comment URL. */
export function postReceipt(root: string, body: string): string {
  let pr: number;
  try {
    pr = JSON.parse(gh(root, ["pr", "view", "--json", "number"])).number;
  } catch {
    throw new Error("no pull request found for this branch (open one first, or run without --post to print the receipt)");
  }
  const ids = gh(root, ["api", "--paginate", `repos/{owner}/{repo}/issues/${pr}/comments`, "--jq", `.[] | select(.body | contains("${RECEIPT_MARKER}")) | .id`])
    .split("\n")
    .filter(Boolean);
  const payload = JSON.stringify({ body });
  const last = ids[ids.length - 1];
  const res = last
    ? gh(root, ["api", "-X", "PATCH", `repos/{owner}/{repo}/issues/comments/${last}`, "--input", "-", "--jq", ".html_url"], payload)
    : gh(root, ["api", "-X", "POST", `repos/{owner}/{repo}/issues/${pr}/comments`, "--input", "-", "--jq", ".html_url"], payload);
  return res;
}
