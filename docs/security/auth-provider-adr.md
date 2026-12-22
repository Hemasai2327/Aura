# ADR-002: Verified Identity Provider & Per-Device Session Strategy

- **Status:** Proposed (Alpha Foundation — T02)
- **Date:** 2026-12-22
- **Scope:** AURA API (`apps/api`), Expo mobile client (`apps/mobile`), shared contracts (`packages/contracts`)

## Context

The initial alpha prototype accepted a client-supplied `x-aura-user-id` header and unverified `emailHash` during registration. That model cannot protect private pair messaging because any caller can impersonate any user ID.

Before admitting real alpha accounts or private messages, AURA must:

1. Verify every account against a cryptographically signed identity assertion (OIDC/OAuth 2.0 with PKCE).
2. Issue short-lived, revocable per-device sessions bound to `(userId, deviceId, sessionId)`.
3. Keep zero-knowledge boundaries intact: the identity provider must never receive message plaintext, intent labels, or conversation graphs.
4. Support Expo mobile (iOS, Android) cleanly without exposing client secrets in the app bundle.
5. Provide a deterministic local test fake verifier that is hard-blocked in `staging` and `production`.

## Decision

1. **Identity verification boundary (`IdentityVerifier` port):**
   - `apps/api/src/auth/identity.service.ts` defines the `IdentityVerifier` interface returning `{ provider, subject, emailHash?, nonce?, issuedAt, expiresAt }`.
   - Staging and production use `OidcJwtIdentityVerifier`, enforcing RS256/ES256 signature verification via provider JWKS (using Node's built-in `crypto`), plus strict `iss`, `aud`, `exp`, `iat`, `sub`, and optional `nonce` checks.
   - Client-supplied `emailHash` is **never** accepted as an identity claim. Accounts are uniquely keyed by `(identityProvider, identitySubject)`.
   - `LocalFakeIdentityVerifier` is available **only** when `AURA_ENV`/`NODE_ENV` is `development` or `test` and `AURA_IDENTITY_VERIFIER=test-fake`. `assertProductionReleaseGate` and `parseServerEnv` hard-reject `test-fake` in `staging` and `production`.

2. **Server-issued opaque per-device sessions (`DeviceSession`):**
   - Upon verified assertion + explicit adult (18+) / terms / privacy consents, `POST /v1/auth/session` creates or looks up the `User` and `Device`, records versioned `ConsentRecord` entries, and issues:
     - **Access token:** 32 random bytes (`base64url`), 15-minute TTL.
     - **Refresh token:** 32 random bytes (`base64url`), 30-day TTL.
   - Only SHA-256 hashes (`accessTokenHash`, `refreshTokenHash`) are stored in Postgres. Raw tokens are never persisted server-side.
   - Refresh (`POST /v1/auth/refresh`) rotates the token pair within a `familyId`. Presenting an already-revoked or replaced refresh token triggers **replay detection** and revokes the entire `familyId`.
   - Revoking a device (`DELETE /v1/devices/:deviceId`) immediately revokes all `DeviceSession` rows for that device.

3. **Global enforcement:**
   - NestJS global `APP_GUARD` (`AuthGuard`) protects every route by default.
   - Only explicit `@Public()` routes bypass the guard: `GET /v1/health`, `POST /v1/auth/session`, `POST /v1/auth/refresh`, and `POST /v1/auth/logout`.
   - `x-aura-user-id` is removed from all controllers and ignored by `AuthGuard`.

## Provider Comparison (OIDC / OAuth 2.0 + PKCE)

| Criterion | Direct OIDC (Google + Sign in with Apple) | WorkOS AuthKit / Auth0 | Clerk | Self-Hosted Keycloak |
| --- | --- | --- | --- | --- |
| **Cost (early pilot)** | Free (native platform APIs) | Generous free tier; scales with MAU | Free up to small MAU; steep growth tiers | Infra + ops cost (managed DB, patching) |
| **Data handling / Privacy** | Minimal (`sub`, optional verified email); zero message access | Third-party processor (DPA required); stores user profile metadata | Third-party processor (DPA required); strong session defaults | Full control in `ap-south-1`, highest operational burden |
| **Account recovery** | Delegated to Apple/Google (high reliability, passkeys/MFA) | Built-in magic link / recovery flows | Built-in email/SMS recovery | Must configure SMTP, brute-force protection, backups |
| **Expo mobile compatibility** | Excellent (`expo-apple-authentication` + `expo-auth-session` PKCE) | Good via browser PKCE redirect | Official Expo SDK (adds native/vendor dependency) | Standard OAuth PKCE via `expo-auth-session` |
| **Vendor lock-in** | Very low (standard OIDC JWT + JWKS) | Low–medium | Medium–high | Very low (standard OIDC) |
| **Local test fake** | Trivial via `IdentityVerifier` port + synthetic JWKS/HMAC | Same | Same | Same |

## Recommendation for Pilot

Start the closed 18+ pilot behind the `IdentityVerifier` port with **standard OIDC + PKCE** (Sign in with Apple + Google OIDC, or a single DPA-covered OIDC broker emitting standard RS256/ES256 ID tokens). Do **not** couple controllers or mobile storage to vendor-specific session SDKs—keep AURA's `DeviceSession` table as the single source of truth for device revocation and refresh replay protection.

## Follow-ups

- Wire live JWKS HTTP fetching with caching and key-rotation handling for the selected pilot IdP before opening external staging.
- Add Socket.IO handshake JWT/session-token verification to `ChatGateway` in the realtime hardening task.
- Conduct full external security review before allowing real user messages.
