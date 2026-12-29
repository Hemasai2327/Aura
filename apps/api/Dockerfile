# syntax=docker/dockerfile:1.7

FROM node:22-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
# Prisma engines on Alpine (musl) require OpenSSL libraries at build and runtime.
RUN apk add --no-cache openssl \
  && corepack enable \
  && corepack prepare pnpm@11.5.2 --activate

FROM base AS deps
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/crypto/package.json ./packages/crypto/package.json
COPY apps/api/package.json ./apps/api/package.json

RUN pnpm install --frozen-lockfile --filter @aura/api...

FROM deps AS builder
WORKDIR /app

COPY packages/contracts ./packages/contracts
COPY packages/crypto ./packages/crypto
COPY apps/api ./apps/api

RUN pnpm --filter @aura/api prisma:generate \
  && pnpm --filter @aura/contracts build \
  && pnpm --filter @aura/crypto build \
  && pnpm --filter @aura/api build

FROM node:22-alpine AS runtime
WORKDIR /app

ENV PORT=4000
RUN apk add --no-cache openssl

COPY --from=builder --chown=node:node /app/package.json /app/pnpm-workspace.yaml /app/.npmrc ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=builder --chown=node:node /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=builder --chown=node:node /app/packages/crypto/package.json ./packages/crypto/package.json
COPY --from=builder --chown=node:node /app/packages/crypto/dist ./packages/crypto/dist
COPY --from=builder --chown=node:node /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder --chown=node:node /app/apps/api/dist ./apps/api/dist
COPY --from=builder --chown=node:node /app/apps/api/prisma ./apps/api/prisma

USER node

EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "const port = process.env.PORT || '4000'; fetch('http://127.0.0.1:' + port + '/v1/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1));"

CMD ["node", "apps/api/dist/main.js"]
