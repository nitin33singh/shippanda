---
capsule: 1
id: login-rate-limit
task: Rate-limit /login
branch: feat/login-rate-limit
base: 9f3c2a1
source: specs/012-login-rate-limit/spec.md
budget: 800
status: in-progress
---

## Intent
Goal: limit failed logins per IP and per account.
- [AC1] 5 failures / 15 min per IP → 429 with Retry-After
- [AC2] Successful login resets the counter
- [AC3] Tests cover AC1–AC2; full suite and CI checks pass
Non-goals: /signup; new infrastructure

## Context
- ref src/mw/throttle.ts#slidingWindow@a81f03c2 — (key, limit, windowMs) → {allowed, retryAfter}; Redis-backed. REUSE.
- ref src/lib/redis.ts#getClient@77c01b9e — shared client; never create a new one.
- ref src/routes/auth.ts:L40-L52@5d2e9a10 — login handler to modify.
- dep rate-limiter-flexible@5 — installed; prefer over new code.
- cmd test: npm test
- cmd ci: npm run lint && npx tsc --noEmit && npm test

## Decisions
- D1 Per-IP and per-account limits — credential stuffing rotates IPs. (s1)
- D2 Rejected express-rate-limit — no Redis store in the installed version. (s1)

## Evidence
- AC1 ✅ test "blocks after 5" passed · run r12 after last edit (s2)
- AC2 ⚠️ code at src/routes/auth.ts:58 · no test covers it
- AC3 ❌ `tsc --noEmit` (CI) never ran this session
- src/utils/date.ts 🔍 not explained by intent or decisions

## Sessions
- s1 claude-code 3f2a… 2026-12-12
- s2 codex 9b1c… 2026-12-13
