# Project AURA — Starter Monorepo (v0.1.0)

Privacy-first, pair-first messaging built around **sender-confirmed intent**, low-friction **clarification**, and **optional local expression**.

> **Important Security Notice:** The `@aura/crypto` package currently ships an honest **Alpha envelope adapter** (`X25519 + AES-256-GCM` interface). **Do not claim full Signal Double Ratchet E2EE** in production until you swap the adapter for audited `libsignal` or `OpenMLS` and pass an independent security review.

## Monorepo Layout

- `apps/api/` — Modular monolith backend (`NestJS` + `Prisma` PostgreSQL + `Redis/BullMQ` + `Socket.IO`)
  - Complete schema including gap-closing fixes: idempotent `client_msg_id`, monotonic `server_seq`, expiring invite tokens, immediate blocks, device revocation, message-franking abuse reports, and sender-key `encrypted_mood_envelopes`.
  - Zero-knowledge logging: server routes ciphertext and minimal aggregate counts only.
- `apps/mobile/` — `React Native` + `Expo Router` starter app
  - Lean MVP navigation: **`Chats | Mood | Profile`** (zero empty/locked tabs).
  - 1-tap sender-confirmed intent picker, warm `AURA Clarify` templates with cooldown & silent decline, expiring `AURA Mood`, and local `AURA Assist` ambiguity pill.
- `packages/contracts/` — Shared strict TypeScript types & schemas for REST endpoints, WebSocket events, encrypted message envelopes (including `clarification_request` as an encrypted subtype), and zero-knowledge analytics events.
- `packages/emotion-context/` — Deterministic Layer-1 ambiguity detector (English + romanized Hinglish/Tanglish micro-messages) with per-contact local suppression and crisis-keyword guardrail.
- `packages/crypto/` — Pluggable E2EE adapter interface, zero-plaintext assertion guard, and `O(1)` mood sender-key rotation helper.

## Quick Start

```bash
# 1. Start PostgreSQL 16 and Redis 7
cp .env.example .env
npm run infra:up

# 2. Install dependencies
npm install

# 3. Generate Prisma client & run initial migration
npm --workspace=@aura/api run prisma:generate
npm --workspace=@aura/api run prisma:migrate

# 4. Run backend API
npm run dev:api

# 5. Run mobile app (Expo dev build)
npm run dev:mobile
```

## Testing

```bash
npm test
```

## Global & Compliance Checklist Baked In
- **Zero biometric storage:** Facial landmarks stay strictly ephemeral on-device in RAM (never sent to or stored on servers).
- **18+ pilot gating:** `age_confirmed_18_plus` required in registration consent records.
- **Store deletion requirements:** `DELETE /v1/account` in-app endpoint + ready-to-wire external web deletion URL.
- **No emotion surveillance / workplace use:** Intent is always sender-confirmed; `AURA Assist` only detects text ambiguity locally.
