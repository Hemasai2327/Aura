# AURA Operations Runbook (Staging & Pre-Production)

This runbook covers manual staging deployment, one-shot database migrations, schema-safe rollback, backup and isolated restore rehearsals, aggregate-only observability, alerts, and incident response for `@aura/api`.

## 1. Non-Negotiable Privacy & Security Rules

- **Zero-knowledge guarantee:** Operators must **never** log, inspect, export, or store plaintext message contents, decrypted payloads, cryptographic keys, prekeys, session secrets, raw emotion labels/signals, or biometric data.
- **No auto-deploy:** Staging deployments are strictly manual via `.github/workflows/deploy-staging.yml` (`workflow_dispatch`) with explicit `confirm_staging=DEPLOY_STAGING` confirmation.
- **Immutable artifacts:** Always deploy by immutable commit SHA tag (`sha-<40-char-sha>`), never `latest`.
- **Fail-closed configuration:** Staging must run with `AURA_AUTH_MODE=jwt-verified`, `AURA_IDENTITY_VERIFIER=oidc-jwks`, `AURA_ALLOW_DEV_AUTH=false`, `AURA_DEMO_MODE=false`, and non-placeholder secrets ≥ 32 characters.
- **Network isolation:** PostgreSQL (`postgres:16-alpine`) and Redis (`redis:7-alpine`) live solely on the Compose `internal` network and must never be bound to public host ports.

## 2. Required Staging Secrets & Environment Variables

Inject values through your secret manager or an untracked host env file (never commit `.env` files to Git):

| Variable | Purpose | Notes |
| --- | --- | --- |
| `AURA_API_IMAGE` | Immutable SHA-tagged API image | e.g. `ghcr.io/<org>/<repo>/aura-api:sha-<commit>` |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | PostgreSQL container credentials | Use least-privilege app role |
| `DATABASE_URL` | API & migrator connection URI | Hostname `postgres` on internal network |
| `REDIS_PASSWORD` / `REDIS_URL` | Authenticated Redis URI | Hostname `redis` on internal network |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | Token signing secrets | ≥ 32 random chars, distinct values |
| `AURA_OIDC_ISSUER` / `AURA_OIDC_AUDIENCE` | OIDC JWKS verification | Required in staging/production |
| `AURA_API_URL` / `AURA_SOCKET_URL` | Public staging URLs | Non-localhost; HTTPS/WSS behind TLS proxy |
| `CORS_ORIGIN` / `INVITE_BASE_URL` | Explicit allowed origins & invite base | No wildcard `*` |

## 3. Staging Deploy & Migration-Once Procedure

1. **Build & validate candidate image (GitHub Actions):**
   - Open Actions → **Deploy Staging (Manual)** → **Run workflow**.
   - Enter `DEPLOY_STAGING` in `confirm_staging` (and optional `release_ref`).
   - Wait for `validate-and-build` to pass release-gate checks, Compose syntax check, and push the immutable `sha-<commit>` image.
2. **Pre-deploy backup check:**
   - Confirm a fresh encrypted PostgreSQL backup completed successfully before running any schema migration (see Section 5).
3. **Pull & inspect on the staging host:**
   - Export `AURA_API_IMAGE` to the exact `sha-<commit>` printed in the workflow summary.
   - Verify no pending destructive migrations exist in `apps/api/prisma/migrations/`.
   - Run:
     ```bash
     docker compose -f deploy/compose.staging.yml pull
     ```
4. **Run the one-shot migration job once, then start/update the API:**
   - Compose enforces `migrate` (`prisma migrate deploy`) running with `restart: "no"` and completing with exit code `0` before `api` starts:
     ```bash
     docker compose -f deploy/compose.staging.yml up -d postgres redis
     docker compose -f deploy/compose.staging.yml run --rm migrate
     docker compose -f deploy/compose.staging.yml up -d --no-deps api
     ```
   - Never run `prisma migrate dev` or `prisma db push` in staging or production.
5. **Post-deploy smoke verification:**
   - Confirm container health:
     ```bash
     docker compose -f deploy/compose.staging.yml ps
     curl -sf http://127.0.0.1:4000/v1/health
     ```
   - Verify `status: "ok"` and `zeroPlaintextLogs: true`.
   - Confirm zero migration errors, zero startup release-gate errors, and normal 5xx rate for 10 minutes.

## 4. Rollback Rules

