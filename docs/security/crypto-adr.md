# ADR-003: Production End-to-End Encryption Protocol Integration Decision

- **Status:** Proposed (Alpha Foundation — T04; Public Launch Gate)
- **Date:** 2026-12-26
- **Scope:** `@aura/crypto` (`packages/crypto`), `apps/mobile` (iOS & Android native bridge), `apps/api` (prekey/envelope relay)

## Context

During closed alpha, AURA uses `AlphaEnvelopeAdapter` (`alpha-envelope-v1`: ephemeral X25519 + HKDF-SHA256 + AES-256-GCM) for synthetic/demo messaging and pipeline validation. `alpha-envelope-v1` is **not** full forward-secret, post-compromise-secure, sender-authenticated production E2EE:

- It does not perform a Double Ratchet or MLS tree ratchet across messages.
- It does not verify long-term sender identity keys or maintain one-time prekey bundles.
- It must **never** be marketed as production E2EE, and must be hard-blocked in `staging` and `production`.

Before allowing real user conversations or claiming E2EE in App Store / Play Store listings, AURA must integrate an **audited, native cryptographic protocol library** behind a strict adapter boundary—without inventing custom cryptographic primitives or a homemade Double Ratchet.

## Decision

1. **Strict driver boundary (`ProductionCryptoAdapter` + `ProductionProtocolDriver`):**
   - `packages/crypto/src/adapters/production-adapter.ts` defines `ProductionCryptoAdapter` implementing:
     - `encryptForDevices(conversationId, messageId, authenticatedSender, recipients, payload): Promise<DeviceEnvelope[]>`
     - `decryptForDevice(envelope, localDevice): Promise<DecryptedMessagePayload>`
   - All cryptographic session operations are delegated strictly to an injected `ProductionProtocolDriver` (`cipherVersion`: `"signal-dr-v1"` or `"mls-v1"`).
   - If no audited native driver is registered, `ProductionCryptoAdapter` **fails closed** immediately.
   - `AlphaEnvelopeAdapter` remains isolated to synthetic/demo/development/test paths only.

2. **Explicit no-downgrade guard (`assertCipherVersionAllowed`):**
   - `packages/crypto/src/guards.ts` enforces `assertCipherVersionAllowed(cipherVersion, mode, options)`:
     - Rejects `"alpha-envelope-v1"` whenever `mode` is `"staging"` or `"production"`.
     - Rejects any downgrade from a production cipher version (`"signal-dr-v1"` or `"mls-v1"`) to `"alpha-envelope-v1"` in **every** mode.
     - Fails closed on unrecognized cipher versions.

3. **Security invariants enforced at the adapter boundary:**
   - **Per-device fan-out:** `encryptForDevices` produces a distinct envelope per active recipient device.
   - **Revoked-device rejection:** Bundles marked `revoked: true` (or carrying `revokedAt`) are rejected before encryption.
   - **Identity key verification & pinning:** Recipient identity keys are checked against pinned values (when known); any unexpected identity key change throws a fail-closed error so the UI can require explicit user re-verification.
   - **Authenticated metadata (AAD):** Canonical associated data binds `conversationId`, `messageId`, `senderUserId`, `senderDeviceId`, `senderIdentityKeyB64`, `recipientUserId`, `recipientDeviceId`, `recipientIdentityKeyB64`, and `cipherVersion`.
   - **Replay protection:** A bounded replay cache keyed on `(conversationId, senderUserId, senderDeviceId, clientMsgId, nonceB64)` rejects replayed envelopes after successful decryption.
   - **Out-of-order delivery:** Distinct envelopes arriving out of order are accepted as long as their AAD, key, and driver verification succeed and they are not replays.
   - **Zero-plaintext invariant:** Every outbound `DeviceEnvelope` passes `assertZeroPlaintextPayload`.

## Protocol Evaluation: `libsignal` vs `OpenMLS`

| Criterion | `libsignal` (X3DH / PQXDH + Double Ratchet) | `OpenMLS` (RFC 9420 MLS) |
| --- | --- | --- |
| **Primary use case** | Best-in-class 1:1 authenticated async messaging (pair-first apps like AURA) | Group messaging with efficient `O(log n)` key updates; also supports 2-member groups |
| **Session setup / prekeys** | Mature X3DH (and PQXDH hybrid post-quantum) using identity key + signed prekey + one-time prekeys (OPKs) | KeyPackages published by each client; asynchronous Welcome messages create group epochs |
| **Forward secrecy (FS)** | Per-message symmetric ratchet + per-roundtrip DH ratchet | Per-epoch tree ratchet + per-message sender generation ratchet |
| **Post-compromise recovery (PCS)** | Automatic on every DH ratchet roundtrip (sender↔receiver alternating messages) | Automatic on `Update` / `Commit` epoch advance |
| **Multi-device model** | Per-device pairwise sessions (explicit per-device fan-out for small device counts) | Native multi-device as separate group members (more complex epoch ordering / split-brain handling) |
| **Async / offline delivery** | Proven at billion-user scale; native out-of-order skipped-message key handling | Strong async KeyPackage join, but concurrent `Commit` messages require a Delivery Service (ordering/conflict resolution) |
| **Audit maturity & ecosystem** | Extensive formal verification (X3DH, Double Ratchet) and independent audits; Rust core | RFC 9420 standardized; formally analyzed; multiple independent audits of OpenMLS core |
| **Future AURA Mood fan-out** | Pairwise fan-out or separate Sender Keys for mood visibility lists | Strong fit for large dynamic mood/circle groups if AURA later expands beyond pairs |
| **iOS & Android native bridge** | Rust crate wrapped via UniFFI / `expo-modules-core` (Swift + Kotlin); official mobile builds exist | Rust crate wrapped via UniFFI / `expo-modules-core` (Swift + Kotlin); custom packaging required |
| **License** | **AGPLv3** — network/source-disclosure copyleft obligations unless a separate commercial license is obtained | **MIT** (dual-licensed / permissive) — compatible with proprietary commercial apps without copyleft source disclosure |

