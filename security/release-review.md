# Project AURA Release Security & Readiness Review (T19–T22)

> **Important Notice:** This document is an internal engineering release-gate checklist and tracker. It is **NOT** a legal opinion, privacy compliance certification, or independent security audit report.

- **Branch / Scope:** `feature/aura-baseline` (Tasks T00–T22 baseline)
- **Overall Pilot Verdict:** **NO-GO (Blocked on External Gates Below)**

## 1. Completed Engineering Controls (Baseline T00–T19)

| Area | Control Implemented | Repo Evidence | Status |
| --- | --- | --- | --- |
| Release Gate | Fail-closed production startup gate (blocks alpha crypto, dev auth, non-`oidc-jwks`, weak JWT secrets, live-wired demo mode) | [release-gate.ts](../../apps/api/src/config/release-gate.ts), [release-gate.test.mjs](../../apps/api/tests/release-gate.test.mjs) | Implemented |
| Security CI Script | Automated offline demo check, mobile demo guard, release-gate negative checks, secret/env hygiene scan | [check-release-gates.mjs](../../scripts/check-release-gates.mjs) | Implemented |
| Auth & Sessions | Verified identity service, device/session repositories, auth guard, rate limiting | [apps/api/src/auth/](../../apps/api/src/auth/) | Implemented |
| Crypto Boundary | Strict `ProductionCryptoAdapter` failing closed without audited native driver; cipher downgrade guard; zero-plaintext check; push privacy guard | [production-adapter.ts](../../packages/crypto/src/adapters/production-adapter.ts), [guards.ts](../../packages/crypto/src/guards.ts), [push-notification.ts](../../packages/crypto/src/push-notification.ts) | Implemented (native driver pending) |
| Messaging & Outbox | Encrypted envelope persistence, `seq`-based sync, receipts, transactional outbox worker | [messages.service.ts](../../apps/api/src/messages/messages.service.ts), [message-events.service.ts](../../apps/api/src/messages/message-events.service.ts), [outbox-worker.ts](../../apps/api/src/realtime/outbox-worker.ts) | Implemented |
| Privacy & Deletion | Report verification, authenticated `DELETE /v1/account`, deletion request table, client-side account-scoped DB & secure-store cleanup | [deletion.service.ts](../../apps/api/src/privacy/deletion.service.ts), [report.service.ts](../../apps/api/src/privacy/report.service.ts), [delete-account.ts](../../apps/mobile/src/features/privacy/delete-account.ts) | Implemented |
| CI Workflow | GitHub Actions pipeline with Postgres 16, Redis 7, migrations, build, tests, `pnpm audit --audit-level=high`, E2E smoke | [ci.yml](../../.github/workflows/ci.yml) | Implemented |
| Load Harness & Threat Model | Local/staging synthetic load harness (with refusal guard for public URLs) and threat model documenting boundaries/mitigations | [messaging-load.mjs](../../tests/load/messaging-load.mjs), [THREAT-MODEL.md](THREAT-MODEL.md) | Implemented |

## 2. REQUIRED Open External Gates (Must Close Before Real-User Pilot)

Every item below is **OPEN** and blocks moving from closed alpha / synthetic testing to real-user conversations:

| Gate ID | Required External Gate | Owner | Acceptance Criteria | Status |
| --- | --- | --- | --- | --- |
| EG-01 | **Independent Cryptography & Security Audit** | External Security Auditor | Audited native driver (`libsignal` or `OpenMLS`) integrated behind `ProductionCryptoAdapter`; third-party audit report completed with 0 unresolved critical/high findings. | **OPEN** |
| EG-02 | **Legal, Privacy Policy & Terms Review** | Legal Counsel | Sign-off on chosen crypto library license (`libsignal` AGPLv3 vs `OpenMLS` MIT), Terms of Service, Privacy Policy, regional data-protection compliance (e.g., DPDP/GDPR as applicable), and age-gating policy. | **OPEN** |
| EG-03 | **Live PostgreSQL & Redis CI Run** | Engineering | Full green GitHub Actions run (or equivalent clean CI) executing `prisma migrate deploy`, API integration suite, Redis rate-limit tests, and `pnpm run test:e2e` against live Postgres 16 + Redis 7. | **OPEN** |
| EG-04 | **Staging Load Test Execution** | Engineering | Recorded output from `tests/load/messaging-load.mjs` for both `100` (10 msg/s, 15 min) and `500` (50 msg/s, 15 min) profiles against authorized staging environment with `ACK p95 <= 500 ms` and `0` lost ACKed messages. | **OPEN** |
| EG-05 | **Physical Device Verification** | QA / Engineering | Completed sign-off across iOS & Android low/mid/high tiers in [test-matrix.md](../../docs/validation/test-matrix.md), including camera permission revoke/backgrounding, intermittent connectivity, push wakeups, and VoiceOver/TalkBack. | **OPEN** |
| EG-06 | **Demand Validation Evidence** | Founder / Product | Honest anonymized summary recorded in [research-results.md](../../docs/validation/research-results.md) (100+ survey responses, 30–50 interviews) meeting proceed thresholds. | **OPEN** |
| EG-07 | **Explicit Founder Release Approval** | Founder | Written go/no-go approval after reviewing completed evidence for EG-01 through EG-06. | **OPEN** |

## 3. Sign-Off Record

| Role | Name | Decision | Date | Notes |
| --- | --- | --- | --- | --- |
| Engineering Lead | *(Pending)* | Pending | — | — |
| Security Auditor (External) | *(Pending)* | Pending | — | — |
| Legal Counsel | *(Pending)* | Pending | — | — |
| Founder | *(Pending)* | **BLOCKED — Open Gates** | — | Cannot authorize real-user pilot until EG-01–EG-07 are closed. |
