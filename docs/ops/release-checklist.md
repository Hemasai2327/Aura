# AURA Production Release & Store Submission Checklist (T22)

Complete every section in order before submitting a real-user pilot or public build to the Apple App Store or Google Play Store. Pair this checklist with [security/release-review.md](../../security/release-review.md) and [docs/validation/test-matrix.md](../validation/test-matrix.md).

## 1. Signed Build Verification

- [ ] Build produced from a clean, tagged commit on CI (not an uncommitted local workspace).
- [ ] `pnpm run lint && pnpm run typecheck && pnpm run build && pnpm test && pnpm run test:mobile && pnpm run security:check` passed on the exact release commit.
- [ ] `pnpm audit --audit-level=high` passed with zero unresolved high/critical findings.
- [ ] iOS archive signed with production distribution certificate & provisioning profile; entitlements match `app.aura.messaging` (and App Group if NSE enabled).
- [ ] Android App Bundle (`.aab`) signed with Play App Signing upload key; verify SHA-256 fingerprint matches release keystore.
- [ ] Confirm `EXPO_PUBLIC_DEMO_MODE` is **unset / false** for production builds (and confirm offline demo builds use `offline://demo` only).

## 2. Identifiers & Permission Strings

Reference: [apps/mobile/app.json](../../apps/mobile/app.json)

- [ ] iOS `bundleIdentifier`: `app.aura.messaging` (exact match with App Store Connect).
- [ ] Android `package`: `app.aura.messaging` (exact match with Google Play Console).
- [ ] URL scheme: `aura`.
- [ ] Version / build numbers incremented monotonically for both platforms.
- [ ] iOS `NSCameraUsageDescription` accurately explains optional on-device expression mirror and that raw frames never leave the device.
- [ ] Android camera permission rationale (if camera feature enabled in build) matches iOS truthfulness; no unused sensitive permissions declared.

## 3. Truthful Store Data Disclosures

- [ ] **App Store Privacy Nutrition Label** and **Google Play Data Safety** accurately disclose account/device identifiers, ciphertext message relay storage, diagnostic/rate-limit metadata, and push tokens.
- [ ] Do **not** advertise production E2EE until an audited native driver (`libsignal` or `OpenMLS`) is shipped and EG-01/EG-02 in [security/release-review.md](../../security/release-review.md) are closed.
- [ ] Do **not** claim the avatar or camera "reads emotions" or "detects real feelings"; describe optional expression mirroring accurately as mirroring visible movements locally.
- [ ] Age rating matches adult-only (18+) pilot policy if enforced.

## 4. Public Legal, Privacy, Support & Account Deletion URLs

Verify every URL returns HTTP `200`, uses HTTPS, renders cleanly on mobile, and contains no broken links or staging references:

- [ ] External Account Deletion URL (Google Play requirement): `https://<production-domain>/delete-account.html` — sourced from [apps/web-demo/delete-account.html](../../apps/web-demo/delete-account.html) (confirm instructions match `DELETE /v1/account` in-app flow).
- [ ] Privacy Policy URL: `https://<production-domain>/privacy` *(legal-approved version)*.
- [ ] Terms of Service URL: `https://<production-domain>/terms` *(legal-approved version)*.
- [ ] Support / Contact URL: `https://<production-domain>/support` *(monitored inbox/form)*.

## 5. Upgrade Migration, Rollback & Kill Switches

- [ ] Database migrations in [apps/api/prisma/migrations/](../../apps/api/prisma/migrations/) are backward-compatible with the currently deployed API version (expand-then-contract).
- [ ] Pre-release PostgreSQL snapshot taken and restore procedure verified.
- [ ] Staging migration + rollback dry-run executed prior to production deploy.
- [ ] Production API environment verified against [apps/api/src/config/release-gate.ts](../../apps/api/src/config/release-gate.ts):
  - `NODE_ENV=production` / `AURA_ENV=production`
  - `AURA_ALPHA_CRYPTO_MODE` unset
  - `AURA_CRYPTO_MODE` set to audited mode (`libsignal-v1` or `openmls-v1`)
  - `AURA_ALLOW_DEV_AUTH` unset/false
  - `AURA_AUTH_MODE=jwt-verified` and `AURA_IDENTITY_VERIFIER=oidc-jwks`
  - `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` >= 32 random chars (from secret manager, never committed)
- [ ] Kill switches / operational levers documented and tested:
  - Feature flag / config toggle to disable optional camera expression mirror without breaking text chat.
  - Rate-limit tightening toggle in Redis / API gateway for abuse mitigation.
  - Ability to halt invite creation or new signups without dropping existing message delivery.
  - Ability to roll back API container image to previous tagged SHA.

## 6. Final Founder Approval Gate (Public Release)

> **Hard Stop:** Do **NOT** trigger App Store / Play Store production rollout or invite real users until the founder records explicit written approval below.

- [ ] All external gates EG-01 through EG-07 in [security/release-review.md](../../security/release-review.md) are marked **CLOSED**.
- [ ] Physical device test matrix ([docs/validation/test-matrix.md](../validation/test-matrix.md)) shows 0 P0/P1 defects, 0 lost ACKed messages, 0 duplicate UI messages, 0 unauthorized access paths.
- [ ] **Founder Approval:**
  - Approved By: `____________________`
  - Commit / Build SHA: `____________________`
  - Date (UTC): `____________________`
  - Decision: `[ ] GO   [ ] NO-GO`
