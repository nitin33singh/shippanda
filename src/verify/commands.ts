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

const CHECK_RULES: Array<[CommandClass, RegExp]> = [
  [
    "test",
    anchored(
      String.raw`${BIN}(?:pytest|jest|vitest|mocha|phpunit|pest|rspec)|go test|cargo test|dotnet test|deno test|bun test|node --test|` +
        String.raw`${PM} (?:run )?test(?::\S+)?|make test|mvn (?:test|verify)|\.?/?gradlew? test|composer test|` +
        String.raw`python3? -m (?:pytest|unittest)|php (?:\S+/)?artisan test|(?:\S*/)?bin/(?:phpunit|pest)`,
    ),
  ],
  [
    "typecheck",
    anchored(
      String.raw`${BIN}tsc(?! -b)|${BIN}(?:mypy|pyright|phpstan|psalm)|cargo check|` +
        String.raw`${PM} (?:run )?(?:typecheck|type-check|check-types|tsc|lint:tsc)`,
    ),
  ],
  [
    "lint",
    anchored(
      String.raw`${BIN}eslint(?!.*--fix)|ruff check(?!.*--fix)|ruff(?= )(?!.*--fix)(?!.*format)|flake8|pylint|golangci-lint|cargo clippy|rubocop(?!.*-a)|php -l|` +
        String.raw`biome (?:check|lint)(?!.*--write)|${BIN}prettier (?:--check|-c)|${PM} (?:run )?lint(?::\S+)?(?!.*--fix)|make lint`,
    ),
  ],
  [
    "build",
    anchored(
      String.raw`${PM} (?:run )?build(?::\S+)?|cargo build|go build|make(?: build| all)?|mvn (?:package|install)|` +
        String.raw`\.?/?gradlew? build|dotnet build|tsc -b`,
    ),
  ],
];

const WRITE_RULE = anchored(
  String.raw`sed -i|perl -[a-z]*i|tee|mv|cp|rm|patch|git (?:apply|checkout --|restore|stash pop|am)|` +
    String.raw`${BIN}prettier (?:.*--write|-w)|${BIN}eslint .*--fix|ruff (?:format|.*--fix)|black|gofmt -w|` +
    String.raw`${PM} (?:run )?(?:format|fmt|lint:fix)|rubocop -a`,
);
const READ_RULE = anchored(
  String.raw`cat|grep|egrep|rg|find|ls|head|tail|sed -n|awk|wc|tree|less|stat|file|jq|` +
    String.raw`git (?:log|show|diff|status|grep|ls-files|blame|branch)`,
);
const SCRIPT_WRITES = /\.write\(|open\([^)]*['"][wa]b?['"]|write_text\(|writeFileSync|fs\.writeFile|File\.write/;
const WRAPPERS = /^(?:cd\s+\S+|time|nice|env|npx|bunx|pnpm exec|yarn exec|(?:[A-Z_][A-Z0-9_]*=\S*))\s+/;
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
  const paths = seg.split(/\s+/).slice(1).filter((a) => /[/.]/.test(a) && !a.startsWith("-") && !/^\d*>/.test(a));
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
const looksLikePath = (a: string) =>
  PATHLIKE.test(a) && (a.includes("/") || (/\.\w{1,8}$/.test(a) && !a.includes("@")));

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
export function isPartialTestRun(cmd: string): boolean {
  const { shell } = strip(cmd);
  const test = segments(shell).find((s) => classifySegment(s, "", "") === "test") ?? "";
  return /(?:\s-k\s|--testPathPattern|--testNamePattern|\s-t\s|\s-run\s|--filter\b|::|\.(?:test|spec)\.[cm]?[jt]sx?\b|\btest_\w+\.py\b|_test\.go\b|Test\.php\b|\btests?\/\S*\.(?:py|php|[cm]?[jt]sx?|go|rb)\b)/.test(
    test + " ",
  );
}
