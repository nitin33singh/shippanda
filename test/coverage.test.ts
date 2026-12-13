import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ciCommands, jenkinsCommands } from "../src/verify/ci.js";
import { isPartialTestRun } from "../src/verify/commands.js";
import { parseConfig, pathMatcher } from "../src/project/config.js";
import { outputSignal } from "../src/verify/output.js";
import { readScripts } from "../src/project/project.js";
import { checkClassesOf, isPartialTest } from "../src/verify/scripts.js";
import { parseJustfile, parseMakefile, parsePyprojectTasks, parseTaskfile } from "../src/verify/tasks.js";

const classes = (cmd: string, scripts = {}) => [...checkClassesOf(cmd, scripts)].sort().join("+") || "-";

describe("built-in check commands across languages", () => {
  it.each([
    // JS/TS
    ["npx playwright test", "test"],
    ["npx cypress run", "test"],
    ["nx test api", "test"],
    ["npx nx run-many -t test", "test"],
    ["nx affected --target=lint", "lint"],
    ["turbo run test", "test"],
    ["turbo build", "build"],
    ["npx vue-tsc --noEmit", "typecheck"],
    ["npx svelte-check", "typecheck"],
    ["npx stylelint '**/*.css'", "lint"],
    ["npx vite build", "build"],
    // Python
    ["uv run pytest", "test"],
    ["poetry run pytest -q", "test"],
    ["tox", "test"],
    ["python manage.py test", "test"],
    ["python -m pytest", "test"],
    ["uv run mypy src", "typecheck"],
    ["black --check .", "lint"],
    ["ruff format --check", "lint"],
    // Go / Rust
    ["go vet ./...", "typecheck"],
    ["cargo fmt --check", "lint"],
    ["cargo nextest run", "test"],
    // JVM
    ["mvn -q test", "test"],
    ["./mvnw clean verify", "test"],
    ["./gradlew :app:testDebugUnitTest", "test"],
    ["./gradlew ktlintCheck", "lint"],
    ["./gradlew assembleRelease", "build"],
    ["sbt test", "test"],
    // Ruby
    ["bundle exec rspec", "test"],
    ["bundle exec rake test", "test"],
    ["bin/rails test", "test"],
    ["bundle exec rubocop", "lint"],
    // Apple / C / C++
    ["swift test", "test"],
    ["xcodebuild test -scheme App", "test"],
    ["xcodebuild -scheme App build", "build"],
    ["swiftlint", "lint"],
    ["ctest --output-on-failure", "test"],
    ["cmake --build build", "build"],
    // Elixir / Dart / others
    ["mix test", "test"],
    ["mix credo --strict", "lint"],
    ["flutter test", "test"],
    ["flutter analyze", "typecheck"],
    ["dart test", "test"],
    ["dotnet format --verify-no-changes", "lint"],
    ["shellcheck scripts/*.sh", "lint"],
    ["terraform validate", "typecheck"],
    ["dbt test", "test"],
    // Not checks
    ["npm install", "-"],
    ["rubocop -A", "-"],
    ["ktlint -F", "-"],
    ["cargo fmt", "-"],
  ])("%s → %s", (cmd, want) => {
    expect(classes(cmd)).toBe(want);
  });
});

describe("partial test runs", () => {
  it.each([
    ["go test ./internal/auth", true],
    ["go test ./...", false],
    ["go test ./... -run TestLogin", true],
    ["cargo test login", true],
    ["cargo test", false],
    ["bundle exec rspec spec/models/user_spec.rb", true],
    ["mvn test -Dtest=UserTest", true],
    ["./gradlew test --tests 'com.x.UserTest'", true],
    ["mix test test/user_test.exs", true],
    ["python -m pytest", false],
    ["pytest -m slow", true],
    ["xcodebuild test -scheme App -only-testing:AppTests/LoginTests", true],
    ["npx playwright test --grep login", true],
    ["flutter test test/widget_test.dart", true],
  ])("%s → %s", (cmd, partial) => {
    expect(isPartialTestRun(cmd)).toBe(partial);
  });
});

