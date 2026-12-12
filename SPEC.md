# Capsule format, version 1 (draft)

A **Capsule** is a small Markdown file that carries one coding task across sessions, agents and reviewers: its intent, the minimal context needed, the decisions made, and the evidence that the work is done.

Status: draft. Breaking changes are possible until 1.0 of ShipPanda.

## 1. File

- Location: `.capsule/<id>.capsule.md` in the repository, one file per task (usually one per branch).
- Encoding: UTF-8 Markdown with YAML front matter.
- After merge, tools may move the file to `.capsule/archive/`.

## 2. Front matter

Validated by [`schema/capsule-1.json`](schema/capsule-1.json).

| Key | Required | Type | Meaning |
|---|---|---|---|
| `capsule` | yes | `1` | Format version |
| `id` | yes | slug `^[a-z0-9][a-z0-9-]{0,63}$` | Stable task id |
| `task` | yes | string (≤200) | One-line task title |
| `branch` | no | string | Git branch |
| `base` | no | hex 7–40 | Commit the task started from |
| `source` | no | string | Origin of intent: spec path (Spec Kit, OpenSpec, Kiro) or issue URL |
| `budget` | no | integer 100–20000 (default 800) | Max tokens when loaded into an agent |
| `status` | no | `draft` \| `in-progress` \| `verified` \| `shipped` | Lifecycle state |

Unknown keys are allowed and must be preserved by tools.

## 3. Sections

Level-2 headings (`## Name`). `Intent` is required; the others are optional. Order is not significant. Unknown sections are allowed (linters warn).

### 3.1 `## Intent`

Free text plus acceptance criteria:

```
- [<ID>] <criterion text>
```

`<ID>` matches `[A-Za-z][\w.-]*` and is unique within the file (e.g. `AC1`, `REQ-3`). Criteria imported from a spec keep their source ids. Criteria should be testable.

**Linking a criterion to its tests.** A test proves a criterion when the test's source mentions the id as a whole, case-sensitive word, such as `it("AC1: blocks after 5 failures", …)` or a `# AC1` comment (`AC10` doesn't match `AC1`), or when the criterion names it with a hint: `(test: "blocks after 5 failures")` for a test name, or `(test: login.test.ts)` for a file. Tools must link by plain text only, so anyone can see why a criterion counts as covered.

### 3.1a `## Next`

The concrete next steps, in order, as a plain list. Written by the agent or a person, and kept current as work moves on. Loaded into new sessions right after `Intent`.

### 3.2 `## Context`

Items the agent should start from instead of exploring. Each item is one of:

```
- ref <path>@<hash8> — <summary>
- ref <path>#<symbol>@<hash8> — <summary>
- ref <path>:L<start>-L<end>@<hash8> — <summary>
- dep <package>@<range> — <note>
- cmd <kind>: <command>
```

- `hash8`: the first 8 lowercase hex characters of the SHA-256 of the referenced source text (the whole file, the symbol's source, or the line range), after normalizing line endings to `\n` and trimming trailing whitespace on each line. A symbol's source runs from its declaration to the line before the next declaration in the file.
- On load, tools recompute hashes. A mismatch marks the reference **stale**: it must be re-summarized or dropped, never loaded as current.
- `dep` entries name dependencies **already installed** in the project.
- `cmd` kinds include `test`, `build`, `typecheck`, `lint`, `ci`. Commands are data for comparison; tools must not execute them from the capsule.

Other list items are allowed but are treated as plain text and never hash-checked (linters warn).

### 3.3 `## Decisions`

Append-only list:

```
- D<n> <decision> — <why>. (<session>)
```

A decision that replaces another names it, e.g. `- D4 Use per-account limit only — supersedes D1; … (s3)`.

### 3.4 `## Evidence`

Written by verification tools, not by hand:

```
- <subject> <status> <detail>
```

- `subject`: a criterion id, `claim`, `drift`, a path, or another tool-defined subject. ShipPanda also writes `security`, `quality` and `reuse` (results of its checks on the changed code) and `review` (findings of an independent reviewer for the current diff).
- `status`: `✅` verified · `⚠️` unverified · `❌` contradicted · `🔍` drift / needs attention.
- Each item should cite its evidence (run, session, file:line).
- **Rule:** tools must never write ✅ without evidence. Unknown results are ⚠️.

### 3.5 `## Sessions`

Free-form list of agent sessions that worked on the task, referenced as `s1`, `s2`, … from decisions and evidence.

## 4. Loading

When loading a capsule into an agent, tools render `Intent`, `Next`, `Decisions`, `Context` (after the staleness check) and open `Evidence` items, and summarize older `Decisions` until the result fits `budget`.

## 5. Privacy

Capsules are committed to the repository. Tools must not write transcripts, prompts, secrets or command output beyond short, redacted evidence details into a capsule.

## 6. Example

See [`examples/login-rate-limit.capsule.md`](examples/login-rate-limit.capsule.md).
