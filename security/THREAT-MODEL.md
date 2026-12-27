# Project AURA Threat Model (T19–T22)

> **Scope & Honesty Notice:** This threat model documents architectural trust boundaries, abuse scenarios, and engineering controls currently implemented in this repository. It is **not** an independent security audit or certification.

## 1. System Trust Boundaries

```text
[Client Device: apps/mobile]
  ├─ Local SQLite (per-account scoped) + SecureStore / OS Keystore
  ├─ Optional Camera -> On-Device Expression Mirror (no raw frame upload)
  ├─ @aura/crypto Adapter Boundary (fail-closed in prod without audited native driver)
  │
  ▼ (TLS + JWT/Socket Auth)
[API Server & Realtime Gateway: apps/api]
  ├─ Fail-closed Startup Release Gate
  ├─ Auth / Session / Device Verification + Rate Limiting
  ├─ REST Controllers & Socket.IO Gateway
  ├─ Message Events Outbox Worker & Push Worker
  │
  ├──▶ [PostgreSQL]  (ciphertext envelopes, metadata, sessions, deletion requests, reports)
  ├──▶ [Redis]       (distributed rate limiting / pub-sub coordination)
  ├──▶ [Key Server]  (planned prekey/OPK storage — see docs/security/crypto-adr.md)
  ├──▶ [Push Relays] (APNs / FCM — blind wakeups only; no plaintext content)
  └──▶ [Backups]     (encrypted DB backups; deletion purge propagation required)
```

### Trust Boundary Inventory

| Boundary | Assets Protected | Primary Risks | Key Repo References |
| --- | --- | --- | --- |
| **Client Device** (`apps/mobile`) | Session tokens, local message cache, account isolation, user drafts | Cross-account data bleed, stale credentials on logout/delete, plaintext leakage | [accountScope.ts](../../apps/mobile/src/storage/accountScope.ts), [localDb.ts](../../apps/mobile/src/storage/localDb.ts), [securePrefs.ts](../../apps/mobile/src/storage/securePrefs.ts), [delete-account.ts](../../apps/mobile/src/features/privacy/delete-account.ts) |
| **API & Realtime Gateway** (`apps/api`) | Auth principals, conversation ACLs, message ordering, rate limits | IDOR/BOLA, forged identity, dev-auth left enabled, spam/DoS | [release-gate.ts](../../apps/api/src/config/release-gate.ts), [auth.guard.ts](../../apps/api/src/auth/auth.guard.ts), [identity.service.ts](../../apps/api/src/auth/identity.service.ts), [session.service.ts](../../apps/api/src/auth/session.service.ts), [rate-limit.service.ts](../../apps/api/src/auth/rate-limit.service.ts), [chat.gateway.ts](../../apps/api/src/realtime/chat.gateway.ts) |
| **PostgreSQL** | Ciphertext envelopes, outbox events, user/device records, reports, deletion records | SQL injection, orphaned memberships, plaintext accidentally persisted | [schema.prisma](../../apps/api/prisma/schema.prisma), [messages.service.ts](../../apps/api/src/messages/messages.service.ts), [message-events.service.ts](../../apps/api/src/messages/message-events.service.ts), [outbox-worker.ts](../../apps/api/src/realtime/outbox-worker.ts) |
| **Redis** | Rate-limit counters, ephemeral coordination | Bypass when Redis unavailable, cache poisoning | [rate-limit.service.ts](../../apps/api/src/auth/rate-limit.service.ts), [env.ts](../../apps/api/src/config/env.ts) |
| **Crypto / Key Server Boundary** (`@aura/crypto`) | Session keys, identity keys, cipher version integrity | Cipher downgrade to alpha crypto, replay attacks, revoked device routing, homemade crypto | [production-adapter.ts](../../packages/crypto/src/adapters/production-adapter.ts), [guards.ts](../../packages/crypto/src/guards.ts), [alpha-envelope.ts](../../packages/crypto/src/adapters/alpha-envelope.ts), [crypto-adr.md](../../docs/security/crypto-adr.md) |
| **Push Relays** (APNs / FCM) | Notification privacy, recipient wakeups | Plaintext or sender-intent leaked in push payload to Apple/Google | [push-notification.ts](../../packages/crypto/src/push-notification.ts), [push.service.ts](../../apps/api/src/push/push.service.ts), [push-worker.ts](../../apps/api/src/push/push-worker.ts) |
| **Camera / MediaPipe / ML** | Raw facial imagery, user consent | Background capture, unintended frame upload, misleading "emotion detection" claims | [LiveExpressionMirror.tsx](../../apps/mobile/src/components/LiveExpressionMirror.tsx), [app.json](../../apps/mobile/app.json), [native-camera-spike.md](../../docs/validation/native-camera-spike.md), [train_situation_mapper.py](../../ai/expression-training/train_situation_mapper.py) |
| **Moderation Reports** | Reporter safety, abuse evidence integrity | Unverified/forged reports, server-side peeking into unrelated chats | [report.service.ts](../../apps/api/src/privacy/report.service.ts), [privacy.controller.ts](../../apps/api/src/privacy/privacy.controller.ts) |
| **Backups & Ops** | Deleted user data, secrets hygiene | Resurrected deleted accounts after restore, committed `.env` or keys | [deletion.service.ts](../../apps/api/src/privacy/deletion.service.ts), [check-release-gates.mjs](../../scripts/check-release-gates.mjs) |

