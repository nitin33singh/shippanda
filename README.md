# ShipPanda 🐼

**Proof that your coding agent's "done" is really done.**

Coding agents often finish with "all tests pass", but the tests ran *before* the last edit, only one test file ran, or nothing ran at all. ShipPanda reads your local agent session logs and checks every "tests pass / typecheck / lint / build" claim against what actually ran, in order, and against what your CI will run. It can also send a contradicted claim back to the agent before it stops.

Works with Claude Code, for most languages and CI systems. Everything runs locally; nothing is uploaded.

## Why

- **"Done" isn't evidence.** A passing test run only counts if it was a full run *after* the last code change, and if its exit code really belonged to the tests.
- **Failed CI runs are slow and expensive.** If the agent never ran the typecheck or lint your CI runs, you find out after pushing.
- **Reviewers start from a blank diff.** A short, rule-based verdict tells them where to look first.
- **Context is the real cost.** `shippanda stats` shows how much context your agent carries on every call, and where your tokens and money go.

## Install

Requires Node.js 20+.

```sh
npx shippanda stats
```

or install globally: `npm i -g shippanda`.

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
  ❌ "All tests pass and the build is green."
      stale: last ran 13:58:40, but code changed after (14:07:12)
  ⚠️ "Typecheck is clean."
      no typecheck run found in the session log

Checks after the last change
  ⚠️ test      last ran 13:58:40, but code changed after (14:07:12)  npm test
  –  typecheck never ran
  ✅ lint      passed at 14:07:30, after the last change  npm run lint
  –  build     never ran

CI parity (what CI will run vs. what ran after the last change)
  ⚠️ npm run typecheck     typecheck: not run
  ⚠️ npm test              test: last ran 13:58:40, but code changed after (14:07:12)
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

### `shippanda hook stop` (Claude Code)

Stops the agent from finishing with a claim the log contradicts: it gets the problems back and keeps working. It never blocks twice in a row, so it can't trap the agent in a loop, and it never blocks on errors.

```sh
npm i -g shippanda
shippanda hook config      # prints the settings snippet below
```

```json
{ "hooks": { "Stop": [ { "hooks": [ { "type": "command", "command": "shippanda hook stop" } ] } ] } }
```

Add it to `.claude/settings.json` (one project) or `~/.claude/settings.json` (all projects). Use `shippanda hook stop --strict` to also block when a CI check didn't run after the last change.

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

CHECKPOINT & RESTART (simulated upper bound)
  Restart at 150k                             −40% context tokens · 80 restarts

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
| Checkpoint & restart | Simulated savings if a session were restarted with a short summary (baseline + ~2k tokens) whenever context passed a threshold. An upper bound: it ignores re-reads after a restart |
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

Validates Capsule files against the [spec](SPEC.md) and JSON Schema.

```sh
shippanda lint                                   # .capsule/*.capsule.md
shippanda lint examples/login-rate-limit.capsule.md
```

## The Capsule format

An optional, small Markdown file per task, at `.capsule/<slug>.capsule.md`: what was asked, the context that matters, decisions, and evidence. `shippanda verify --capsule <file>` writes its Evidence section, and `shippanda lint` validates it. It renders on GitHub and is easy for people, tools and LLMs to read. See [SPEC.md](SPEC.md) and the [example](examples/login-rate-limit.capsule.md).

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

## Development

```sh
npm install
npm test
npm run typecheck
npm run build && node dist/cli.js stats
```

## License

[MIT](LICENSE)
