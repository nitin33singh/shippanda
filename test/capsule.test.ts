import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCapsule } from "../src/format/capsule.js";
import { lintCapsule } from "../src/format/lint.js";

const example = readFileSync(new URL("../examples/login-rate-limit.capsule.md", import.meta.url), "utf8");

describe("parseCapsule", () => {
  const cap = parseCapsule(example);

  it("reads front matter", () => {
    expect(cap.frontMatter).toMatchObject({ capsule: 1, id: "login-rate-limit", budget: 800 });
  });

  it("reads criteria, refs, deps, commands, decisions and evidence", () => {
    expect(cap.criteria.map((c) => c.id)).toEqual(["AC1", "AC2", "AC3"]);
    expect(cap.refs[0]).toMatchObject({ path: "src/mw/throttle.ts", symbol: "slidingWindow", hash: "a81f03c2" });
    expect(cap.refs.some((r) => r.lines?.[0] === 40)).toBe(true);
    expect(cap.deps[0]).toMatchObject({ name: "rate-limiter-flexible", range: "5" });
    expect(cap.cmds.map((c) => c.kind)).toEqual(["test", "ci"]);
    expect(cap.decisions.map((d) => d.id)).toEqual(["D1", "D2"]);
    expect(cap.evidence.map((e) => e.status)).toEqual(["verified", "unverified", "contradicted", "drift"]);
  });
});

describe("lintCapsule", () => {
  it("accepts the example", () => {
    expect(lintCapsule(example)).toEqual([]);
  });

  it("requires front matter and an Intent section", () => {
    const d = lintCapsule("## Context\n- dep x@1\n");
    expect(d.map((x) => x.message)).toEqual(expect.arrayContaining([expect.stringContaining("missing front matter"), expect.stringContaining('"## Intent"')]));
  });

  it("validates front matter against the schema", () => {
    const d = lintCapsule("---\ncapsule: 2\nid: Bad Id\ntask: t\nstatus: done\n---\n## Intent\n- [AC1] x\n");
    const msgs = d
      .filter((x) => x.severity === "error")
      .map((x) => x.message)
      .join("\n");
    expect(msgs).toMatch(/capsule/);
    expect(msgs).toMatch(/id/);
    expect(msgs).toMatch(/status/);
  });

  it("flags duplicate ids, unknown context lines and missing evidence status", () => {
    const text = [
      "---",
      "capsule: 1",
      "id: t",
      "task: t",
      "---",
      "## Intent",
      "- [AC1] a",
      "- [AC1] b",
      "## Context",
      "- src/a.ts is important",
      "## Evidence",
      "- AC1 looks fine",
    ].join("\n");
    const msgs = lintCapsule(text).map((x) => `${x.line}:${x.severity}:${x.message}`);
    expect(msgs).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^8:error:duplicate criterion id "AC1"/),
        expect.stringMatching(/^10:warning:context item is not/),
        expect.stringMatching(/^12:warning:evidence item has no status/),
      ]),
    );
  });

  it("warns when the load size exceeds the budget", () => {
    const body = Array.from({ length: 60 }, (_, i) => `- [AC${i}] ${"word ".repeat(10)}`).join("\n");
    const d = lintCapsule(`---\ncapsule: 1\nid: t\ntask: t\nbudget: 100\n---\n## Intent\n${body}\n`);
    expect(d.some((x) => x.message.includes("exceeds budget 100"))).toBe(true);
  });
});