## 2. Abuse Scenarios & Mitigations

| ID | Threat / Abuse Scenario | Mitigation in Repo | Residual Gap / External Gate |
| --- | --- | --- | --- |
| T-01 | **Cipher downgrade to `alpha-envelope-v1` in production** | `assertProductionReleaseGate` ([release-gate.ts](../../apps/api/src/config/release-gate.ts)) rejects `AURA_ALPHA_CRYPTO_MODE` and requires `libsignal-v1` or `openmls-v1` when `NODE_ENV=production` or `AURA_ENV=production`. `assertCipherVersionAllowed` ([guards.ts](../../packages/crypto/src/guards.ts)) blocks alpha cipher in staging/production and blocks any downgrade from production cipher versions in all modes. | Native audited driver (`libsignal` or `OpenMLS`) is not yet integrated; `ProductionCryptoAdapter` currently fails closed without a registered driver. |
| T-02 | **Dev auth / fake identity verifier left enabled** | [release-gate.ts](../../apps/api/src/config/release-gate.ts) rejects `AURA_ALLOW_DEV_AUTH=true`, non-`jwt-verified` auth modes, weak/placeholder JWT secrets (`< 32` chars), and non-`oidc-jwks` identity verifiers in staging/production. | Live OIDC/JWKS provider configuration and key rotation runbook must be verified in staging/production. |
| T-03 | **Unauthorized access to another pair's messages or moods (IDOR/BOLA)** | Membership and principal checks enforced in [messages.service.ts](../../apps/api/src/messages/messages.service.ts), [conversations.controller.ts](../../apps/api/src/conversations/conversations.controller.ts), and [moods.controller.ts](../../apps/api/src/moods/moods.controller.ts); covered by [authorization.integration.test.mjs](../../apps/api/tests/authorization.integration.test.mjs). | External penetration test required before public launch. |
| T-04 | **Replayed or tampered ciphertext envelopes** | [production-adapter.ts](../../packages/crypto/src/adapters/production-adapter.ts) enforces canonical AAD binding, identity key pinning, revoked-device rejection, zero-plaintext outbound checks, and bounded replay cache. | Requires full protocol test vectors once native driver is wired. |
| T-05 | **Plaintext leaked through push notification relays** | Privacy-preserving push payload guards in [push-notification.ts](../../packages/crypto/src/push-notification.ts) and worker dispatch in [push-worker.ts](../../apps/api/src/push/push-worker.ts) strip message content so relays only carry minimal wakeup envelopes. | Verify on physical iOS NSE and Android `FirebaseMessagingService` builds. |
| T-06 | **Harassment via fake/spoofed moderation reports** | Report verification migration & service checks in [report.service.ts](../../apps/api/src/privacy/report.service.ts) and `20261227071500_mood_scope_and_report_verification`. | Operational moderation SLA, human review playbook, and legal retention policy still required before pilot. |
| T-07 | **Demo build accidentally talking to production API** | [release-gate.ts](../../apps/api/src/config/release-gate.ts) rejects `AURA_DEMO_MODE=true` or `EXPO_PUBLIC_DEMO_MODE=true` paired with any URL other than `offline://demo`. [check-release-gates.mjs](../../scripts/check-release-gates.mjs) scans `apps/web-demo` to ensure zero `fetch`, `XMLHttpRequest`, `WebSocket`, or `/v1` API references. | Re-verify CDN deployment headers on every web-demo publish. |
| T-08 | **Committed secrets or `.env` files** | `checkSecretsHygiene` in [check-release-gates.mjs](../../scripts/check-release-gates.mjs) fails CI on tracked `.env*` files (except `.env.example`) and common private key / cloud token regexes. | Add org-level secret scanning + git-history scan on public/shared repo mirrors. |
| T-09 | **Abuse / flooding of message, invite, or auth endpoints** | Endpoint-level rate limiting via [rate-limit.service.ts](../../apps/api/src/auth/rate-limit.service.ts) across auth, invites, messages, receipts, sync, and privacy routes. | Confirm Redis failover behavior and WAF/edge rate limits in staging/prod. |
| T-10 | **Camera misuse / covert capture** | Explicit iOS permission string in [app.json](../../apps/mobile/app.json) states raw frames never leave the device; optional local preview component lives in [LiveExpressionMirror.tsx](../../apps/mobile/src/components/LiveExpressionMirror.tsx). | Complete physical-device verification that camera releases immediately on permission revoke / backgrounding. |