- **Application rollback is ONLY allowed when schema compatibility is proven** (i.e., the previous image's Prisma client and queries work safely against the currently deployed database schema).
- Prefer **expand-and-contract** migrations so new columns/tables are additive and old images remain compatible during the rollback window.
- **If schema compatibility is NOT proven** (column dropped/renamed, type altered, or new `NOT NULL` constraint without default):
  - **Do NOT blindly roll back the image.**
  - Either roll forward with a hotfix image, or execute a full database restore into a clean environment (Section 5) before redeploying the previous image.
- **Rollback steps (when schema-compatible):**
  1. Set `AURA_API_IMAGE` to the previously verified immutable `sha-<previous>` tag.
  2. Restart only the `api` service (do **not** re-run migrations):
     ```bash
     docker compose -f deploy/compose.staging.yml up -d --no-deps api
     ```
  3. Verify `GET /v1/health` and monitor error/latency dashboards.
  4. Document the rollback reason and commit SHA in the incident log.

## 5. Backup & Isolated Restore Rehearsal

### Automated / Pre-Deploy Backup
- Take logical backups with `pg_dump` in custom format (`-Fc`), encrypt at rest with KMS/age/GPG before storing off-host, and retain according to policy.
- Example (run on staging host, writing to encrypted backup storage):
  ```bash
  docker compose -f deploy/compose.staging.yml exec -T postgres \
    pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc \
    > /secure-backups/aura-staging-$(date -u +%Y%m%dT%H%M%SZ).dump
  ```
- Encrypt and upload the dump to off-host backup storage immediately, then remove any unencrypted local copy.

### Isolated Restore Rehearsal (Run Monthly & Before Major Releases)
1. **Never restore over the live staging or production database.**
2. Provision an isolated, network-restricted scratch `postgres:16-alpine` instance with no external ports.
3. Decrypt the target backup into the scratch environment and run `pg_restore --exit-on-error --no-owner -d <scratch_db>`.
4. Verify integrity using **aggregate-only metadata queries**:
   - Confirm `_prisma_migrations` contains the expected applied migration names with zero failed rows.
   - Compare aggregate table counts (`COUNT(*)`) for core tables (`User`, `Device`, `Conversation`, `MessageEnvelope`, `AccountDeletionRequest`) against expected baseline tolerances.
   - Do **not** select ciphertext blobs, email hashes, handles, or user-identifying rows during rehearsal.
5. Record backup timestamp, restore duration (RTO), and pass/fail status.
6. Destroy the scratch container, volume, and decrypted dump file immediately after verification.

## 6. Aggregate-Only Operational Metrics & Redaction Rules

### Allowed Metrics (Aggregate / Low-Cardinality Only)
- HTTP request count, latency percentiles (p50/p95/p99), and status code buckets (2xx/4xx/5xx) by route template (no IDs/query strings).
- WebSocket active connection count, connect/disconnect rates, and delivery ACK latency histograms.
- Rate-limit trigger counts and auth/OIDC verification failure counts (aggregate totals only).
- Message outbox queue depth, oldest pending age, and push dispatch retry/failure counts.
- Process health: CPU, memory, event-loop lag, DB connection pool utilization, Redis ping latency.
- Migration execution status and backup age (seconds since last verified backup).

### Strictly Prohibited in Logs, Traces, Metrics & Error Reports
- Message plaintext, encrypted envelopes/ciphertexts, attachment contents, or HTTP request/response bodies.
- Cryptographic keys (identity keys, signed prekeys, one-time prekeys, session secrets, JWTs, OIDC tokens, API credentials).
- Raw emotion labels, affect/sentiment scores, voice/text features, or any biometric data.
- Personal identifiers in metric labels (`userId`, `deviceId`, `emailHash`, `handle`, `conversationId`, raw IP addresses).

## 7. Alert Definitions

| Alert | Condition | Severity | Initial Action |
| --- | --- | --- | --- |
| API Healthcheck Down | `/v1/health` fails 3 consecutive checks | SEV-1 | Check container status, restart reason, DB/Redis health |
| Elevated 5xx Rate | 5xx > 2% for 5 min (or > 5% for 2 min) | SEV-1 | Check aggregate route errors; evaluate schema-safe rollback |
| API Latency Regression | p95 > 500 ms for 10 min | SEV-2 | Inspect DB pool saturation, Redis latency, CPU/memory |
| PostgreSQL / Redis Unhealthy | Healthcheck failing > 1 min | SEV-1 | Check internal network, disk space, container OOM kills |
| Auth / OIDC Failure Spike | 401/403 rate > 5x baseline for 5 min | SEV-2 | Verify OIDC issuer/JWKS reachability and clock skew |
| Outbox / Push Backlog | Pending outbox age > 5 min or rising | SEV-2 | Check push provider status and worker connectivity |
| Backup Staleness | Last verified backup > 26 hours old | SEV-2 | Trigger manual backup and diagnose scheduler failure |

## 8. Incident Response Checklist

1. **Triage & Assign Severity:** Declare SEV-1 (outage/security) or SEV-2 (degraded/partial) and designate an Incident Commander (IC).
2. **Preserve Privacy During Investigation:** Use aggregate metrics, sanitized error codes, and container health logs only. Never dump request bodies or database rows containing encrypted payloads.
3. **Contain:**
   - If caused by a recent release and schema compatibility is proven, roll back `api` to the previous immutable `sha-*` image.
   - If a secret may be exposed, rotate `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` / DB / Redis credentials immediately and revoke affected sessions.
   - If caused by abuse/flooding, tighten upstream rate limits without loosening auth or CORS rules.
4. **Communicate:** Post status updates every 15 minutes for SEV-1 (60 minutes for SEV-2) with impact scope, mitigation status, and next update time.
5. **Recover & Verify:** Confirm `/v1/health` returns `ok`, 5xx and latency normalize, and outbox/push queues drain.
6. **Post-Incident Review:** Within 48 hours, document timeline, root cause, whether backup/rollback worked as expected, and follow-up preventive actions (blameless review).
