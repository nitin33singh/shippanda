<p align="center">
  <img src="https://raw.githubusercontent.com/nitin33singh/shippanda/main/assets/logo.svg" width="128" alt="ShipPanda logo: a panda with a green check mark">
</p>

<h1 align="center">ShipPanda</h1>

<p align="center">
  <b>Ship super intelligent quality code with fewer tokens and less money.</b><br>
  Your coding agent reuses what you already have, proves every "done" with real evidence,<br>
  and carries a small task capsule instead of a huge transcript.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/shippanda"><img src="https://img.shields.io/npm/v/shippanda?style=flat-square&color=1a7f37&label=npm" alt="npm version"></a>
  <a href="https://github.com/nitin33singh/shippanda/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/nitin33singh/shippanda/ci.yml?branch=main&style=flat-square&label=CI" alt="CI status"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A520-1f2328?style=flat-square" alt="Node.js 20 or newer">
  <img src="https://img.shields.io/badge/verdicts-no%20AI%2C%20just%20evidence-1f2328?style=flat-square" alt="Verdicts: no AI, just evidence">
  <img src="https://img.shields.io/badge/data-stays%20on%20your%20machine-1f2328?style=flat-square" alt="Your data stays on your machine">
  <a href="https://github.com/nitin33singh/shippanda/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-1f2328?style=flat-square" alt="MIT license"></a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/nitin33singh/shippanda/main/assets/hero.svg" width="880" alt="Super intelligent: reuses your code, checks your spec, gets a fresh second review. Quality code: tests after the last edit, no leaked keys, a real merge gate. Fewer tokens and less money: carry a one-thousand-token task capsule instead of a 160 thousand token transcript.">
</p>

<p align="center">
  <a href="#-try-it-in-30-seconds">Try it</a> ·
  <a href="#-fewer-tokens-less-money">Save tokens</a> ·
  <a href="#-hand-it-a-whole-task">Run a task</a> ·
  <a href="#-what-it-catches">What it catches</a> ·
  <a href="#-how-it-works">How it works</a> ·
  <a href="https://github.com/nitin33singh/shippanda/blob/main/docs/guide.md">Guide</a>
</p>

---

## 🐼 Three promises, kept by rules

Coding agents are fast, but they forget, repeat themselves and say "done" too early, and every long session costs more than it should. ShipPanda fixes that without asking the agent nicely: it checks the work and steers the session.

| | |
|:---:|---|
| 🧠<br>**Super intelligent** | Before writing anything, the agent is pointed to the functions and libraries you **already have**. Your spec's acceptance criteria (Spec Kit, OpenSpec, Kiro or your own) travel with the task, and a **fresh reviewer** judges the result from the diff, not from the agent's own story. |
| ✅<br>**Quality code** | Every "tests pass" is checked against what **really ran after the last edit**. Copied code, leaked keys, lint and type errors go straight back to the agent while they're cheap to fix. Hand it a whole task and it **keeps the agent working until ShipPanda's own checks pass**, and a **merge gate** holds the pull request until it's proven. |
| 💸<br>**Fewer tokens, less money** | Every call re-sends the whole conversation. ShipPanda saves the task to a **~1k-token capsule** and the session restarts lean on its own, instead of paying for a 160k transcript on every step. A session that **crashes or hits a usage limit** picks up from a short note, not the whole old conversation, and every task run has a **hard budget**. |

## ⚡ Try it in 30 seconds

```sh
npx shippanda verify    # were the agent's "tests pass" claims true?
npx shippanda check     # any copied code, leaked keys or lint errors in what changed?
npx shippanda stats     # where do your tokens and money go?
```

No account, no config, no API key. Nothing leaves your machine.

## 💸 Fewer tokens, less money

Long agent sessions get expensive: every single call re-sends the whole conversation. At 160k tokens of context, each step pays for 160k tokens of input, even to fix a typo.

ShipPanda keeps the task, not the transcript:

1. When the context gets large, the agent is asked once to save the task to a **capsule**, a small file in your repo with the goal, next steps and decisions. ShipPanda adds a map of the files it touched.
2. Claude Code compacts the session on its own (one setting, added by `shippanda init`), and ShipPanda keeps that summary to a few lines, since the capsule holds the task.
3. The capsule loads straight back in, about a thousand tokens instead of the whole history, and the agent carries on. No `/clear` to type, though you still can.

Files that changed since the capsule was saved are flagged, so the agent never works from a stale picture.