## 3. Downgrade Prevention Summary

1. **Startup layer:** [release-gate.ts](../../apps/api/src/config/release-gate.ts) fails closed on boot if production env vars permit alpha crypto, dev auth, non-`oidc-jwks` identity verification, or weak secrets.
2. **Protocol adapter layer:** [guards.ts](../../packages/crypto/src/guards.ts) rejects `alpha-envelope-v1` in staging/production and rejects any downgrade from `signal-dr-v1` or `mls-v1`.
3. **CI layer:** [check-release-gates.mjs](../../scripts/check-release-gates.mjs) executes negative tests asserting the startup gate actually throws on unsafe configs.

## 4. Revocation & Account Deletion Lifecycle

1. **In-app deletion (`DELETE /v1/account`):** Authenticated via [privacy.controller.ts](../../apps/api/src/privacy/privacy.controller.ts) → [deletion.service.ts](../../apps/api/src/privacy/deletion.service.ts).
2. **Server-side revocation:** Sessions and devices are revoked, active Socket.IO connections disconnected, and personal data purged per [schema.prisma](../../apps/api/prisma/schema.prisma) (`account_deletion_requests` audit record tracks lifecycle without retaining purged content).
3. **Client-side wipe:** [delete-account.ts](../../apps/mobile/src/features/privacy/delete-account.ts), [accountScope.ts](../../apps/mobile/src/storage/accountScope.ts), and [securePrefs.ts](../../apps/mobile/src/storage/securePrefs.ts) clear account-scoped local SQLite state and stored tokens.
4. **External deletion URL:** [apps/web-demo/delete-account.html](../../apps/web-demo/delete-account.html) documents store-compliant deletion instructions without calling any live API.
5. **Backup retention gap (open ops task):** Production PostgreSQL backups must document maximum retention TTL and a replay/tombstone mechanism so restored backups never resurrect deleted accounts.