describe("output signals for more runners", () => {
  it.each([
    ["12 examples, 2 failures", "fail"],
    ["12 examples, 0 failures", "pass"],
    ["Finished in 0.1 seconds\n8 tests, 1 failure", "fail"],
    ["8 tests, 0 failures", "pass"],
    ["[INFO] BUILD FAILURE", "fail"],
    ["[INFO] BUILD SUCCESS", "pass"],
    ["Failed!  - Failed:     2, Passed:    10", "fail"],
    ["Passed!  - Failed:     0, Passed:    12", "pass"],
    ["Executed 5 tests, with 1 failure (0 unexpected)", "fail"],
    ["Executed 5 tests, with 0 failures (0 unexpected)", "pass"],
    ["80% tests passed, 2 tests failed out of 10", "fail"],
    ["100% tests passed, 0 tests failed out of 10", "pass"],
    ["Some tests failed.", "fail"],
    ["00:02 +12: All tests passed!", "pass"],
    ["✖ 3 problems (0 errors, 3 warnings)", "fail"],
  ])("%s → %s", (text, sig) => {
    expect(outputSignal(text)).toBe(sig);
  });
});

describe("task files", () => {
  it("parses Makefile targets, prerequisites and recipes", () => {
    const m = parseMakefile("VAR := x\n.PHONY: ci test\nci: lint test\n\t@echo done\ntest:\n\tgo test ./...\nlint:\n\t-golangci-lint run \\\n\t  ./...\n");
    expect(m.ci).toBe("make lint\nmake test\necho done");
    expect(m.test).toBe("go test ./...");
    expect(classes("make ci", { "make:ci": m.ci!, "make:test": m.test!, "make:lint": m.lint! })).toBe("lint+test");
  });

  it("parses justfiles", () => {
    const j = parseJustfile('set shell := ["bash", "-c"]\n\ntest *args:\n    cargo test {{args}}\n\nci: lint test\n    @echo ok\n\nlint:\n    cargo clippy\n');
    expect(j.test).toBe("cargo test {{args}}");
    expect(classes("just ci", { "just:ci": j.ci!, "just:test": j.test!, "just:lint": j.lint! })).toBe("lint+test");
  });

  it("parses Taskfiles", () => {
    const t = parseTaskfile(
      "version: '3'\ntasks:\n  test:\n    cmds:\n      - go test ./...\n  ci:\n    deps: [lint]\n    cmds:\n      - task: test\n  lint: golangci-lint run\n",
    );
    expect(classes("task ci", { "task:ci": t.ci!, "task:test": t.test!, "task:lint": t.lint! })).toBe("lint+test");
  });

  it("parses pyproject task runners", () => {
    const p = parsePyprojectTasks('[tool.pdm.scripts]\ntest = "pytest -q"\n\n[tool.poe.tasks]\nlint = "ruff check ."\ncheck = ["lint", "test"]\n');
    expect(p["pdm:test"]).toBe("pytest -q");
    expect(classes("pdm run test", p)).toBe("test");
    expect(classes("poe lint", p)).toBe("lint");
  });

  it("falls back to well-known task names", () => {
    expect(classes("just typecheck")).toBe("typecheck");
    expect(classes("task lint")).toBe("lint");
    expect(classes("make deploy")).toBe("-");
  });

  it("reads every task source from a repo", () => {
    const root = mkdtempSync(join(tmpdir(), "shippanda-"));
    writeFileSync(join(root, "Makefile"), "check:\n\tcomposer phpstan\n");
    writeFileSync(join(root, "composer.json"), JSON.stringify({ scripts: { phpstan: "phpstan analyse", t: ["@phpunit"], phpunit: "phpunit" } }));
    writeFileSync(join(root, "deno.jsonc"), '{\n  // tasks\n  "tasks": { "lint": "deno lint", },\n}');
    writeFileSync(join(root, ".shippanda.json"), JSON.stringify({ checks: { test: ["./scripts/run-tests.sh"] } }));
    const s = readScripts(root, parseConfig(JSON.stringify({ checks: { test: ["./scripts/run-tests.sh"] } })).config);
    expect(classes("make check", s)).toBe("typecheck");
    expect(classes("composer t", s)).toBe("test");
    expect(s["deno:lint"]).toBe("deno lint");
    expect(classes("./scripts/run-tests.sh --ci", s)).toBe("test");
    expect(classes("bash ./scripts/run-tests.sh", s)).toBe("-");
  });
});

