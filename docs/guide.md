# ShipPanda guide

Everything ShipPanda does, in detail. For the short version, see the [README](../README.md).

- [Install](#install)
- [`shippanda verify`](#shippanda-verify): how verdicts are decided
- [Languages, CI and task runners](#languages-ci-and-task-runners)
- [`.shippanda.json`](#shippandajson)
- [`shippanda check`](#shippanda-check): duplicates, secrets and your linters on changed code
- [Memory: `shippanda capsule`](#memory-shippanda-capsule): start every session small
- [Recovery after a broken session](#recovery-after-a-broken-session)
- [Long tasks: `shippanda run`](#long-tasks-shippanda-run): work until the checks pass, within a budget
- [Handoff: `shippanda pr` and `review`](#handoff-shippanda-pr-and-shippanda-review)
- [Merge gate: `shippanda ship` and the GitHub Action](#merge-gate-shippanda-ship-and-the-github-action)
- [Plugin, rules and skill](#plugin-rules-and-skill-claude-code): one-step setup, `shippanda init`
- [Hooks](#hooks-claude-code): `session-start`, `post-edit`, `pre-compact` and `stop`
- [Agents](#agents): Claude Code, and Codex (experimental)
- [`shippanda stats`](#shippanda-stats), [`timeline`](#shippanda-timeline), [`lint`](#shippanda-lint)
- [The Capsule format](#the-capsule-format)
- [Privacy](#privacy) · [Development](#development)

## Install

Requires Node.js 20+.

```sh
npx shippanda verify      # run once, no install
npm i -g shippanda        # or install the `shippanda` command
```

## Commands

### `shippanda verify`

Checks what the agent *said* against what *actually ran*, in order. Run it inside the repo the agent worked in.

```sh
shippanda verify                       # this repo's sessions on the current branch (last 7 days)
shippanda verify --session 2493f31b    # one session
shippanda verify --capsule .capsule/login-rate-limit.capsule.md   # also write the Evidence section
shippanda verify --fail-on contradicted   # exit 1 if any claim is contradicted (for scripts and CI)
```

```
ShipPanda verify · feat/rate-limit · 2 sessions · last code change 14:07:12 (session)

Agent claims (from its final message)
  ❌ "Tests pass."
      stale: last ran 13:58:40, before the last code change (14:07:12)
  ⚠️ "Typecheck is clean."
      no typecheck run found in the session log

Checks after the last change
  ⚠️ test      last ran 13:58:40, before the last code change (14:07:12)  npm test
  –  typecheck never ran
  ✅ lint      passed at 14:07:30, after the last change  npm run lint
  –  build     never ran

CI parity (what CI will run vs. what ran after the last change)
  ⚠️ npm run typecheck     typecheck: not run
  ⚠️ npm test              test: last ran 13:58:40, before the last code change (14:07:12)
  ✅ npm run lint          lint passed at 14:07:30, after the last change

Result: 1 contradicted · 3 unverified · 1 verified
```
*(Illustrative output.)*

How it decides, with rules rather than a model:

- **✅ verified:** a full run of that check passed *after* the last code edit.
- **❌ contradicted:** the check failed, or it last ran before a later code edit (stale).
- **⚠️ unverified:** it never ran, only a single file or filter ran, or the result can't be known. Exit codes are only trusted when they belong to the check: `npm test | tail` without `pipefail`, or `npm test; echo done`, reports the exit code of the *last* command, so ShipPanda reads the test output instead and says "unknown" if that's inconclusive.
- **Edits count however they're made:** editor tools, and shell edits like `sed -i`, heredoc scripts and `> file`. Doc-only edits (`.md`, `docs/`) don't make checks stale. Uncommitted changes in your working tree newer than the last check count too.
- **CI parity** reads your CI config, resolves tasks like `npm run ci` or `make check` to the commands they run, and checks every test / typecheck / lint / build command CI will run. See [what it understands](#languages-ci-and-task-runners).
- **Never ✅ without evidence:** an unknown exit code, a partial run, or edits made by a subagent ShipPanda can't see are always ⚠️.

#### Acceptance criteria

When the branch has a [task capsule](#memory-shippanda-capsule), `verify` also checks each acceptance criterion in its Intent, like `- [AC1] 5 failures per IP → 429`. A criterion is linked to a test by plain text: the test mentions its id (`it("AC1: blocks after 5 failures", …)`), or the criterion names the test with `(test: "blocks after 5 failures")` or `(test: login.test.ts)`.

| Verdict | When |
|---|---|
| ✅ | A test run after the last code change passed and included the linked test: a full run, or a filtered run that names its file, its name or the id. |
| ❌ | That run failed, and its output names the linked test. |
| ⚠️ | No test mentions the criterion, the test didn't run after the last change, or the run failed somewhere else. |

A failing criterion test also makes the Stop hook send the agent back to work. The verdicts go into the capsule's Evidence (`--capsule`) and the PR receipt.

### Languages, CI and task runners

ShipPanda recognizes common check commands out of the box:

| Ecosystem | Examples |
|---|---|
| JavaScript / TypeScript | npm/pnpm/yarn/bun scripts, jest, vitest, mocha, Playwright, Cypress, tsc, vue-tsc, svelte-check, eslint, biome, prettier --check, Nx, Turborepo, Lerna |
| Python | pytest, unittest, tox, nox, Django `manage.py test`, mypy, pyright, ruff, black --check, flake8, pylint (also through `uv run`, `poetry run`, `pipenv run`, `hatch run`) |
| PHP | phpunit, Pest, Laravel `artisan test`, phpstan, psalm, phpcs |
| Go · Rust | go test/vet/build, golangci-lint · cargo test/nextest/check/clippy/fmt --check/build |
| JVM | Maven, Gradle (incl. Android unit tests, ktlint, detekt, spotless), sbt |
| .NET · Ruby | dotnet test/build/format · rspec, rake/rails test, rubocop, standardrb (also through `bundle exec`) |
| Apple · C/C++ | swift test/build, xcodebuild, swiftlint · ctest, cmake --build, make, clang-tidy |
| Others | Elixir (mix test, credo), Dart/Flutter, Haskell (stack, cabal), Zig, shellcheck, hadolint, Terraform, dbt |

Tasks are resolved to what they run, from `package.json`, `Makefile`, `justfile`, `Taskfile.yml`, `composer.json`, `deno.json` and `pyproject.toml` (PDM, poe, Hatch). So `make ci` counts as lint + test if that's what the Makefile runs.

CI configs read for CI parity: GitHub Actions, GitLab CI, CircleCI, Bitbucket Pipelines, Azure Pipelines, Buildkite, Drone, Woodpecker and Jenkinsfiles.

A command ShipPanda doesn't recognize is never counted as a passing check, so the result is ⚠️, not a false ✅. To teach it your project's own commands, add a `.shippanda.json`.

### `.shippanda.json`

Optional, at the repo root:

```json
{
  "$schema": "https://raw.githubusercontent.com/nitin33singh/shippanda/main/schema/shippanda-config.json",
  "checks": {
    "test": ["./scripts/test.sh", "bazel test"],
    "lint": ["./scripts/lint.sh"]
  },
  "ignorePaths": ["generated/", "*.snap"],
  "ci": ["./ci/run-all.sh"]
}
```

| Key | Meaning |
|---|---|
| `checks` | Commands that count as `test`, `typecheck`, `lint` or `build`. A command matches when it starts with an entry, so `./scripts/test.sh --ci` matches `./scripts/test.sh`. |
| `ignorePaths` | Edits to these paths don't make checks stale. `dir/` matches everything under it, `*` matches within a path segment, `**` across segments, and a pattern without `/` matches file names. Docs and `.capsule/` are always ignored. |
| `ci` | Commands your CI runs, if your CI config isn't one of the formats above. |
| `gate` | Settings for `shippanda check` and the post-edit hook. See [Gate settings](#gate-settings). |
| `memory` | `checkpointTokens` (default `150000`): when to ask the agent to save the task. `enabled: false` turns the memory hooks off. |

#### Re-run mode: `verify --rerun`

When the log can't settle a check (it never ran, ran before the last edit, ran only partly, or its result is unknown) and a claim, a CI command or an acceptance criterion depends on it, `--rerun` runs the project's own command for it now and judges again:

```sh
shippanda verify --rerun
shippanda verify --rerun --rerun-timeout 20   # minutes per command (default 10)
```

The command comes from your repo, never from the agent's log: first the CI command for that check (if it runs in a plain shell), then a package script or task (`npm test`, `make lint`, `just typecheck`, …), then the `checks` in `.shippanda.json`. Commands run one at a time in your working tree. Verdicts that rest on a re-run say *(re-run by ShipPanda)*, so it's clear the evidence came from ShipPanda, not from the agent's session.

#### Regression proof: `shippanda prove`

A test proves a bug fix only if it **fails on the code from before the fix** and **passes now**. A test written after the fix often passes either way.

```sh
shippanda prove test/pagination.test.ts                       # the whole file
shippanda prove test/pagination.test.ts --name "null cursor"  # one test
shippanda prove tests/test_cursor.py --criterion AC1          # record it against a criterion
```

ShipPanda checks out where the branch started (`--base`, default: the merge base with main) in a temporary git worktree, copies in the task's test files, links your installed dependencies (`node_modules`, `vendor`, `.venv`), and runs the test there and in your working tree. Your checkout is never touched, and the temporary worktree is removed afterwards.

| Before | Now | Verdict |
|---|---|---|
| fails (an assertion, or an error because the fixed code wasn't there) | passes | ✅ proven |
| passes | anything | ❌ not proven: the test doesn't show the change fixed anything |
| fails | fails | ❌ not proven |
| couldn't run (no runner, test not found, timeout) | | ⚠️ unverified |

It knows Vitest, Jest, Mocha, `node --test`, pytest, Go, PHPUnit, RSpec/Minitest and Cargo. For anything else, pass `--cmd "<command with {file}>"` (and `{name}` for the test name). The result goes into the capsule's Evidence, as `regression` or the criterion you name. Exit code is 0 only when proven.

### `shippanda check`

Checks the code you (or your agent) changed, and only the changed lines:

```sh
shippanda check                  # everything this branch changed, compared with main
shippanda check src/a.ts         # specific files
shippanda check --base HEAD      # only uncommitted changes
```

| Check | What it finds | Level |
|---|---|---|
| **Duplicates** | Code that repeats something already in the repo: identical copies, and copies with renamed variables (same structure). Points to the original and, when it can, names the function to reuse. | ⚠ warning (configurable) |
| **Secrets** | AWS, GitHub, GitLab, Slack, Stripe, Google, npm, OpenAI and Anthropic keys, private keys, and passwords in URLs. The value is never printed. | ✖ must fix |
| | A hard-coded `password = "…"` or `api_key = "…"` that doesn't look like a placeholder. | ⚠ warning |
| **Your linters and scanners** | Runs the tools your project already has, only when installed and configured in the repo, on the changed files: ESLint, Ruff, ShellCheck, `php -l`, gitleaks, Semgrep (local rule files only), golangci-lint, Clippy. | errors ✖, warnings ⚠ |
| **Type errors** | `tsc` (with a `tsconfig.json` and TypeScript installed in the project), mypy (with a mypy config), PHPStan (with a `phpstan.neon`). | ✖ must fix |
| **Formatting** | Prettier, when the project has a Prettier config: files that aren't formatted. | ⚠ warning |

Lint and security findings outside the changed lines are dropped, so old problems don't bury new ones. Type errors and formatting count anywhere in a changed file: an edit can break a line it didn't touch.

**Slow checks** (type checkers, golangci-lint, Clippy) run in `check` and `ship`, but not after every edit, where they would slow the agent down. Set `gate.typecheckOnEdit` to `true` to run them after each edit too.

**How duplicates are found.** Every code file in the repo is split into tokens (comments dropped), names and literals are replaced by placeholders, and fingerprints of 15-token sequences are stored in a cache in `~/.cache/shippanda` (never in your repo). After the first run, only changed files are re-read. A match is reported when it covers at least 60 tokens and 6 lines of logic, and is skipped when it's boilerplate:
- code that repeats one small pattern, like getter/setter lists, constants or imports;
- fingerprints that appear in many places;
- lines that are only imports, braces or annotations.

Test code is skipped by default, since tests repeat setup on purpose. Duplicates in vendored, generated, minified and build folders are never reported.

It catches copy-paste and renamed copies. It doesn't catch a reimplementation written in a genuinely different way.

Options: `--json` for machine-readable output, `--warn-only` to never fail, `--no-tools` to run only the built-in checks. Exit code is `1` when anything must be fixed.

**In CI**, for example in GitHub Actions:

```yaml
- uses: actions/checkout@v4
  with: { fetch-depth: 0 }
- run: npx shippanda check --base origin/main
```

#### Gate settings

In `.shippanda.json`:

```json
{
  "gate": {
    "duplicates": "warn",
    "disable": ["semgrep"],
    "ignore": [
      { "path": "test/fixtures/", "check": "secret", "reason": "fake keys used by tests" }
    ]
  }
}
```

| Key | Meaning |
|---|---|
| `warnOnly` | Report everything as a warning; never fail or block. Good for trying it out. |
| `duplicates` | `"warn"` (default), `"fail"` or `"off"`. |
| `minDuplicateLines`, `minDuplicateTokens` | Smallest duplicate worth reporting. Defaults: 6 lines of logic, 60 tokens. |
| `duplicatesInTests` | Also check test code for duplicates. Default `false`. |
| `disable` | Skip checks or tools: `duplicates`, `secrets`, `eslint`, `ruff`, `shellcheck`, `php`, `gitleaks`, `semgrep`, `tsc`, `mypy`, `phpstan`, `prettier`, `golangci-lint`, `clippy`. |
| `ignore` | Accept findings. Each entry needs a `path` and a `reason`, and can narrow to a `check` (`duplicate`, `secret`, `lint`, `security`, `typecheck`, `format`, `dependency`) and a `rule`. An entry without a reason is rejected. |
| `typecheckOnEdit` | Also run the slow checks after each edit. Default `false`. |

### Memory: `shippanda capsule`

Long sessions get expensive: every call re-sends the whole conversation, so a session at 160k tokens pays for 160k tokens of input on *every* step. Starting fresh is cheap, but the agent forgets the task. A **capsule** carries the task across sessions in about a thousand tokens.

How it works with the hooks on:
1. When a session's context passes `memory.checkpointTokens` (150k by default), the Stop hook asks the agent, once, to write the task into `.capsule/<branch>.capsule.md`: a one-line title, the intent with acceptance criteria, the next steps, and decisions with their reasons. The agent already knows all this, so it takes a few hundred tokens.
2. ShipPanda adds what it can work out by rule: an outline of every file the task touched (its classes and functions, with a content hash), the commands that ran each check, and the verify results.
3. **The restart happens on its own.** `shippanda init --auto-restart` (or `--hooks`, or the `shippanda hook config` snippet) sets `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (180k by default, a little above the checkpoint), so Claude Code compacts the session by itself after the agent has saved the task. Before it does, the `pre-compact` hook refreshes the capsule and tells the compaction to keep its summary to a few lines (only the step in progress and any unresolved error), because the capsule holds the rest. Your own `/compact <instructions>` always win. Without that setting, you see a note asking you to type `/clear` instead.
4. Right after the compaction (or a `/clear`, or a new session), the `session-start` hook loads the capsule. The agent starts from the task, the next steps and a map of the code, not from scratch.

Files that changed after the capsule was saved are marked *changed* when it loads, so the agent never trusts an outdated outline. The capsule is cut to its `budget` (oldest decisions go first).

**Before coding: reuse candidates.** `shippanda capsule new --task "…"` (or `shippanda capsule compile` on an existing capsule) searches the repo for code the task is about: function and class names, file paths and code bodies that share the task's words, plus libraries the project already declares in `package.json`, `composer.json`, `requirements.txt`, `pyproject.toml` or `go.mod`. It never suggests a library you don't have. The matches go into the capsule's Context as hash-checked references:

```markdown
- ref src/mw/throttle.ts#slidingWindow@a81f03c2 — function, L1-L5; candidate for reuse, matches "sliding", "window"
- dep rate-limiter-flexible@^5.0.0 — installed; candidate for reuse, matches "rate", "limit"
```

A new session loads them with the task and is told to check them before writing anything new, so it reads a few functions instead of exploring the repo. Matching is by words only, so it finds related names, not every related idea; use `--dry-run` to see the list without writing it, and `--max` to change its length (default 8). Tests and ignored paths are skipped.

**From your spec: acceptance criteria.** If you already write specs with Spec Kit, OpenSpec or Kiro, ShipPanda reads the spec for the current branch and adds its criteria to the capsule's Intent, so `verify` and `ship` check the code against them. `capsule new` does this automatically; `capsule import` does it for an existing capsule.

| Tool | Where ShipPanda looks | What becomes a criterion |
|---|---|---|
| Spec Kit | `specs/<feature>/spec.md`, matched by its `**Feature Branch**` line, then by folder name | `FR-…` and `SC-…` items, and each acceptance scenario as `US<story>.<n>` |
| OpenSpec | `openspec/changes/<change>/specs/**/spec.md` (not the archive) | each scenario as `R<requirement>.S<n>` |
| Kiro | `.kiro/specs/<feature>/requirements.md` | each EARS line ("… SHALL …") as `R<requirement>.<n>` |

The readers follow the formats in each tool's own templates and docs; a spec written differently may import fewer criteria. Use `--from <file>` to point at a spec directly. Criteria you already have keep your wording: only new ids are added. To link a test to a criterion, mention its id in the test's name, for example `it("FR-001: counts failed logins per IP", …)`.

```sh
shippanda capsule              # what a new session will load, and its size
shippanda capsule new --task "Rate-limit /login"   # start one, with reuse candidates
shippanda capsule import       # add the branch's spec criteria to the capsule
shippanda capsule compile      # find reuse candidates again from the capsule's task
shippanda capsule save         # refresh file outlines and evidence from your sessions
shippanda capsule path         # where this branch's capsule lives
```

Commit the capsule with your branch: reviewers, other agents and teammates get the same context. `shippanda stats` shows how much a restart would have saved on your own sessions.

ShipPanda never copies your prompts or the conversation into a capsule. Intent, next steps and decisions are written by the agent (or you); ShipPanda only adds outlines, commands and evidence.

### Recovery after a broken session

A session can end before anything is saved: a crash, a closed terminal, a usage limit, or just a short session you mean to continue later. When the next session starts on the same repo and branch, the `session-start` hook looks at the previous session's log and, if it left work unfinished, adds a short note to the capsule (about 100–300 tokens):

```
## Where you left off
The previous session (3f2a91c0, last active 2 h ago) ended before the task was saved. From its log:
- Changed and not committed: `src/login.ts`, `src/limit.ts`
- Last failing command: `npm test` (exit 1)
- Not proven or failing when it stopped:
  - check:test ❌ failed at Dec 13 14:02
```

It uses no model call, and it never includes your prompts, command output or secrets: only file names, check results and failed command lines (with secrets hidden). It stays quiet when the work was committed and nothing failed, when the capsule was saved after the session's last step, and after a compaction (the session continues). It needs the hooks or the plugin.

This replaces `claude --continue`, which reloads the entire old conversation, for the common case of "carry on where it stopped".

### Long tasks: `shippanda run`

```sh
shippanda run "Rate-limit /login: 5 failures per 15 min per IP" --budget 5
```

`run` works on the task with Claude Code in headless mode (`claude -p`) until ShipPanda's own checks say it's done:

1. It creates the branch's capsule if there isn't one (with reuse candidates and spec criteria).
2. Each **attempt** is a fresh session that starts from the capsule, never from the previous transcript, so it stays small.
3. After each attempt, **ShipPanda judges the result itself**: it re-runs your project's tests, typecheck, lint and build (the same commands as `verify --rerun`), checks the agent's claims, and runs the quality gate. The agent's own "done" doesn't count.
4. Anything still failing goes into the next attempt's prompt. A crash or a time-out restarts the same way.
5. It stops when everything passes, or when the attempts or the budget run out.

**The budget is hard.** `--budget` is required. Each attempt gets at most half of what's left while more attempts remain (all of it on the last), enforced by Claude Code's `--max-budget-usd`. If an attempt stops without reporting its cost, ShipPanda counts it at its whole share, so the total can't exceed the budget.

**Usage limits** pause the run instead of burning attempts. Run the same command again later, or pass `--wait-on-limit <minutes>` to wait and continue.

| Option | Default | |
|---|---|---|
| `--budget <dollars>` | required | Hard limit for the whole run |
| `--attempts <n>` | 4 | Fresh sessions at most |
| `--model <m>` | Claude Code's | Passed to the agent |
| `--permission-mode <mode>` | your settings | Passed to the agent, e.g. `acceptEdits` |
| `--timeout <min>` | 60 | Per attempt |
| `--check-timeout <min>` | 10 | For ShipPanda's own check runs |
| `--wait-on-limit <min>` | 0 | Wait after a usage limit, then continue |
| `-- <args>` | | Anything after `--` goes to the agent as is |

**Permissions.** A headless session can't ask you to approve a step, so it can only edit files and run commands your Claude Code permissions already allow. Allow your test and build commands in `.claude/settings.json` and use `--permission-mode acceptEdits`, or run in a container or other sandbox if you want to give it more. ShipPanda never turns permission checks off for you.

Each run is recorded (in `~/.cache/shippanda/<repo id>/runs/`, or under `$XDG_CACHE_HOME`): the outcome, cost and tokens of every attempt, and what still failed. Exit code 0 means done, 1 not done, 2 a usage error.

### Handoff: `shippanda pr` and `shippanda review`

**`shippanda pr`** prints a receipt for reviewers, about a screen long:
- the task and its acceptance criteria, from the capsule;
- what the agent's session proves: each claim and CI check, ✅ ⚠️ ❌;
- what the quality gate found in the changed lines;
- **drift**: changed files the task capsule doesn't mention, so unrequested changes stand out;
- the decisions, with their reasons.

`shippanda pr --post` adds it to the branch's pull request through your own `gh` CLI, and updates the same comment on later runs instead of adding new ones.

**`shippanda review`** builds a brief for an independent reviewer: the receipt, the planned next steps, and the diff (without lockfiles), with instructions to check each acceptance criterion, security, error handling, missed reuse, unneeded code and tests. It leaves out the coding agent's conversation on purpose: the reviewer judges the result fresh, and reads a fraction of the tokens.

```sh
shippanda review > brief.md              # read it, or paste it anywhere
shippanda review --run "claude -p"       # pipe it to a reviewer command you choose
```

ShipPanda calls no model itself. `--run` starts the command you give it, with the brief on its input. Use `--max-diff-lines` to change the diff limit (default 1500 lines).

**Review findings count.** ShipPanda reads the reviewer's answer and keeps the findings for the current diff. A finding is a line like:

```
- [high] src/login.ts:42: the counter resets on every request, so the limit never triggers
- [medium] src/login.ts:57: a failed audit write is swallowed
```

`critical` and `major` count as high, `minor` as low. The brief asks the reviewer for this format. Findings then show up in the receipt, in the capsule's Evidence, and in `ship`: high findings fail, medium ones fail with `--strict`. They only count for the diff they were made on: after another change, the receipt says the review is for an older version.

```sh
shippanda review --run "claude -p"       # run the reviewer and keep its findings
shippanda review --import answer.md      # or import an answer you got elsewhere (- for stdin)
```

**Review when the agent stops.** With this in `.shippanda.json`, the Stop hook runs the reviewer once per diff, and sends high findings back to the agent before it finishes:

```json
{ "review": { "command": "claude -p", "onStop": true, "minChangedLines": 20 } }
```

Diffs smaller than `minChangedLines` (default 20) are skipped. If the reviewer fails or times out (after 5 minutes), the agent isn't blocked.

**Where the reviewer command comes from.** A command in a repo's `.shippanda.json` came with the repo, so ShipPanda never runs it until you approve it. Otherwise opening someone else's repo could make ShipPanda run their command on your machine. ShipPanda uses the first of:

| Source | Runs |
|---|---|
| The `SHIPPANDA_REVIEW_COMMAND` environment variable | always: it's yours |
| `review.command` in your own `~/.config/shippanda/config.json` | always: it's yours |
| `review.command` in the repo's `.shippanda.json` | only after you approve it for that repo |

```sh
shippanda review --trust    # shows the repo's command and asks you to type "yes"
```

Approval works only in your own terminal: an agent or a script can't give it. It covers that exact command in that repo, so if the command in `.shippanda.json` changes, you're asked again. Approvals are kept in `~/.config/shippanda/trusted.json` (`$XDG_CONFIG_HOME` and `SHIPPANDA_CONFIG_DIR` are respected) as fingerprints, not readable commands; delete the file to take them all back. A repo can still turn the review on with `onStop`, using your own command.

Your own `config.json` takes the same `review` settings as `.shippanda.json`:

```json
{ "review": { "command": "claude -p", "onStop": true } }
```

### Merge gate: `shippanda ship` and the GitHub Action

`shippanda ship` makes one merge decision from everything above, and exits 1 when the branch isn't ready.

| | Fails | Warns (fails with `--strict`) | Warns |
|---|---|---|---|
| Quality gate | secrets, lint and type errors | copied code, other warnings | |
| Independent review (for this diff) | high findings | medium findings | |
| Dependencies (with `--audit`) | high or critical advisories with a fix available | | other advisories |
| Acceptance criteria | a linked test failed | no test linked | linked, but no run proves it |
| Agent sessions (when found) | contradicted claims and CI checks | | |
| Task capsule | invalid capsule | drift: changed files it doesn't mention | capsule warnings |

```sh
shippanda ship                  # compare with where the branch started
shippanda ship --strict         # for teams that want every criterion tested and no drift
shippanda ship --post           # also put the receipt on the pull request (via gh)
shippanda ship --summary out.md # also write the receipt to a file
shippanda ship --audit          # also audit dependencies (needs the network)
```

**Dependency audit.** `--audit` runs the auditors your project can use: `npm audit` (with a `package-lock.json`), `pip-audit` (with `requirements.txt` or `pyproject.toml`), `composer audit` (with a `composer.lock`) and `osv-scanner` (for any lockfile), when installed. They look up advisory databases online, so this is the one check that uses the network, and it only runs when you ask for it.

In CI there are no agent sessions, so claims can't be checked there; criteria, the gate and drift still are. Run `ship` locally before pushing to include your sessions.

**GitHub Action.** Add a workflow like this:

```yaml
name: ShipPanda
on: pull_request
permissions:
  contents: read
  pull-requests: write   # only needed for comment: true
jobs:
  ship:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: nitin33singh/shippanda@v0
        with:
          strict: false
          comment: true
```

The receipt also appears on the run's summary page. Inputs: `strict`, `comment`, `audit` (default `false`), `base` (default: where the branch left the PR's base branch) and `version` (default: the latest on npm). Linters run only if the workflow installed them, as in your other CI steps; add the action after your install step.

### Plugin, rules and skill (Claude Code)

The plugin installs the four hooks below and a workflow skill in one step:

```text
/plugin install shippanda --marketplace nitin33singh/shippanda
```

Or from a terminal: `claude plugin marketplace add nitin33singh/shippanda`, then `claude plugin install shippanda@shippanda`. The hooks run your installed `shippanda` if there is one, and otherwise fetch it with `npx`.

A plugin can't change Claude Code's settings, so one step stays with you:

```sh
npx shippanda init --auto-restart
```

#### `shippanda init`

| Option | What it does |
|---|---|
| *(none)* | Adds a short ShipPanda section to `CLAUDE.md` and/or `AGENTS.md` (whichever exist; `CLAUDE.md` if neither). It's six lines between `<!-- shippanda:start -->` and `<!-- shippanda:end -->`, so running `init` again updates it in place. `--file <path>` picks the file. `--print` only prints it. |
| `--auto-restart` | Sets `CLAUDE_CODE_AUTO_COMPACT_WINDOW` in `.claude/settings.json`, so long sessions restart lean on their own. Use this with the plugin. A value you already set is kept. |
| `--hooks` | Without the plugin: merges the four hooks and the restart setting into `.claude/settings.json`. Everything already there is kept, and a hook is never added twice. |
| `--skill` | Without the plugin: writes the workflow skill to `.claude/skills/shippanda/SKILL.md`. |
| `--user` | Writes settings and the skill to `~/.claude` (all your projects) instead of the repo. |

**Why rules and a skill, when the hooks enforce?** The hooks catch a problem after it happens and send the agent back, which costs a round of work. The rules (about 150 tokens, sent with every call) and the skill (loaded only when relevant) tell the agent the checks up front: run the full suite after the last edit, prove bug fixes, run `shippanda verify` before saying done, reuse what the capsule lists. `AGENTS.md` also reaches agents that can't run ShipPanda's hooks. The hooks and `ship` stay the real check: if the agent ignores the rules, it's still caught.

### Hooks (Claude Code)

Without the plugin, install the hooks with `shippanda init --hooks`, or by hand:

```sh
npm i -g shippanda
shippanda hook config      # prints the settings snippet below
```

```json
{
  "env": { "CLAUDE_CODE_AUTO_COMPACT_WINDOW": "180000" },
  "hooks": {
    "SessionStart": [ { "hooks": [ { "type": "command", "command": "shippanda hook session-start" } ] } ],
    "PostToolUse": [ { "matcher": "Edit|Write|MultiEdit", "hooks": [ { "type": "command", "command": "shippanda hook post-edit" } ] } ],
    "PreCompact": [ { "hooks": [ { "type": "command", "command": "shippanda hook pre-compact" } ] } ],
    "Stop": [ { "hooks": [ { "type": "command", "command": "shippanda hook stop" } ] } ]
  }
}
```

Add it to `.claude/settings.json` (one project) or `~/.claude/settings.json` (all projects). Each hook works on its own.

**`env`** makes the lean restart automatic: Claude Code compacts the session by itself at about this size (a little above `memory.checkpointTokens`), and the hooks below turn that compaction into "capsule plus a few lines". Leave it out to keep Claude Code's default compaction and type `/clear` yourself when ShipPanda suggests it.

**`session-start`** loads this branch's capsule into a new session (after `/clear`, a restart or a compaction). No capsule, no output.

**`post-edit`** runs `shippanda check` on the file the agent just edited, compared with your last commit:
- Must-fix findings (secrets, lint errors) go straight back to the agent, which fixes them before carrying on.
- Warnings (like a duplicate) are passed along as a heads-up, once per session, so the agent isn't nagged.
- A clean edit produces no output.
- On a typical file it takes well under a second. Your own linters add their usual time.

**`pre-compact`** refreshes the capsule's file outlines and evidence just before the agent's context is compacted, so the reloaded capsule is current. When the capsule is filled in, it also tells the compaction to keep its summary to a few lines, since the capsule holds the task. If you run `/compact` with your own instructions, yours are used.

**`stop`** stops the agent from finishing with a claim the log contradicts: it gets the problems back and keeps working. Use `shippanda hook stop --strict` to also block when a CI check didn't run after the last change. When the context is large, it also asks the agent to save the task (see [Memory](#memory-shippanda-capsule)). It never blocks twice in a row, so it can't trap the agent in a loop.

No hook ever breaks your agent: on an error it reports and steps aside.

### Agents

- **Claude Code:** everything, including the hooks.
- **Codex CLI (experimental):** `verify`, `stats`, `capsule save`, `pr` and `review` also read Codex sessions from `~/.codex/sessions` (or `$CODEX_HOME/sessions`). Codex has no hooks for ShipPanda to plug into, so use the commands, or `shippanda check` in CI. If a Codex session is read wrongly, please [open an issue](https://github.com/nitin33singh/shippanda/issues/new/choose) without pasting private content.

### `shippanda stats`

Reads your local Claude Code logs (`~/.claude/projects`) and reports where tokens and money go. Nothing leaves your machine.

```sh
shippanda stats                      # all projects
shippanda stats --project my-app     # sessions whose folder contains "my-app"
shippanda stats --since 2026-11-01
shippanda stats --json
```

Example output (illustrative numbers):

```
ShipPanda stats · 120 sessions · 6 projects · 6100 API calls · $480.00

WHERE YOUR SPEND GOES (approx., by token type)
  Cache reads (context re-read on each call)  64%
  Cache writes                                20%
  Output                                      16%

CONTEXT CARRIED PER CALL
  Baseline (first call: system, tools, rules) 48.0k tokens · 30% of all context
  Context per call                            median 120k · p90 290k · max 480k

CHECKPOINT & RESTART (replay estimate: counts the save, re-reads and a cold cache)
  Restart at 150k                             −40% context tokens · −22% cost · 80 restarts

VERIFICATION GAP (70 sessions that edited code)
  No test / build / lint / typecheck at all   41
  Checks only before the last edit            14
  "Tests pass" claims: 30
      full passing run after the last edit    6
      no test run after the last edit         15
      only partial runs (one file / filter)   9
```

What it measures:

| Section | Meaning |
|---|---|
| Spend by token type | Approximate cost shares from relative token prices; dollars come from the agent's own reported cost |
| Context carried per call | The fixed baseline (system prompt, tools, MCP, rules) and how context grows during sessions |
| Checkpoint & restart | Replays your sessions as if each had been saved to a capsule and restarted whenever its context passed a threshold. Each restart is charged in full: one extra call at full context to write the capsule, the capsule itself, re-reading every file the agent read before and touches again after, and a cold prompt cache. Cost saves less than tokens, because re-sending cached context is cheap and rebuilding the cache isn't. It's an estimate: it can't measure whether the agent works as well after a restart. |
| Re-ramp | Tasks (project + branch) spread over several sessions, and what follow-up sessions spend before their first edit |
| Exploration | Reads before the first edit, and their share of tool output |
| Verification gap | Whether tests/build/lint/typecheck ran **after the last edit**, including edits made through shell commands (`sed -i`, heredoc scripts, `> file`) |

### `shippanda timeline`

Shows edits vs. checks for one session (default: the most recent), with the context carried at each point. Checks that ran before a later edit are marked stale.

```sh
shippanda timeline
shippanda timeline --session 2493f31b --all
```

### `shippanda lint`

Validates Capsule files against the [spec](../SPEC.md) and JSON Schema.

```sh
shippanda lint                                   # .capsule/*.capsule.md
shippanda lint examples/login-rate-limit.capsule.md
```

## The Capsule format

A small Markdown file per task, at `.capsule/<slug>.capsule.md`: what was asked, the next steps, the context that matters, decisions, and evidence. It's what [memory](#memory-shippanda-capsule) saves and reloads, and what `shippanda pr` hands to reviewers. `shippanda verify --capsule <file>` writes its Evidence section, and `shippanda lint` validates it. It renders on GitHub and is easy for people, tools and LLMs to read. See [SPEC.md](../SPEC.md) and the [example](../examples/login-rate-limit.capsule.md).

```markdown
---
capsule: 1
id: login-rate-limit
task: Rate-limit /login
budget: 800
---
## Intent
- [AC1] 5 failures / 15 min per IP → 429 with Retry-After

## Context
- ref src/mw/throttle.ts#slidingWindow@a81f03c2 — Redis sliding window. REUSE.

## Decisions
- D1 Per-IP and per-account limits — credential stuffing rotates IPs. (s1)

## Evidence
- AC1 ✅ test "blocks after 5" passed after the last edit (s2)
```

## Privacy

- Logs are read locally and never uploaded.
- `stats` prints aggregates only, never prompt text.
- `timeline` and `verify` print commands with common secret patterns redacted. `verify` reads command output to tell pass from fail, but never prints it.
- Capsules contain only what the agent or you write (intent, next steps, decisions) plus file outlines, check commands and evidence. ShipPanda never copies prompts, conversations or command output into them.
- `pr` and `review` print locally. Only `pr --post` talks to GitHub, through your own `gh` CLI. `review --run` starts only the command you give it.
- `check` never prints a secret it finds, only its type and first characters. Its duplicate index lives in `~/.cache/shippanda`, outside your repo. It runs no tool that needs the network: Semgrep only with your own local rule files, with metrics off.
- `ship --audit` is the one check that uses the network: the auditors send your dependency names and versions to their advisory databases. It runs only when you pass `--audit` (or set `audit: true` in the Action).
- Review findings are kept in `~/.cache/shippanda`, with the path, line and message the reviewer wrote, never the brief or the diff.

## Development

```sh
npm install
npm test
npm run typecheck
npm run bench      # verifier accuracy on labelled sessions
npm run build && node dist/cli.js stats
```

**Accuracy benchmark.** `test/accuracy.test.ts` holds made-up agent sessions, each labelled with the verdict a careful reviewer would give before the verifier ran. `npm run bench` prints the confusion table. The suite fails on any miss, and a wrong ✅ is the one mistake it must never make. If you report a wrong verdict, it becomes a new case here.