## Expo Native Bridge Strategy (iOS & Android)

- **Do NOT use pure JS/WASM crypto in React Native** for production E2EE: Hermes/JSC lacks hardened native keystore integration, constant-time guarantees, and reliable execution inside background push extensions.
- **Recommended bridge architecture:** Local Expo native module (`expo-modules-core`) invoking a pinned Rust static library generated via **UniFFI** (Swift on iOS, Kotlin on Android):
  - **iOS:** XCFramework linked into both the main app target and the `UNNotificationServiceExtension` target. Session state and identity keys stored in a shared Keychain Access Group (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`) protected by App Groups (`group.app.aura.messaging`).
  - **Android:** AAR (`arm64-v8a`, `armeabi-v7a`, `x86_64`) accessed from both the React Native bridge and `FirebaseMessagingService`. Session state encrypted at rest with a master key wrapped by `AndroidKeyStore`.
  - **Fail-closed startup:** The native module reports `{ driverName, cipherVersion, isAudited, nativeVersion }`. If initialization fails or returns an unexpected version, messaging refuses to send or decrypt rather than falling back to `alpha-envelope-v1`.

## Licensing Implications

- **`libsignal` (AGPLv3):** Shipping AGPLv3-licensed code in a closed-source commercial mobile app or modified server component triggers strong copyleft obligations requiring disclosure of corresponding source code. Adopting `libsignal` requires **either** open-sourcing the covered AURA client/work under AGPLv3 **or** obtaining legal approval / a commercial license (or selecting an Apache/MIT alternative).
- **`OpenMLS` (MIT):** Permissive license with standard attribution notice; no copyleft source-disclosure requirement for AURA's proprietary app UI or backend.
- **Action before implementation:** Legal review must sign off on the selected library's exact license and dependency tree (including transitive Rust crates) before adding native bindings to the repository.

## Identity Verification & Safety Numbers

- Each device generates a long-term identity keypair at enrollment; private keys **never** leave the device keystore.
- Two paired users can compare a deterministic **safety number** (numeric fingerprint / scannable QR code computed from sorted `(userId, identityKey)` pairs using SHA-512 with domain separation).
- **Trust model:** TOFU (trust on first use) with explicit pinning in local secure storage.
  - When a peer's identity key changes (reinstall, new device, or potential MITM), `ProductionCryptoAdapter` rejects silent encryption/decryption until the user acknowledges the key-change warning or re-verifies the safety number.

## Prekey Lifecycle

1. **Enrollment:** Upload long-term identity public key, signed prekey (SPK) with signature, and initial batch of one-time prekeys (OPKs, e.g. 50–100 keys) for the authenticated `(userId, deviceId)`.
2. **Consumption:** Server atomically pops and deletes one OPK per session initiation bundle fetch. OPKs are never reused.
3. **Replenishment:** When the server reports remaining OPK count below threshold (e.g. `< 20`), the client generates and uploads a fresh batch on next foreground sync.
4. **Rotation:** Signed prekeys rotate periodically (e.g. every 7–14 days); the previous SPK is retained briefly for in-flight async messages, then securely erased.
5. **Revocation:** Deleting/revoking a device immediately deletes its unconsumed OPKs and blocks further envelope routing.

## Reset & Re-pair Strategy

- **Reinstall / lost device:** Because identity private keys are non-exportable (`ThisDeviceOnly`), a reinstalled app enrolls a new `deviceId` and identity keypair. The old device is marked `revoked: true`.
- **Peer-visible transition:** Active peers receive an explicit key-change / new-device state change. In-flight or new messages fail closed at the adapter boundary until the user confirms the reset/re-pair action (no silent downgrade or silent overwrite).
- **History policy:** Previously encrypted messages are not silently re-encrypted by the server (the server has no plaintext or keys). Users start a fresh session on the new device; optional encrypted device-to-device transfer is out of scope for alpha.
- **Emergency crypto reset:** An explicit user-confirmed "Reset secure session" flow deletes local ratchet state for that conversation, marks the pinned identity key as awaiting re-verification, and establishes a new session using the peer's current verified bundle.

## Recommendation

- **Protocol recommendation:** Prefer **`libsignal` (X3DH + Double Ratchet)** technically for AURA's pair-first 1:1 async messaging if legal review approves AGPLv3 compliance (or open-source licensing). If permissive licensing is mandatory for closed-source distribution, select **`OpenMLS` (RFC 9420, MIT)** operating in 2-member groups (plus future multi-device/mood groups) with a strict server-side commit-ordering Delivery Service.
- **Public launch gate:** Regardless of selection, do **not** advertise production E2EE until:
  1. Legal approves the library license.
  2. The native UniFFI driver is wired into `ProductionCryptoAdapter` for both iOS (including NSE) and Android (including `FirebaseMessagingService`).
  3. Official protocol test vectors pass in CI on both platforms.
  4. An independent third-party security audit completes with no unresolved critical/high findings.
  5. `AURA_ALPHA_CRYPTO_MODE` is disabled and `assertCipherVersionAllowed` enforces production-only cipher versions.
