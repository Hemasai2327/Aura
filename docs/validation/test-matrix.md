# AURA Validation & Test Matrix (T19–T22)

This document defines the automated CI verification suite, physical device matrix, proposed SLOs, and hard release-gate criteria required before advancing Project AURA from closed alpha to a real-user pilot.

## 1. Automated CI Suite

Workflow: [.github/workflows/ci.yml](../../.github/workflows/ci.yml)

| Stage | Command | Purpose | Required for Merge |
| --- | --- | --- | --- |
| Generate Prisma Client | `pnpm --filter @aura/api prisma:generate` | Generates typed database client against [schema.prisma](../../apps/api/prisma/schema.prisma) | Yes |
| Lint | `pnpm run lint` | Runs repository lint checks via [scripts/lint.mjs](../../scripts/lint.mjs) | Yes |
| Typecheck | `pnpm run typecheck` | TypeScript compilation checks across workspace packages | Yes |
| Build | `pnpm run build` | Builds `@aura/*` packages and API dist output | Yes |
| Workspace Tests | `pnpm test` | Unit & integration tests (contracts, crypto, avatar-engine, emotion-context, API) | Yes |
| Mobile Tests | `pnpm run test:mobile` | Client API, socket, outbox, intent state, storage lifecycle, delete-account tests | Yes |
| Security Gate Check | `pnpm run security:check` | Offline demo isolation, mobile demo guard, fail-closed release gate, secret hygiene ([scripts/check-release-gates.mjs](../../scripts/check-release-gates.mjs)) | Yes |
| Dependency Audit | `pnpm audit --audit-level=high` | Fails on unresolved high/critical dependency vulnerabilities | Yes |
| Fresh DB Migrations | `pnpm --filter @aura/api exec prisma migrate deploy` | Applies migrations against clean PostgreSQL 16 container | Yes |
| HTTP & Socket E2E Smoke | `pnpm run test:e2e` | Exercises auth, invites, conversations, encrypted envelopes, receipts, sync via [scripts/e2e-smoke.mjs](../../scripts/e2e-smoke.mjs) | Yes |
| Load Harness Dry-Run | `node --check tests/load/messaging-load.mjs && node tests/load/messaging-load.mjs --dry-run` | Verifies synthetic load harness syntax, target-URL refusal guard, and SLO calculation | Yes |

## 2. Synthetic Load Profiles

Harness: [tests/load/messaging-load.mjs](../../tests/load/messaging-load.mjs)

| Profile | Concurrent Clients | Target Send Rate | Duration | Target URL Policy |
| --- | --- | --- | --- | --- |
| `100` | 100 | 10 msg/s | 15 min | Localhost only unless `AURA_LOAD_ALLOW_STAGING=true` |
| `500` | 500 | 50 msg/s | 15 min | Localhost only unless `AURA_LOAD_ALLOW_STAGING=true` |

## 3. Physical Device Test Matrix

Automated tests cannot replace real-hardware testing for camera, secure keystore, push notifications, and thermal/battery behavior. Record pass/fail status with build SHA and OS version before pilot launch.

| Tier | iOS Target | Android Target | Focus Scenarios | Status |
| --- | --- | --- | --- | --- |
| Low | iPhone SE (2nd/3rd gen) or iPhone 11 | Entry-level Android (3–4 GB RAM, Android 11–12) | Cold start, memory pressure, scroll jank, degraded SQLite/storage recovery, battery drain during 5-min avatar preview | Pending |
| Mid | iPhone 13 / 14 | Mid-range Pixel / Samsung (6–8 GB RAM, Android 13–14) | Core chat loop, sender-confirmed intent, offline queue/retry, push wakeups, foreground/background transitions | Pending |
| High | iPhone 15 Pro / 16 Pro | Flagship Pixel / Samsung (12 GB RAM, Android 14–15) | Live expression preview FPS, thermal throttling, NSE / FCM background notification handling, safe-area/notch rendering | Pending |

### Required Real-Device Fault & Edge Scenarios

- [ ] **Intermittent connectivity:** Airplane mode toggle mid-send, slow 3G/edge throttling, Wi-Fi ↔ cellular handoff during WebSocket reconnect.
- [ ] **Degraded storage / low disk:** Confirm graceful error handling (no silent message loss, no crash loop on SQLite write failure).
- [ ] **Camera denied / revoked / backgrounded:** Deny OS camera permission, revoke mid-session in OS Settings, lock screen or background app while preview is active — verify camera handle releases immediately and text messaging remains fully usable.
- [ ] **Account switch / deletion lifecycle:** Verify local SQLite DB scoping and secure credential wipe on sign-out and `DELETE /v1/account`.
- [ ] **Accessibility:** VoiceOver (iOS) and TalkBack (Android) navigation for message composer, intent confirmation controls, clarify flow, and delete-account button; Dynamic Type / font scaling up to 200%; contrast and minimum 44×44 pt / 48×48 dp tap targets.

## 4. Proposed SLOs (Initial Pilot Targets)

| Metric | Target | Measurement Source |
| --- | --- | --- |
| Send ACK latency (p95) | `<= 500 ms` | `tests/load/messaging-load.mjs` against staging/local API |
| Acknowledged message loss | `0` | Load harness sync reconciliation + E2E smoke test |
| Duplicate UI messages | `0` | Client outbox deduplication tests + manual retry/reconnect QA |
| Unauthorized access events | `0` | `apps/api/tests/authorization.integration.test.mjs` + security audit |
| Unresolved P0 / P1 defects | `0` | Issue tracker triage at release gate |

## 5. Hard Release Gate Criteria

A build **MUST NOT** advance to real-user pilot or public store submission unless **all** of the following are verified with recorded evidence:

1. **0 lost ACKed messages** across CI E2E smoke and both staging load profiles (`100` and `500`).
2. **0 duplicate UI messages** under reconnect, retry, and out-of-order sync delivery.
3. **0 unauthorized cross-user or cross-conversation access** paths verified in integration tests and external review.
4. **0 open P0 or P1 issues** (crash, data loss, privacy leak, auth bypass, broken deletion flow).
5. **100% pass** on live PostgreSQL + Redis CI workflow and physical device matrix sign-off.
