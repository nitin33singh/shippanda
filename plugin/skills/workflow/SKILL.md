---
name: workflow
description: How to work in a repo checked by ShipPanda. Use when starting or resuming a coding task (especially when a .capsule/ folder exists), before writing a new helper or utility, after fixing a bug, before saying tests, lint, types or the build pass, before saying a task is done, and whenever a ShipPanda message appears (a blocked stop, a finding after an edit, a request to save the capsule).
---

# Working with ShipPanda

ShipPanda checks your work from the session log and the repo, not from what you say. A claim it can't back with evidence is sent back to you, so doing these steps first saves a round trip.

## Starting or resuming a task

1. Run `shippanda capsule show`. If this branch has a capsule, it holds the goal, acceptance criteria (`[AC1]`, …), next steps, decisions and a map of the code. Start from it instead of re-exploring the repo.
2. Files marked as changed since the capsule was saved need a fresh read. The others you can trust.
3. For a new task with no capsule: `shippanda capsule new --task "<one-line task>"`. It lists existing functions and installed libraries that match the task.

## Before writing new code

- Check the capsule's reuse candidates first, then search the repo for an existing function that does the job. Prefer calling or extending it over writing a near-copy: copies are flagged after the edit.
- Never add a dependency the project doesn't already have without saying why.

## After editing

- If a finding comes back after an edit (a leaked key, a lint error, copied code), fix it before moving on. To accept a finding on purpose, the user records it with a reason in `.shippanda.json`. Don't do that yourself.
- `shippanda check` runs the same checks on everything changed on the branch.

## Fixing a bug

1. Write a test that reproduces the bug.
2. Fix it.
3. Run `shippanda prove <test-file>` (or `--name "<test name>"`). It is proven only if the test fails on the code from before the change and passes now. If it says "not proven", the test doesn't catch the bug yet.

## Before saying anything passes, or that you're done

- Run the full test suite, and the lint, typecheck and build the project has, **after your last edit**. One file or a filtered run doesn't count for "all tests pass".
- Don't pipe checks through `tail`, `head` or `grep`: the exit code you see is then theirs, not the test runner's.
- Run `shippanda verify`. Every ❌ must be fixed. For each ⚠️, run the missing check, or say plainly that it wasn't run. `shippanda verify --rerun` runs the project's own command for checks the log can't prove.
- Only claim what `verify` backs. "I ran the auth tests" is fine; "all tests pass" needs a full run.

## Keeping the capsule current

- When ShipPanda asks you to save the task, fill in the capsule's Intent (goal and `[ACn]` criteria), Next (the remaining steps, most important first) and Decisions (what you chose and why, one line each). Keep it short: the next session reads only this.
- Long sessions restart lean on their own from the capsule. Anything not in it is lost, so put the step in progress in Next.
