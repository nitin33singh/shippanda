# Security policy

## Reporting a vulnerability

Please **don't** open a public issue for security problems.

Report them privately through GitHub instead: go to the [Security tab](https://github.com/nitin33singh/shippanda/security) and choose **Report a vulnerability**. You'll get a reply as soon as possible, usually within a week, and you'll be credited in the fix unless you'd rather not be.

Examples of what counts:

- ShipPanda printing a secret, a prompt or command output it should have hidden;
- any way for ShipPanda to send data off your machine;
- a crafted session log, CI file or config that makes ShipPanda run commands or write files it shouldn't.

## What ShipPanda runs on your machine

ShipPanda mostly reads: session logs, diffs and your repo's config files. It runs a program only in these cases:

- **Your repo's own tools** after an edit or in `check` and `ship`: `git`, and linters, type checkers and scanners the repo has installed locally (for example `node_modules/.bin/eslint`, `tsc`, `vendor/bin/phpstan`) or that are on your `PATH`. That's the same trust you give the repo when you run `npm install` or `npm test` in it, so use ShipPanda's hooks only in repos you'd run that way.
- **Your project's check commands** with `verify --rerun`, and the test command with `prove`. You start both yourself. The commands come from your repo's CI config, task files and `.shippanda.json`, never from the agent's log.
- **A reviewer command** with `review` or when the agent stops. A command from a repo's `.shippanda.json` runs only after you approve it with `shippanda review --trust`, in your own terminal; a command from your own settings always runs. See the [guide](docs/guide.md#handoff-shippanda-pr-and-shippanda-review).
- **`gh`**, when you pass `--post`; **npm audit and similar tools**, when you pass `--audit`. These are the only steps that go online.

- **Claude Code itself**, with `shippanda run`, in headless mode, using your own Claude Code permissions and the budget you set. ShipPanda never turns permission checks off.

The Claude Code plugin runs the installed `shippanda`, or downloads it from npm with `npx` if it isn't installed.

## Supported versions

Fixes go into the latest release. Please upgrade with `npm i -g shippanda@latest`.
