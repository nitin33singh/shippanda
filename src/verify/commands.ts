/**
 * Classifies shell commands an agent ran: checks (test/typecheck/lint/build),
 * file writes, exploration reads, or other. Commands are split into segments
 * (&&, ||, ;, |, newlines); heredoc bodies and quoted strings are ignored, so a
 * script that merely *mentions* "vitest" is not mistaken for a test run.
 */

export type CommandClass = "test" | "typecheck" | "lint" | "build" | "write" | "read" | "other";
export const CHECK_CLASSES: ReadonlySet<CommandClass> = new Set(["test", "typecheck", "lint", "build"]);

const PM = "(?:npm|pnpm|yarn|bun)";
/** Optional package-manager or path prefix before a binary: `yarn eslint`, `vendor/bin/phpunit`. */
const BIN = String.raw`(?:${PM} (?:run |exec )?|\S*/)?`;
const anchored = (body: string) => new RegExp(String.raw`^(?:${body})(?:\s|$)`);

const MVN = String.raw`\.?/?mvnw?(?: -\S+)*(?: clean)?`;
const GRADLE = String.raw`\.?/?gradlew?(?: -\S+)*(?: clean)?`;
const MONO = String.raw`(?:nx(?: run-many| affected)?|turbo(?: run)?|lerna run)(?: -\S+)*`;

const CHECK_RULES: Array<[CommandClass, RegExp]> = [
  [
    "test",
    anchored(
      [
        String.raw`${BIN}(?:pytest|py\.test|jest|vitest|mocha|ava|tap|karma|jasmine|phpunit|pest|paratest|rspec|unittest|nose2|tox|nox|bats|busted)`,
        String.raw`${BIN}(?:playwright test|cypress run)`,
        String.raw`go test|cargo (?:test|nextest run)|dotnet test|deno test|bun test|node --test`,
        String.raw`${PM} (?:run )?(?:test|e2e)(?::\S+)?|make (?:test|check)|composer test`,
        String.raw`${MVN} (?:test|verify)|${GRADLE} (?:\S*:)?(?:test|check|\w+UnitTest|connected\w*Test)\w*`,
        String.raw`python3? -m (?:pytest|unittest)|(?:python3? )?(?:\./)?manage\.py test|php (?:\S+/)?artisan test|(?:\S*/)?bin/(?:phpunit|pest|rspec)`,
        String.raw`(?:rake|rails|bin/rails)(?: test| spec)(?::\S+)?|swift test|xcodebuild(?: \S+)* test(?:-without-building)?`,
        String.raw`ctest|mix test|flutter test|dart test|sbt(?: \S+)* (?:\S+/)?test|lein test|stack test|cabal test|zig build test|dbt test`,
        String.raw`${MONO} (?:test|e2e)(?::\S+)?|nx (?:run-many|affected)(?: \S+)* (?:-t|--targets?)[ =](?:test|e2e)\S*`,
      ].join("|"),
    ),
  ],
  [
    "typecheck",
    anchored(
      [
        String.raw`${BIN}(?:tsc|vue-tsc)(?! -b)|${BIN}(?:mypy|pyright|basedpyright|pytype|phpstan|psalm|svelte-check)|${BIN}flow(?: check)?`,
        String.raw`astro check|cargo check|go vet|mix dialyzer|srb tc|flutter analyze|dart analyze|terraform validate`,
        String.raw`${PM} (?:run )?(?:typecheck|type-check|check-types|types|tsc|lint:tsc)(?::\S+)?`,
        String.raw`${MONO} (?:typecheck|type-check|check-types|tsc)|nx (?:run-many|affected)(?: \S+)* (?:-t|--targets?)[ =](?:typecheck|type-check|tsc)\S*`,
      ].join("|"),
    ),
  ],
  [
    "lint",
    anchored(
      [
        String.raw`${BIN}(?:eslint|oxlint|stylelint|xo)(?!.*--fix)|${BIN}prettier (?:--check|-c)|biome (?:check|lint|ci)(?!.*--write)`,
        String.raw`ruff check(?!.*--fix)|ruff format --check|ruff(?= )(?!.*--fix)(?!.*format)|black (?:--check|--diff)|isort (?:--check|-c)|flake8|pylint|bandit`,
        String.raw`golangci-lint|staticcheck|gofmt -l|cargo clippy|cargo fmt(?: --)? --check`,
        String.raw`rubocop(?!.*\s-[aA])|standardrb(?!.*--fix)|php -l|phpcs|php-cs-fixer\b.*--dry-run`,
        String.raw`shellcheck|hadolint|ktlint(?!.*\s-F)|detekt|swiftlint|clang-tidy|cpplint|tflint|terraform fmt -check|sqlfluff lint|yamllint|actionlint|markdownlint`,
        String.raw`mix credo|mix format --check-formatted|dotnet format\b.*--verify-no-changes`,
        String.raw`${GRADLE} (?:\S*:)?(?:lint|ktlintCheck|detekt|spotlessCheck|checkstyle)\w*|${MVN}(?: \S+)* (?:checkstyle:check|spotless:check)`,
        String.raw`${PM} (?:run )?lint(?::\S+)?(?!.*--fix)|make lint|${MONO} lint(?::\S+)?|nx (?:run-many|affected)(?: \S+)* (?:-t|--targets?)[ =]lint\S*`,
      ].join("|"),
    ),
  ],
  [
    "build",
    anchored(
      [
        String.raw`${PM} (?:run )?build(?::\S+)?|cargo build|go build|make(?:(?: -\S+)* (?:build|all)|(?: -\S+)*$)|dotnet (?:build|publish)|tsc -b`,
        String.raw`${MVN} (?:package|install|compile)|${GRADLE} (?:\S*:)?(?:build|assemble|compile)\w*`,
        String.raw`cmake --build|ninja|swift build|xcodebuild(?!.*\btest\b)|mix compile|flutter build|sbt(?: \S+)* compile|zig build|stack build|cabal build`,
        String.raw`${BIN}(?:vite|next|nuxt|astro|webpack|rollup|parcel) build|docker (?:build|compose build)`,
        String.raw`${MONO} build(?::\S+)?|nx (?:run-many|affected)(?: \S+)* (?:-t|--targets?)[ =]build\S*`,
      ].join("|"),
    ),
  ],
];

