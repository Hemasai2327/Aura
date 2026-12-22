# AURA API & Baseline Verification

## Recorded Baseline Environment
- **Base Git Revision:** `6c8227dd6690b8f765c03a88ce9eb8d0275ebe9a`
- **Local Node.js:** `v24.19.0` (CI pinned: `22.14.0`, `engines.node >=18.18.0`)
- **Pinned pnpm:** `11.5.2` (via `packageManager: "pnpm@11.5.2"`)

## Verification Commands
```bash
pnpm run lint
pnpm run typecheck
pnpm run build
pnpm test
pnpm run test:mobile
pnpm run security:check
```

## Integration / E2E Smoke Test
With Postgres (`:5435`) and Redis (`:6380`) running (via `pnpm run infra:up` or CI service containers):
```bash
pnpm --filter @aura/api exec prisma migrate deploy
node apps/api/dist/main.js &
pnpm run test:e2e
```

`scripts/e2e-smoke.mjs` uses synthetic `smoke_a_*` / `smoke_b_*` fixtures only, asserts exact HTTP status codes (`200`/`201`) and Socket.IO `conversation.join`, and removes all created fixtures in `finally`.

If Docker/Postgres is not running locally, `apps/api/tests/db-smoke-cleanup.test.mjs` verifies migration SQL integrity and `finally` cleanup behavior against an ephemeral in-memory Prisma double, while CI exercises the full Postgres/Redis service containers.
