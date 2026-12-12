import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { lintCapsule } from "../src/format/lint.js";
import { newCapsule, replaceSection, sectionLines } from "../src/memory/capsuleFile.js";
import { findSpec, importCriteria, parseKiro, parseOpenSpec, parseSpecKit } from "../src/memory/specs.js";

const SPEC_KIT = `# Feature Specification: Login rate limiting

**Feature Branch**: \`003-login-limits\`

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Block password guessing (Priority: P1)

A user is locked out after too many failures.

**Acceptance Scenarios**:

1. **Given** 5 failed logins from one IP, **When** a 6th arrives, **Then** the server answers 429
2. **Given** a blocked IP, **When** 15 minutes pass, **Then** logins work again

### Edge Cases

- What happens behind a proxy?

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST count failed logins per IP
- **FR-002**: System MUST [NEEDS CLARIFICATION: per account too?]

## Success Criteria *(mandatory)*

- **SC-001**: Guessing 1000 passwords takes over a day
`;

const OPENSPEC = `# Spec Delta

## ADDED Requirements

### Requirement: Limit failed logins

The system blocks repeated failures.

#### Scenario: Too many failures

- **WHEN** an IP fails 5 logins in 15 minutes
- **THEN** the 6th attempt gets 429

#### Scenario: Window expires

- **WHEN** 15 minutes pass
- **THEN** the IP can log in again

### Requirement: Audit blocks

#### Scenario: Block is logged

- **WHEN** an IP is blocked
- **THEN** an audit row is written
`;

const KIRO_NUMBERED = `# Requirements Document

## Introduction

Rate limiting for login.

## Requirements

### Requirement 1

**User Story:** As an operator, I want guessing blocked, so that accounts stay safe.

#### Acceptance Criteria

1. WHEN an IP fails 5 logins THEN the system SHALL answer 429
2. IF the window expires THEN the system SHALL allow logins again

### Requirement 2

#### Acceptance Criteria

1. WHEN an IP is blocked THE SYSTEM SHALL write an audit row
`;

const KIRO_PLAIN = `## User Authentication
### Login limits
WHEN a user fails 5 logins THE SYSTEM SHALL block the IP for 15 minutes
`;

describe("spec readers", () => {
  it("Spec Kit: requirements, success criteria and acceptance scenarios; template placeholders kept as written", () => {
    const s = parseSpecKit(SPEC_KIT);
    expect(s.title).toBe("Login rate limiting");
    expect(s.criteria).toEqual([
      { id: "US1.1", text: "Given 5 failed logins from one IP, When a 6th arrives, Then the server answers 429" },
      { id: "US1.2", text: "Given a blocked IP, When 15 minutes pass, Then logins work again" },
      { id: "FR-001", text: "System MUST count failed logins per IP" },
      { id: "FR-002", text: "System MUST [NEEDS CLARIFICATION: per account too?]" },
      { id: "SC-001", text: "Guessing 1000 passwords takes over a day" },
    ]);
  });

  it("OpenSpec: one criterion per scenario, numbered by requirement", () => {
    expect(parseOpenSpec([OPENSPEC])).toEqual([
      { id: "R1.S1", text: "Limit failed logins: Too many failures (WHEN an IP fails 5 logins in 15 minutes; THEN the 6th attempt gets 429)" },
      { id: "R1.S2", text: "Limit failed logins: Window expires (WHEN 15 minutes pass; THEN the IP can log in again)" },
      { id: "R2.S1", text: "Audit blocks: Block is logged (WHEN an IP is blocked; THEN an audit row is written)" },
    ]);
  });

  it("Kiro: EARS lines, numbered or plain, grouped by heading", () => {
    expect(parseKiro(KIRO_NUMBERED).map((c) => c.id)).toEqual(["R1.1", "R1.2", "R2.1"]);
    expect(parseKiro(KIRO_NUMBERED)[0]!.text).toBe("WHEN an IP fails 5 logins THEN the system SHALL answer 429");
    expect(parseKiro(KIRO_PLAIN)).toEqual([{ id: "R2.1", text: "WHEN a user fails 5 logins THE SYSTEM SHALL block the IP for 15 minutes" }]);
  });
});

describe("finding the branch's spec", () => {
  const repo = (files: Record<string, string>) => {
    const root = mkdtempSync(join(tmpdir(), "shippanda-spec-"));
    for (const [p, t] of Object.entries(files)) {
      mkdirSync(dirname(join(root, p)), { recursive: true });
      writeFileSync(join(root, p), t);
    }
    return root;
  };

  it("Spec Kit by its Feature Branch line, then by folder name", () => {
    const root = repo({ "specs/003-login-limits/spec.md": SPEC_KIT, "specs/004-other/spec.md": "# Feature Specification: Other\n" });
    expect(findSpec(root, "003-login-limits")?.files).toEqual(["specs/003-login-limits/spec.md"]);
    expect(findSpec(root, "feature/004-other")?.files).toEqual(["specs/004-other/spec.md"]);
    expect(findSpec(root, "unrelated")).toBeNull();
  });

  it("OpenSpec by change name, skipping the archive; Kiro by feature folder; --from by content", () => {
    const root = repo({
      "openspec/changes/limit-logins/specs/auth/spec.md": OPENSPEC,
      "openspec/changes/limit-logins/proposal.md": "# Limit failed logins\n",
      "openspec/changes/archive/2025-01-01-old/specs/x/spec.md": OPENSPEC,
    });
    expect(findSpec(root, "feat/anything")).toMatchObject({ kind: "openspec", title: "Limit failed logins" });
    const kiro = repo({ ".kiro/specs/login-limits/requirements.md": KIRO_NUMBERED, ".kiro/specs/billing/requirements.md": KIRO_PLAIN });
    expect(findSpec(kiro, "feat/login-limits")).toMatchObject({ kind: "kiro", files: [".kiro/specs/login-limits/requirements.md"] });
    expect(findSpec(kiro, "feat/login-limits", ".kiro/specs/billing/requirements.md")?.criteria).toHaveLength(1);
  });
});

describe("importing criteria into the capsule", () => {
  it("adds new criteria, keeps existing ones, replaces the template and stays valid", () => {
    let text = newCapsule({ id: "t", task: "t", branch: "b", base: null });
    const spec = { kind: "openspec" as const, files: ["openspec/changes/x/specs/a/spec.md"], title: "Limit logins", criteria: parseOpenSpec([OPENSPEC]) };
    let r = importCriteria(text, spec);
    expect(r.added).toBe(3);
    expect(sectionLines(r.text, "Intent")[0]).toBe("Goal: Limit logins (from openspec/changes/x/specs/a/spec.md).");
    expect(lintCapsule(r.text).filter((d) => d.severity === "error")).toEqual([]);
    text = replaceSection(r.text, "Intent", [...sectionLines(r.text, "Intent").slice(0, 2), "- [R1.S2] my own wording"]);
    r = importCriteria(text, spec);
    expect(r.added).toBe(1);
    expect(sectionLines(r.text, "Intent")).toContain("- [R1.S2] my own wording");
  });
});