const WRITE_RULE = anchored(
  String.raw`sed -i|perl -[a-z]*i|tee|mv|cp|rm|patch|git (?:apply|checkout --|restore|stash pop|am)|` +
    String.raw`${BIN}prettier (?:.*--write|-w)|${BIN}eslint .*--fix|ruff (?:format|.*--fix)|black|gofmt -w|` +
    String.raw`${PM} (?:run )?(?:format|fmt|lint:fix)|rubocop -a`,
);
const READ_RULE = anchored(
  String.raw`cat|grep|egrep|rg|find|ls|head|tail|sed -n|awk|wc|tree|less|stat|file|jq|` + String.raw`git (?:log|show|diff|status|grep|ls-files|blame|branch)`,
);
const SCRIPT_WRITES = /\.write\(|open\([^)]*['"][wa]b?['"]|write_text\(|writeFileSync|fs\.writeFile|File\.write/;
const WRAPPERS =
  /^(?:cd\s+\S+|time|nice|env|sudo|npx|bunx|pnpm exec|yarn exec|pnpm dlx|uv run|poetry run|pipenv run|hatch run|rye run|bundle exec|xvfb-run(?:\s+-\S+)*|timeout\s+\d+\w?|(?:[A-Z_][A-Z0-9_]*=\S*))\s+/;
const REMOTE = /^(?:docker(?:-compose| compose)? (?:exec|run)|kubectl exec|ssh)\b/;

/** Removes heredoc bodies and quoted string contents; returns the bodies separately. */
function strip(cmd: string): { shell: string; bodies: string } {
  const lines = cmd.split("\n");
  const shell: string[] = [];
  const bodies: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    shell.push(line);
    const m = /<<-?\s*['"]?(\w+)['"]?/.exec(line);
    if (m) {
      const end = lines.findIndex((l, k) => k > i && l.trim() === m[1]);
      const stop = end < 0 ? lines.length : end;
      bodies.push(lines.slice(i + 1, stop).join("\n"));
      i = stop;
    }
  }
  const unquoted = shell
    .join("\n")
    .replace(/'[^']*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""');
  return { shell: unquoted, bodies: bodies.join("\n") };
}

const SEPARATORS = /(&&|\|\||;|\||\n|\$\(|\))/;

function segments(shell: string): string[] {
  return shell
    .split(SEPARATORS)
    .filter((_, i) => i % 2 === 0)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Strips leading `cd x`, `env`, `npx`, VAR=value and similar wrappers from a segment. */
export function unwrap(seg: string): string {
  let s = seg.replace(/^(?:if|then|do|else|!)\s+/, "");
  for (;;) {
    const next = s.replace(WRAPPERS, "");
    if (next === s) return s;
    s = next;
  }
}

const TEMP = String.raw`(?:/tmp/|/private/tmp/|/var/folders/|/dev/|\$TMPDIR|\$\{TMPDIR\}|''|"")`;

function writesViaRedirect(seg: string): boolean {
  return new RegExp(String.raw`(?:^|[^0-9&<>])>>?\s*(?!&|${TEMP})\S`).test(seg);
}

/** A write whose every path-like argument is a temp location doesn't touch the project. */
function onlyTempTargets(seg: string): boolean {
  const paths = seg
    .split(/\s+/)
    .slice(1)
    .filter((a) => /[/.]/.test(a) && !a.startsWith("-") && !/^\d*>/.test(a));
  return paths.length > 0 && paths.every((a) => new RegExp(`^${TEMP}`).test(a));
}

function classifySegment(rawSeg: string, bodies: string, raw: string): CommandClass {
  const seg = unwrap(rawSeg);
  // Commands run inside a container or remote host: look past the wrapper.
  const candidates = REMOTE.test(seg)
    ? seg
        .split(/\s+/)
        .map((_, i, parts) => parts.slice(i).join(" "))
        .slice(1)
    : [seg];
  for (const c of candidates) for (const [cls, rx] of CHECK_RULES) if (rx.test(c)) return cls;
  if (WRITE_RULE.test(seg) && !onlyTempTargets(seg)) return "write";
  if (writesViaRedirect(seg)) return "write";
  if (/^(?:python3?|node|ruby|perl|php)\b/.test(seg) && SCRIPT_WRITES.test(bodies)) return "write";
  if (/^(?:python3?|node|ruby|perl)\s+-[ce]\s/.test(seg) && SCRIPT_WRITES.test(raw)) return "write";
  if (READ_RULE.test(seg)) return "read";
  return "other";
}

export interface Segment {
  /** Segment text with heredoc bodies and quoted strings removed. */
  text: string;
  cls: CommandClass;
  /** Output is piped into another command, so the shell exit code is that command's. */
  pipedOut: boolean;
  /** Separator after this segment (`&&`, `||`, `;`, `|`, newline…), or null at the end. */
  sepAfter: string | null;
}

/** Splits a command into segments in execution order, with their classes. */
export function segmentsOf(cmd: string): Segment[] {
  const { shell, bodies } = strip(cmd);
  const parts = shell.split(SEPARATORS);
  const out: Segment[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const text = (parts[i] ?? "").trim();
    if (!text) continue;
    const sep = parts[i + 1] ?? null;
    out.push({ text, cls: classifySegment(text, bodies, cmd), pipedOut: sep === "|", sepAfter: sep });
  }
  // `git stash … && git stash pop` in one command restores the same files: not an edit.
  const pushed = out.findIndex((s) => STASH_PUSH.test(unwrap(s.text)));
  if (pushed >= 0) for (const s of out.slice(pushed + 1)) if (/^git stash pop\b/.test(unwrap(s.text))) s.cls = "other";
  return out;
}

const STASH_PUSH = /^git stash(?:\s+(?:push|save|-q|--quiet|-u|--include-untracked|-k|--keep-index))*$/;
const PATHLIKE = /^(?:~|\.{1,2})?\/?[\w.@~+-]+(?:\/[\w.@~+-]+)*$/;
const looksLikePath = (a: string) => PATHLIKE.test(a) && (a.includes("/") || (/\.\w{1,8}$/.test(a) && !a.includes("@")));

/** Files a write segment targets, when they can be read from the command. */
function segmentTargets(seg: string, bodies: string): string[] {
  const out: string[] = [];
  for (const m of seg.matchAll(/(?:^|[^0-9&<>])>>?\s*([^\s;&|<>]+)/g)) if (m[1] && !m[1].startsWith("&")) out.push(m[1]);
  const words = unwrap(seg).split(/\s+/);
  const head = words.slice(0, 2).join(" ");
  const args = words.slice(1).filter((a) => !a.startsWith("-") && a !== "''" && a !== '""' && !/^\d*>/.test(a));
  if (/^(?:cp|mv)$/.test(words[0] ?? "")) out.push(...args.slice(-1));
  else if (/^(?:rm|tee|touch)$/.test(words[0] ?? "") || /^sed -i|^perl -\w*i/.test(head)) out.push(...args.filter(looksLikePath));
  else if (/prettier|eslint|ruff|black|gofmt|rubocop/.test(head)) out.push(...args.filter(looksLikePath));
  else if (/^(?:python3?|node|ruby|perl|php)\b/.test(words[0] ?? "")) {
    for (const m of bodies.matchAll(/['"]([\w.~/@+-]+\.\w{1,8})['"]/g)) if (m[1] && looksLikePath(m[1])) out.push(m[1]);
  }
  return out.filter((p) => !/^(?:\/dev\/|\$)/.test(p));
}

/**
 * Write targets of a command, or null when it writes but the targets can't be
 * determined (callers must then assume it may have changed code).
 */
export function writeTargets(cmd: string): string[] | null {
  const { bodies } = strip(cmd);
  const writes = segmentsOf(cmd).filter((s) => s.cls === "write");
  if (writes.length === 0) return [];
  const targets = writes.map((s) => segmentTargets(s.text, bodies));
  return targets.some((t) => t.length === 0) ? null : [...new Set(targets.flat())];
}

/** `set -o pipefail` makes a pipeline fail when any part fails. */
export const hasPipefail = (cmd: string) => /\bset\s+-[a-z]*o\s+pipefail\b|\bset\s+-o\s+pipefail\b/.test(cmd);

/** Classes of each segment, in execution order. */
export function analyzeCommand(cmd: string): CommandClass[] {
  return segmentsOf(cmd).map((s) => s.cls);
}

const PRIORITY: CommandClass[] = ["test", "typecheck", "lint", "build", "write", "read", "other"];

/** The most significant class in the command (a check beats a write beats a read). */
export function classifyCommand(cmd: string): CommandClass {
  const classes = new Set(analyzeCommand(cmd));
  return PRIORITY.find((c) => classes.has(c)) ?? "other";
}

/** A test run limited to some tests or files. Partial runs can't prove "all tests pass". */
const PARTIAL = new RegExp(
  [
    String.raw`\s-k\s|--testPathPattern|--testNamePattern|\s-t\s|\s-run\s|--filter\b|--grep\b|\s-g\s|--tests\s|-Dtest=|\s-m\s|--only\b|-only-testing|\s-R\s|::`,
    String.raw`\.(?:test|spec)\.[cm]?[jt]sx?\b|\btest_\w+\.py\b|_test\.(?:go|dart|exs|py)\b|_spec\.rb\b|Test\.(?:php|java|kt|swift|cs)\b|Tests?\.(?:cs|swift)\b`,
    String.raw`\btests?\/\S*\.(?:py|php|[cm]?[jt]sx?|go|rb|exs|dart)\b|\bspec\/\S*\.rb\b`,
  ].join("|"),
);

export function isPartialTestRun(cmd: string): boolean {
  const { shell } = strip(cmd);
  const test = segments(shell).find((s) => classifySegment(s, "", "") === "test") ?? "";
  if (!test) return false;
  const t = `${unwrap(test).replace(/^python3?(?:\.\d+)? -m /, "")} `;
  // `go test ./internal/x` is one package; `go test ./...` is all of them.
  if (/^go test\b/.test(t) && !/\.\.\.|\s-run\s/.test(t)) return /\s\.?\.?\/\S/.test(t);
  // `cargo test some_name` filters by name.
  if (/^cargo (?:test|nextest run) (?!-)\S/.test(t)) return true;
  return PARTIAL.test(t);
}
