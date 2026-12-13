# Contributing to ShipPanda

Thanks for wanting to help! 🐼 ShipPanda is small and friendly, and every contribution counts: a bug report, a test runner we don't recognize yet, a clearer sentence in the docs, or a new feature.

## Ways to help

- **Report a wrong verdict.** A ❌ or ⚠️ that should have been ✅ (or the other way round) is the most valuable bug report we can get. Please include the commands the agent ran, in order, with anything private removed.
- **Teach ShipPanda your stack.** If it doesn't recognize your test, lint, typecheck or build command, or your CI or task runner, open an issue or add it yourself. Most of these are a line in [`src/verify/commands.ts`](src/verify/commands.ts) plus a test.
- **Add a linter or scanner to `shippanda check`.** Each tool is a small adapter in [`src/gate/tools.ts`](src/gate/tools.ts): how to find it, which files it takes, and how to read its JSON output. It must only run when the project has the tool installed and configured, and never need the network.
- **Improve the docs.** If something confused you, it will confuse others.
- **Pick up an issue.** Issues labelled `good first issue` are a good start. Comment on an issue before starting something big, so nobody's work is wasted.

## Getting started

You need Node.js 22 or newer for development (the published tool runs on Node 20+).

```sh
git clone https://github.com/nitin33singh/shippanda.git
cd shippanda
npm install
npm test               # run the tests
npm run typecheck
npm run lint           # formatting and lint (npm run format fixes most of it)
npm run build && node dist/cli.js verify   # try your build on a real repo
```

The [guide](docs/guide.md) explains how verdicts are decided, which is the best way to understand the code.

## Where things are

| Folder | What's in it |
|---|---|
| `src/cli.ts`, `src/commands/` | The CLI: `cli.ts` routes, each command has its own file |
| `src/adapters/` | Readers for agent session logs (Claude Code, Codex) |
| `src/verify/` | Claims, checks, CI parity, criteria, re-runs and regression proofs |
| `src/gate/` | `check`: copied code, secrets, and the adapters for your linters and scanners |
| `src/memory/`, `src/format/` | The task capsule: create, save, load, compile, spec import, and the Capsule format |
| `src/handoff/` | `pr`, `review` and `ship` |
| `src/hooks/` | The Claude Code hooks |
| `src/project/`, `src/setup/` | `.shippanda.json` and repo facts; `init` (rules and settings) |
| `src/stats/` | `stats` and `timeline` |
| `plugin/`, `action.yml` | The Claude Code plugin and the GitHub Action |
| `test/` | Tests with made-up sessions; `accuracy.test.ts` is the verdict benchmark (`npm run bench`) |

## The rules

These keep ShipPanda trustworthy. Pull requests that break them can't be merged.

1. **Never a ✅ without evidence.** If something can't be known for sure (an unknown exit code, a partial run, output that doesn't settle it), the answer is ⚠️. A false ✅ is the worst bug ShipPanda can have.
2. **Verdicts come from rules, not from an AI model.** Verdicts must be reproducible from the session log and the repo.
3. **Privacy first.** ShipPanda reads logs locally and never uploads anything on its own. Don't add network calls, telemetry or analytics; the only exception is an explicit user command like `pr --post`, which goes through the user's own `gh`. Never print prompts or command output, never copy them into capsules, and redact secrets in anything that's printed.
4. **No real session data in the repo.** Tests use synthetic logs built with the helpers in [`test/helpers.ts`](test/helpers.ts). Never commit a real transcript, even a "cleaned" one.
5. **Every change comes with tests.** Bug fixes include a test that fails without the fix. New command patterns include examples of what should match *and* what shouldn't.
6. **Keep it small.** Few dependencies, no heavy frameworks. Ask in an issue before adding a dependency.

## Pull requests

- Fork the repo and create a branch from `main`.
- Keep each pull request focused on one thing.
- Make sure `npm test`, `npm run typecheck`, `npm run lint` and `npm run build` pass. `npm run format` fixes formatting and most lint findings for you. CI runs them on Node 22 and 24, and ShipPanda runs its own merge gate on every change.
- Explain what changed and why in the pull request description. For verdict changes, show a before and after.

### How review and merging work

Every contribution reaches `main` through a pull request, and the maintainer reviews it before it's merged:

1. **CI starts after a first look.** For contributors from outside the project, the checks run once the maintainer has approved them to run, so nobody's code runs in this repo's CI unseen.
2. **A pull request can be merged only when:**
   - the maintainer (the code owner of every file) has approved it;
   - all CI checks pass, on a branch that's up to date with `main` (use "Update branch" or rebase);
   - every review conversation is resolved.
3. **New commits after an approval need a new review.** The approval is cleared, so what gets merged is exactly what was reviewed.
4. **Only the maintainer merges.** Please don't ask for merge access; open a pull request instead.

Reviews happen in spare time, so they may take a few days. A short, focused pull request with a test is the fastest to review.

By contributing, you agree that your contribution is licensed under the [MIT License](LICENSE).

## Code of Conduct

Everyone taking part in ShipPanda is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Be kind; assume good intent.

## Security

Please don't report security problems in public issues. See [SECURITY.md](SECURITY.md).
