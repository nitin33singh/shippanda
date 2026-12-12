/**
 * Pass/fail signals in check output. Needed because agents often pipe checks
 * (`npm test 2>&1 | tail -20`), which makes the shell exit code the exit code
 * of `tail`, not of the tests.
 */

export type Signal = "pass" | "fail" | "unknown";

const FAIL: RegExp[] = [
  /\b[1-9]\d* (?:tests? )?(?:failed|failing)\b/i, // jest, vitest, pytest, mocha
  /\bTests?:\s+[1-9]\d* failed/i,
  /^\s*FAIL\s/m, // jest/vitest file line
  /^FAILURES!$/m, // phpunit
  /\b(?:Failures|Errors): [1-9]/, // phpunit summary
  /^--- FAIL:|^FAIL\t/m, // go test
  /\berror TS\d+:/, // tsc
  /Found [1-9]\d* errors?/, // tsc --build, mypy
  /✖ [1-9]\d* problems?/, // eslint
  /^error(?:\[E\d+\])?:/m, // rustc / cargo
  /\b[1-9]\d* errors? in \d+ files?\b/, // mypy
  /npm ERR!|ERR_PNPM_|error Command failed/,
  /Build failed|BUILD FAILED|Failed to compile/i,
  /AssertionError|Traceback \(most recent call last\)/,
];

const PASS: RegExp[] = [
  /\bTests?:\s+\d+ passed/i,
  /Test Files\s+\d+ passed/i,
  /\b\d+ passed\b/i,
  /^OK \(\d+ tests?/m, // phpunit
  /^ok\s+\S+/m, // go test
  /\bAll (?:tests|specs) passed\b/i,
  /Found 0 errors|\b0 errors?\b|no (?:type )?errors? found/i,
  /Compiled successfully|built in \d|Build succeeded|BUILD SUCCESSFUL/i,
  /^test result: ok\./m, // cargo test
];

export function outputSignal(text: string): Signal {
  if (!text) return "unknown";
  if (FAIL.some((rx) => rx.test(text))) return "fail";
  if (PASS.some((rx) => rx.test(text))) return "pass";
  return "unknown";
}