**When a session breaks off** (a crash, a closed terminal, a usage limit), the next one starts with a few lines on where it stopped: the files it changed and didn't commit, the check that was failing, the claims nobody proved. ShipPanda reads that from the old session's log on your machine, with no model call, so you don't need to reload the whole old conversation.

**For whole tasks,** [`shippanda run`](#-hand-it-a-whole-task) works in small, fresh sessions from the start, within a budget you set.

**Before coding,** `shippanda capsule new --task "…"` also lists existing functions and installed libraries that match the task, so the agent starts from code it can reuse instead of exploring.

Run `npx shippanda stats` to see what restarting would have saved on your own sessions. It replays them and charges every cost of a restart: saving the task, re-reading files, and rebuilding the prompt cache.

## 🏃 Hand it a whole task

```sh
shippanda run "Rate-limit /login: 5 failures per 15 min per IP" --budget 5
```

ShipPanda drives Claude Code for you and keeps going until the work is **proven**, not until the agent says it's done:

1. **Small, fresh sessions.** Each attempt starts from the task capsule, never from a long transcript.
2. **ShipPanda checks the result itself.** After each attempt it runs your tests, typecheck, lint and build with your project's own commands, checks the agent's claims, and runs the quality gate.
3. **What still fails goes to the next attempt**, as a short list. No re-explaining, no re-exploring.
4. **It stops when everything passes,** or when the attempts or the budget run out.

```
ShipPanda run: up to 4 attempt(s), budget $5.00
Attempt 1/4: a fresh session from the capsule, up to $2.50…
  the agent finished · $0.84 · 252s
  Checking the result…
  ShipPanda runs test: npm test
  1 problem(s) left:
   - test: fails (failed at 14:31:05)
Attempt 2/4: a fresh session from the capsule, up to $2.08…
  the agent finished · $0.39 · 110s
  Checking the result…
  ShipPanda runs test: npm test
  ✔ All checks pass.

ShipPanda run: done ✔ · 2 attempt(s) · $1.23 of $5.00
```

- **A hard budget.** `--budget` is required, and the run never spends more. While more attempts remain, one attempt may use at most half of what's left, so a single crash can't take it all.
- **Crashes and usage limits don't start you over.** A crash restarts from the capsule; a usage limit pauses the run (or waits with `--wait-on-limit`) instead of burning attempts.
- **Every run is recorded** with the cost, tokens and outcome of each attempt, so you can see what a task really cost.
- **Your permissions stay yours.** The agent can only do what your Claude Code permissions allow; ShipPanda never turns those checks off. The [guide](https://github.com/nitin33singh/shippanda/blob/main/docs/guide.md#long-tasks-shippanda-run) shows how to allow your test commands.

<sup>Example output. Uses Claude Code in headless mode (`claude -p`), with your own account.</sup>

## 🎯 What it catches

| | | |
|:---:|---|---|
| 🧪 | **"Tests pass" that isn't true** | Tests that ran *before* the last edit, only one file, a filtered run, a failure hidden behind `\| tail`. |
| 🎯 | **"Done" that doesn't meet the brief** | Each acceptance criterion is checked against the test that proves it, and whether that test passed after the last change. Already writing specs in Spec Kit, OpenSpec or Kiro? Their criteria are imported. |
| 🏗️ | **Checks CI will run, but the agent didn't** | Compares with your real CI: GitHub Actions, GitLab, CircleCI, Bitbucket, Azure, Jenkins and more. |
| ♻️ | **Copied code** | New code that repeats something already in your repo, even with every name changed. It tells the agent which function to reuse. |
| 🔑 | **Leaked secrets** | API keys, tokens, private keys and passwords in URLs, caught the moment they're written. Never printed back. |
| 🧹 | **Lint and type errors** | Runs the linters, type checkers and scanners your project already uses (ESLint, Ruff, tsc, mypy, PHPStan, Semgrep and more) on the changed code. |
| 🔁 | **"Fixed the bug" without proof** | `shippanda prove <test>` runs the test on the code from before the task and on the code now. Proven only if it fails before and passes now. |
| ▶️ | **Checks nobody ran** | `shippanda verify --rerun` runs your project's own test, lint, typecheck or build command for any claim the log can't prove, and judges again. |
| 👀 | **Bugs a second pair of eyes would catch** | Hands an independent reviewer the task, the diff and the findings (never the agent's own story), and holds the merge on serious findings. |
| 📦 | **Vulnerable dependencies** | Optional audit with npm audit, pip-audit, composer audit or osv-scanner before merging. |
| 🧠 | **Sessions that forgot the task** | A small task capsule reloads in every new session, so the agent picks up where it left off. |
| 💥 | **Sessions that broke off** | After a crash, a closed terminal or a usage limit, the next session is told what was left unfinished: uncommitted files, the failing check, the unproven claims. Read from the log, no model call. |
| 🏁 | **"Done" when it isn't** | `shippanda run` doesn't take the agent's word for it: it re-runs your checks itself and sends the agent back until they pass. |
| 🔍 | **Changes nobody asked for** | Files the task doesn't explain are flagged for the reviewer. |

Every verdict comes from evidence: ✅ **verified**, ❌ **contradicted**, ⚠️ **unverified**. ShipPanda **never gives a ✅ without proof.**

## 📨 Hand off with proof

```sh
npx shippanda pr --post          # a receipt on your pull request
npx shippanda review --run "claude -p"   # a fresh, independent review
```

**The receipt** gives reviewers the task, what the agent's session actually proves, what the quality gate found, and any changes the task doesn't explain, in one screen.

**The review brief** gives a second reviewer the task, the findings and the diff, but not the coding agent's conversation, so it judges the result fresh and reads a fraction of the tokens.

**The merge gate** puts it all in one decision. `npx shippanda ship` fails on leaked secrets, lint errors, failing acceptance-criterion tests and contradicted claims, and warns on what's unproven. Add it to every pull request with the GitHub Action:

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
- uses: nitin33singh/shippanda@v0
  with:
    comment: true   # post the receipt on the PR
```

## 🔄 How it works

<p align="center">
  <img src="https://raw.githubusercontent.com/nitin33singh/shippanda/main/assets/flow.svg" width="880" alt="1. Every edit: copied code, leaked keys and lint errors go straight back to the agent. 2. When the agent says done: every tests-pass claim is checked against what really ran, and when. 3. CI gate: the same checks run in CI, so nothing slips through to main.">
</p>

**Set it up in Claude Code** with the plugin. It brings the hooks and a short workflow skill:

```text
/plugin install shippanda --marketplace nitin33singh/shippanda
```

Then, in your repo:

```sh
npx shippanda init --auto-restart   # a few lines in CLAUDE.md, plus automatic lean restarts
```

`init` adds six lines to `CLAUDE.md` (or `AGENTS.md`, if that's what you use) that point the agent at ShipPanda's checks, so it gets things right the first time instead of being sent back. `--auto-restart` turns on the one setting a plugin can't: Claude Code compacting on its own, so long sessions restart lean from the capsule. The hooks and the merge gate stay the real check; the skill and rules just save a round trip.

<details>
<summary>Without the plugin</summary>

```sh
npm i -g shippanda
shippanda init --hooks --skill   # rules, hooks, automatic restarts and the skill, in .claude/
```

`init --hooks` merges into your `.claude/settings.json` and keeps everything already there. Add `--user` to set it up for all your projects in `~/.claude`. Or print the snippet with `shippanda hook config` and paste it yourself.

</details>

- **When a session starts,** the task capsule loads, so the agent knows what it's doing without re-exploring. If the last session broke off, a short note says where it stopped.
- **After every edit,** real problems go straight back to the agent, while they're still cheap to fix. A duplicate is a friendly heads-up, mentioned once.
- **When it says "done",** a claim your logs contradict sends it back to work, and a large session saves the task so you can restart lean. It never blocks twice in a row, so it can't trap your agent in a loop.
- **In CI,** `npx shippanda check --base origin/main` fails the build on anything that must be fixed.

## 👀 See it in action

<details>
<summary><b><code>shippanda verify</code></b>: is "done" really done?</summary>

```
Agent claims (from its final message)
  ❌ "Tests pass."
      stale: last ran 13:58:40, before the last code change (14:07:12)
  ⚠️ "Typecheck is clean."
      no typecheck run found in the session log

CI parity (what CI will run vs. what ran after the last change)
  ⚠️ npm run typecheck      typecheck: not run
  ⚠️ npm test               test: last ran 13:58:40, before the last code change (14:07:12)
  ✅ npm run lint           lint passed at 14:07:30, after the last change

Result: 1 contradicted · 3 unverified · 1 verified
```
</details>

<details>
<summary><b><code>shippanda check</code></b>: copied code, secrets and lint in what changed</summary>

```
ShipPanda check · 2 changed files · compared with main

✖ secret    src/invoice.ts:1  AWS access key (AKIA…) → move it to an environment variable or secret store
⚠ duplicate src/invoice.ts:2-10  formatInvoiceDate() has the same code as toDisplayDate() in src/utils/date.ts:1-9
            (with renamed names) → reuse toDisplayDate() instead, or extract a shared helper
✖ lint      src/api.php:14  php -l syntax: syntax error, unexpected token "}"

Result: 2 to fix · 1 warning   (checked: duplicates, secrets, php -l)
```
</details>

<details>
<summary><b><code>shippanda stats</code></b>: where your tokens and money go</summary>

How much context your agent carries on every call, what you spend on it, and how often "done" came without a fresh test run. That last number is usually a surprise.
</details>

<sup>Example output, shortened.</sup>

## 🧰 Works with your stack

<p>
  <img src="https://img.shields.io/badge/-JavaScript-F7DF1E?style=flat-square&logo=javascript&logoColor=black" alt="JavaScript">
  <img src="https://img.shields.io/badge/-TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/-Python-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python">
  <img src="https://img.shields.io/badge/-PHP-777BB4?style=flat-square&logo=php&logoColor=white" alt="PHP">
  <img src="https://img.shields.io/badge/-Go-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Go">
  <img src="https://img.shields.io/badge/-Rust-000000?style=flat-square&logo=rust&logoColor=white" alt="Rust">
  <img src="https://img.shields.io/badge/-Java-ED8B00?style=flat-square&logo=openjdk&logoColor=white" alt="Java">
  <img src="https://img.shields.io/badge/-Kotlin-7F52FF?style=flat-square&logo=kotlin&logoColor=white" alt="Kotlin">
  <img src="https://img.shields.io/badge/-.NET-512BD4?style=flat-square&logo=dotnet&logoColor=white" alt=".NET">
  <img src="https://img.shields.io/badge/-Ruby-CC342D?style=flat-square&logo=ruby&logoColor=white" alt="Ruby">
  <img src="https://img.shields.io/badge/-Swift-F05138?style=flat-square&logo=swift&logoColor=white" alt="Swift">
  <img src="https://img.shields.io/badge/-C%2FC%2B%2B-00599C?style=flat-square&logo=cplusplus&logoColor=white" alt="C and C++">
  <img src="https://img.shields.io/badge/-Elixir-4B275F?style=flat-square&logo=elixir&logoColor=white" alt="Elixir">
  <img src="https://img.shields.io/badge/-Dart-0175C2?style=flat-square&logo=dart&logoColor=white" alt="Dart">
</p>

It understands npm scripts, Makefiles, justfiles, Taskfiles and more. Something unusual? One line of `.shippanda.json` teaches it:

```json
{ "checks": { "test": ["./scripts/run-tests.sh"] } }
```

Anything it doesn't recognize shows as ⚠️ unverified, never as a false ✅.

## 🛡️ Built to be trusted

- **No AI verdicts.** Every result comes from rules and evidence, so the same log always gives the same answer. The optional reviewer is one you choose and run; its findings are shown as its own.
- **Never a ✅ without proof.** When it can't tell, it says so. A benchmark of labelled sessions runs on every change, and a wrong ✅ fails the build.
- **Nothing leaves your machine unless you say so.** No account, no uploads, no tracking. Only `pr --post` talks to GitHub, through your own `gh`, only `ship --audit` looks up advisory databases, and `run` starts Claude Code with your own account and permissions. Secrets are never printed, and your prompts and conversations never go into a capsule.
- **You set the spend.** `shippanda run` needs a budget and never goes over it. Commands from a repo's own config never run until you approve them.
- **Never in your way.** Hooks can't loop or crash your agent, and every finding can be accepted with a written reason.

## 📚 Learn more

The **[guide](https://github.com/nitin33singh/shippanda/blob/main/docs/guide.md)** covers every command and option, exactly how verdicts are decided, how duplicates are found, how memory works, all settings, and the [Capsule](https://github.com/nitin33singh/shippanda/blob/main/SPEC.md) task file. Works with Claude Code, and with Codex CLI sessions (experimental). Requires Node.js 20+.

## 🤝 Contributing

Found a wrong verdict, or a tool ShipPanda doesn't know yet? Contributions of every size are welcome, from a bug report to a new feature. Start with [CONTRIBUTING.md](https://github.com/nitin33singh/shippanda/blob/main/CONTRIBUTING.md); everyone is expected to follow the [Code of Conduct](https://github.com/nitin33singh/shippanda/blob/main/CODE_OF_CONDUCT.md).

## ⭐ Like it?

A star on GitHub, or telling a friend, helps more people find ShipPanda.

<p align="center"><sub>MIT licensed · made with 🐼 for everyone who has ever merged a "done" that wasn't</sub></p>
