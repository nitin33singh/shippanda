# ShipPanda 🐼

### Your coding agent says "all tests pass". ShipPanda checks.

You know the moment. The agent wraps up with a cheerful summary:

> ✅ Implemented rate limiting. All tests pass and the build is green!

You merge. CI goes red.

What happened? The tests ran, then the agent made "one small fix" and never re-ran them. Or it ran a single test file. Or it piped the output through `tail`, so the exit code it saw was `tail`'s, not the tests'. Or the typecheck your CI runs never ran at all.

The agent wasn't lying on purpose. It just never checked. **ShipPanda does.**

```
$ npx shippanda verify

Agent claims (from its final message)
  ❌ "All tests pass and the build is green."
      stale: last ran 13:58:40, before the last code change (14:07:12)
  ⚠️ "Typecheck is clean."
      no typecheck run found in the session log

CI parity (what CI will run vs. what ran after the last change)
  ⚠️ npm run typecheck      typecheck: not run
  ⚠️ npm test               test: last ran 13:58:40, before the last code change (14:07:12)
  ✅ npm run lint           lint passed at 14:07:30, after the last change

Result: 1 contradicted · 3 unverified · 1 verified
```
<sup>Example output, shortened.</sup>

It reads your local agent session log, works out what *actually* happened and in what order, and gives each claim a verdict:

- ✅ **Verified:** a full run passed *after* the last code change.
- ❌ **Contradicted:** it failed, or the code changed after it passed.
- ⚠️ **Unverified:** it never ran, only part of it ran, or the result can't be known.

No AI is used for verdicts: every one comes from what's in the log, and **it never gives a ✅ without evidence.**

## Try it in 30 seconds

Inside a repo where you've used Claude Code:

```sh
npx shippanda verify
```

That's it. No account, no config, no API key. Everything runs on your machine and nothing is uploaded.

## Catch it before the agent says "done"

Add ShipPanda as a Claude Code **hook**, and the agent can't finish with a claim the log contradicts. It gets told what's wrong and keeps working:

> ShipPanda: your final message doesn't match what actually ran after your last code change.
> – You said "All tests pass", but the tests last ran 13:58:40, before the last code change (14:07:12).
> Run the full checks now (…), fix any failures, then report the real results.

```sh
npm i -g shippanda
shippanda hook config     # prints the snippet to paste into .claude/settings.json
```

The same snippet also turns on the per-edit check described below.

It never blocks twice in a row, so it can't trap your agent in a loop.

## Stop copy-paste and leaked keys while the agent writes

Agents love writing code from scratch. You already have `toDisplayDate()` in `utils/date.ts`, and five minutes later there's a brand-new `formatInvoiceDate()` doing the same thing under different names. Nobody notices until there are four of them.

ShipPanda checks every edit the moment the agent makes it:

```
$ npx shippanda check

ShipPanda check · 2 changed files · compared with main

✖ secret    src/invoice.ts:1  AWS access key (AKIA…) → move it to an environment variable or secret store
⚠ duplicate src/invoice.ts:2-10  formatInvoiceDate() has the same code as toDisplayDate() in src/utils/date.ts:1-9
            (with renamed names) → reuse toDisplayDate() instead, or extract a shared helper
✖ lint      src/api.php:14  php -l syntax: syntax error, unexpected token "}"

Result: 2 to fix · 1 warning   (checked: duplicates, secrets, php -l)
```
<sup>Example output, shortened.</sup>

- **Reuse first:** finds code that copies something already in your repo, even with every variable renamed, and points to the original.
- **No leaked keys:** catches API keys, tokens, private keys and passwords in URLs, without ever printing them.
- **Your own rules:** runs the linters and scanners your project already uses (ESLint, Ruff, ShellCheck, PHP, gitleaks, Semgrep) on the changed lines only.

It only looks at what *changed*, so years of old code don't bury the one new problem. Boilerplate like imports, getters and test setup is left alone.

As a hook, the agent hears about it right after the edit, while it can still fix it cheaply. Real problems stop it; a duplicate is a friendly heads-up, mentioned once. In CI, `shippanda check` fails the build on anything that must be fixed.

## See where your tokens go

```sh
npx shippanda stats
```

A quick look at your own habits, from your local logs: how much context your agent drags along on every call, where your money goes, and how often "done" came without a fresh test run. That last number is usually a surprise.

## Works with your stack

JavaScript, TypeScript, Python, PHP, Go, Rust, Java, Kotlin, .NET, Ruby, Swift, C/C++, Elixir, Dart and more. It understands npm scripts, Makefiles, justfiles and friends, and compares against what your CI will really run: GitHub Actions, GitLab, CircleCI, Bitbucket, Azure, Jenkins and others.

Using something unusual? Tell it in a one-line `.shippanda.json`. The same file lets you accept a finding, with a written reason:

```json
{ "checks": { "test": ["./scripts/run-tests.sh"] } }
```

Anything it doesn't recognize shows as ⚠️ unverified, never as a false ✅.

## Learn more

The **[guide](https://github.com/nitin33singh/shippanda/blob/main/docs/guide.md)** covers every command and option, exactly how verdicts are decided, the full list of supported tools, `.shippanda.json`, and the optional [Capsule](https://github.com/nitin33singh/shippanda/blob/main/SPEC.md) task file.

Works with Claude Code today. Requires Node.js 20+.

## Privacy

Your session logs never leave your machine. ShipPanda prints commands with secrets redacted, and never prints your prompts or your commands' output.

## Contributing

Found a wrong verdict, or a tool ShipPanda doesn't know yet? Contributions of every size are welcome, from a bug report to a new feature. Start with [CONTRIBUTING.md](https://github.com/nitin33singh/shippanda/blob/main/CONTRIBUTING.md); everyone is expected to follow the [Code of Conduct](https://github.com/nitin33singh/shippanda/blob/main/CODE_OF_CONDUCT.md).

## Like it?

A ⭐ on GitHub or telling a friend helps more people find ShipPanda.

## License

[MIT](https://github.com/nitin33singh/shippanda/blob/main/LICENSE)