describe(".shippanda.json", () => {
  it("parses checks, ignorePaths and ci, reporting mistakes", () => {
    const { config, errors } = parseConfig(
      JSON.stringify({ checks: { test: ["mix test"], unit: ["x"] }, ignorePaths: ["generated/", 3], ci: "make ci", extra: 1 }),
    );
    expect(config.checks.test).toEqual(["mix test"]);
    expect(config.ignorePaths).toEqual(["generated/"]);
    expect(config.ci).toEqual(["make ci"]);
    expect(errors).toEqual([
      'unknown key "extra"',
      'unknown check "unit" (use test, typecheck, lint, build)',
      "ignorePaths must be a list of non-empty strings",
    ]);
    expect(parseConfig("{oops").errors[0]).toMatch(/not valid JSON/);
  });

  it("custom commands count as checks", () => {
    const s = readScripts(mkdtempSync(join(tmpdir(), "sp-")), parseConfig('{"checks":{"test":["mix test"],"lint":["./lint.sh"]}}').config);
    expect(classes("mix test --cover", s)).toBe("test");
    expect(classes("cd app && ./lint.sh", s)).toBe("lint");
    expect(isPartialTest("mix test test/a_test.exs", s)).toBe(true);
  });

  it("matches ignore patterns", () => {
    const m = pathMatcher(["generated/", "*.snap", "src/**/*.gen.ts", "schema.graphql"]);
    expect(m("generated/api.ts")).toBe(true);
    expect(m("packages/x/generated/api.ts")).toBe(true);
    expect(m("src/__snapshots__/a.test.ts.snap")).toBe(true);
    expect(m("src/api/types.gen.ts")).toBe(true);
    expect(m("api/schema.graphql")).toBe(true);
    expect(m("src/generated.ts")).toBe(false);
    expect(m("src/a.ts")).toBe(false);
  });
});

describe("CI systems", () => {
  const repo = (files: Record<string, string>) => {
    const root = mkdtempSync(join(tmpdir(), "sp-ci-"));
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(join(root, f, ".."), { recursive: true });
      writeFileSync(join(root, f), text);
    }
    return root;
  };
  const cmds = (root: string, extra: string[] = []) => ciCommands(root, {}, extra).map((c) => `${c.file}|${c.job}|${c.command}`);

  it("reads GitLab CI", () => {
    const root = repo({
      ".gitlab-ci.yml": "stages: [test]\nunit:\n  stage: test\n  before_script:\n    - npm ci\n  script:\n    - npm test\n    - npx eslint .\n",
    });
    expect(cmds(root)).toEqual([".gitlab-ci.yml|unit|npm test", ".gitlab-ci.yml|unit|npx eslint ."]);
  });

  it("reads CircleCI, Bitbucket and Azure", () => {
    const root = repo({
      ".circleci/config.yml":
        "jobs:\n  build:\n    steps:\n      - checkout\n      - run: go test ./...\n      - run:\n          name: lint\n          command: golangci-lint run\n",
      "bitbucket-pipelines.yml": "pipelines:\n  default:\n    - step:\n        script:\n          - mvn -B verify\n",
      "azure-pipelines.yml": "steps:\n  - script: dotnet test\n  - bash: dotnet build\n",
    });
    expect(cmds(root)).toEqual([
      ".circleci/config.yml|build|go test ./...",
      ".circleci/config.yml|build|golangci-lint run",
      "bitbucket-pipelines.yml|default|mvn -B verify",
      "azure-pipelines.yml|steps|dotnet test",
      "azure-pipelines.yml|steps|dotnet build",
    ]);
  });

  it("reads Jenkinsfiles", () => {
    expect(jenkinsCommands("stage('t') { steps { sh 'make test'\n sh(script: \"npm run lint\")\n sh '''\n  cargo build\n''' } }")).toEqual([
      "make test",
      "npm run lint",
      "cargo build",
    ]);
  });

  it("keeps .shippanda.json ci commands even when unclassified", () => {
    const root = repo({});
    expect(ciCommands(root, {}, ["./ci/all.sh"])).toEqual([{ file: ".shippanda.json", job: "ci", command: "./ci/all.sh", checks: [] }]);
  });
});
