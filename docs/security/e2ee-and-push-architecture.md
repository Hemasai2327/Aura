# AURA E2EE & Lock-Screen Push Notification Architecture

## 1. E2EE Path & Release Gate
- **Closed Alpha (`alpha-envelope-v1`):** Honest client-side envelope encryption (`X25519 + AES-256-GCM`). Do **not** market full forward-secret E2EE during closed alpha.
- **Public Beta / Launch Gate (`signal-dr-v1` or `mls-v1`):** Replace `LibsignalAdapterStub` in `packages/crypto/src/adapters/libsignal.stub.ts` with audited `libsignal` (Rust via UniFFI) or `OpenMLS`, pass official test vectors, and complete an independent security audit before claiming E2EE in store listings.
- **Zero-Plaintext Server Invariant:** Every REST and push-dispatch payload passes `assertZeroPlaintextPayload` / `assertOpaquePushPayload` before leaving or entering the API.

## 2. Lock-Screen Push Decryption Flow (Zero Server Plaintext)

### Backend Dispatch
When a recipient is offline or backgrounded, the backend sends an **opaque wake payload** (`EncryptedPushWakePayload`):
- **APNs (iOS):** `aps: { "mutable-content": 1, "alert": { "title": "AURA", "body": "New message" } }` + custom `aura` data dictionary (`ciphertextB64`, `nonceB64`, `authTagB64`, `keyId`, `senderDisplayName`).
- **FCM (Android):** **Data-only** high-priority message (omit the `notification` key so Android always invokes `FirebaseMessagingService.onMessageReceived` even when backgrounded).

### iOS: Notification Service Extension (`UNNotificationServiceExtension`)
1. Enable App Groups (`group.app.aura.messaging`) and Keychain Sharing on both the main app target and the NSE target.
2. Store session/identity keys in the shared Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`) and the `hideContentAndIntent` boolean in `UserDefaults(suiteName: "group.app.aura.messaging")`.
3. In `didReceive(_ request:withContentHandler:)`:
   - If `hideContentAndIntent == true`, immediately display `"New message from <senderDisplayName>"`.
   - Otherwise, unwrap key from shared Keychain, decrypt `ciphertextB64`, and format `"<Sender> • <Intent>: <Text>"` (e.g., `"Ananya • Reassuring: A little busy."`).
   - On any decryption error or 30s extension timeout (`serviceExtensionTimeWillExpire`), fall back to `"New message from <senderDisplayName>"`.

### Android: Custom `FirebaseMessagingService`
1. Subclass `FirebaseMessagingService` and override `onMessageReceived(remoteMessage)`.
2. Read `hideContentAndIntent` from `EncryptedSharedPreferences`.
3. If `false`, unwrap the local session key via `AndroidKeyStore`, decrypt the `data` payload, and post a local `NotificationCompat.Builder` notification with `"<Sender> • <Intent>: <Text>"`.
4. If `true` or decryption fails, display `"New message from <senderDisplayName>"`.

