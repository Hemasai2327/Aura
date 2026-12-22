import { MAX_ENCRYPTED_ENVELOPE_BYTES, MAX_REQUEST_BODY_BYTES } from "@aura/contracts";
import { assertProductionReleaseGate } from "./release-gate";

export type DeploymentEnvironment = "development" | "test" | "staging" | "production";

export interface ServerConfig {
  env: DeploymentEnvironment;
  port: number;
  databaseUrl: string;
  redisUrl: string;
  apiBaseUrl: string;
  socketUrl: string;
  corsOrigins: string[];
  jwtAccessSecret: string;
  jwtRefreshSecret: string;
  cryptoMode: string;
  alphaCryptoMode?: string;
  authMode: "dev-header" | "jwt-verified";
  identityVerifier: "oidc-jwks" | "test-fake";
  allowDevAuth: boolean;
  demoMode: boolean;
  logLevel: "debug" | "info" | "warn" | "error";
  maxBodyBytes: number;
  maxEnvelopeBytes: number;
}

const VALID_ENVS = new Set<DeploymentEnvironment>([
  "development",
  "test",
  "staging",
  "production",
]);

const VALID_LOG_LEVELS = new Set(["debug", "info", "warn", "error"]);
const LOCAL_HOSTNAMES = new Set([
  "localhost",
  "localhost.",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "[::1]",
  "::",
  "[::]",
]);

function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    LOCAL_HOSTNAMES.has(normalized) ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".localhost.") ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized)
  );
}
const PLACEHOLDER_SECRET = "replace_with_32_plus_char_random_secret";

function parseDeploymentEnv(raw: NodeJS.ProcessEnv): DeploymentEnvironment {
  const auraEnv = raw.AURA_ENV?.trim();
  const nodeEnv = raw.NODE_ENV?.trim();
  if (nodeEnv === "production" && auraEnv && auraEnv !== "production") {
    throw new Error(
      `Conflicting environment configuration: NODE_ENV="production" cannot be downgraded by AURA_ENV="${auraEnv}".`
    );
  }
  const candidate = auraEnv || nodeEnv || "development";
  if (!VALID_ENVS.has(candidate as DeploymentEnvironment)) {
    throw new Error(
      `Invalid environment "${candidate}". Expected development, test, staging, or production.`
    );
  }
  return candidate as DeploymentEnvironment;
}

function parsePort(rawPort: string | undefined): number {
  if (!rawPort || rawPort.trim() === "") {
    return 4000;
  }
  const port = Number(rawPort.trim());
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT "${rawPort}". Expected integer between 1 and 65535.`);
  }
  return port;
}

function parseUrlField(
  value: string | undefined,
  name: string,
  opts: {
    required: boolean;
    fallback?: string;
    allowedProtocols: string[];
    allowLocalhost: boolean;
  }
): string {
  const trimmed = value?.trim();
  const effective = trimmed && trimmed.length > 0 ? trimmed : opts.fallback;
  if (!effective) {
    throw new Error(`Missing required server configuration: ${name}.`);
  }

  let parsed: URL;
  try {
    parsed = new URL(effective);
  } catch {
    throw new Error(`Invalid URL in server configuration for ${name}.`);
  }

  if (!opts.allowedProtocols.includes(parsed.protocol)) {
    throw new Error(
      `Invalid protocol for ${name}: expected ${opts.allowedProtocols.join(" or ")}.`
    );
  }

  if (!opts.allowLocalhost && isLocalHostname(parsed.hostname)) {
    throw new Error(`Localhost is not allowed for ${name} outside development.`);
  }

  return effective;
}

function parseCorsOrigins(
  rawCors: string | undefined,
  env: DeploymentEnvironment
): string[] {
  const trimmed = rawCors?.trim();
  const isDevLike = env === "development" || env === "test";

  if (!trimmed) {
    if (isDevLike) {
      return ["http://localhost:8081", "http://localhost:3000"];
    }
    throw new Error("Missing required server configuration: CORS_ORIGIN.");
  }

  const origins = trimmed
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (origins.length === 0) {
    throw new Error("CORS_ORIGIN must contain at least one explicit origin.");
  }

  for (const origin of origins) {
    if (origin === "*") {
      throw new Error("Wildcard '*' is not allowed in CORS_ORIGIN.");
    }
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error(`Invalid origin URL in CORS_ORIGIN.`);
    }
    if (env === "production" && parsed.protocol !== "https:") {
      throw new Error("CORS_ORIGIN entries must use https:// in production.");
    }
    if (!isDevLike && isLocalHostname(parsed.hostname)) {
      throw new Error("Localhost is not allowed in CORS_ORIGIN outside development.");
    }
  }

  return origins;
}

function parseSecret(
  rawSecret: string | undefined,
  name: string,
  env: DeploymentEnvironment
): string {
  const trimmed = rawSecret?.trim();
  const isDevLike = env === "development" || env === "test";

  if (!trimmed) {
    if (isDevLike) {
      return PLACEHOLDER_SECRET;
    }
    throw new Error(`Missing required server configuration: ${name}.`);
  }

  if (!isDevLike && (trimmed.length < 32 || trimmed === PLACEHOLDER_SECRET)) {
    throw new Error(
      `${name} must be at least 32 characters and non-placeholder in ${env}.`
    );
  }

  return trimmed;
}

export function resolveCorsOrigins(raw: NodeJS.ProcessEnv = process.env): string[] {
  const env = parseDeploymentEnv(raw);
  return parseCorsOrigins(raw.CORS_ORIGIN, env);
}

export function isSocketOriginAllowed(
  origin: string | undefined,
  raw: NodeJS.ProcessEnv = process.env
): boolean {
  if (!origin) {
    return true;
  }
  try {
    const allowed = resolveCorsOrigins(raw);
    return allowed.includes(origin);
  } catch {
    return false;
  }
}

export function parseServerEnv(raw: NodeJS.ProcessEnv = process.env): ServerConfig {
  const env = parseDeploymentEnv(raw);
  const isDevLike = env === "development" || env === "test";
  const isProd = env === "production";

  if (isProd) {
    assertProductionReleaseGate({ ...raw, NODE_ENV: "production" });
  } else {
    assertProductionReleaseGate(raw);
  }

  const port = parsePort(raw.PORT);

  const databaseUrl = parseUrlField(raw.DATABASE_URL, "DATABASE_URL", {
    required: true,
    fallback: isDevLike
      ? "postgresql://aura:aura_dev_change_me@localhost:5435/aura?schema=public"
      : undefined,
    allowedProtocols: ["postgresql:", "postgres:"],
    allowLocalhost: isDevLike,
  });

  const redisUrl = parseUrlField(raw.REDIS_URL, "REDIS_URL", {
    required: !isDevLike,
    fallback: isDevLike ? "redis://localhost:6380" : undefined,
    allowedProtocols: isProd ? ["rediss:", "redis:"] : ["redis:", "rediss:"],
    allowLocalhost: isDevLike,
  });

  const apiBaseUrl = parseUrlField(raw.AURA_API_URL, "AURA_API_URL", {
    required: !isDevLike,
    fallback: isDevLike ? `http://localhost:${port}/v1` : undefined,
    allowedProtocols: isProd ? ["https:"] : ["http:", "https:"],
    allowLocalhost: isDevLike,
  });

  const socketUrl = parseUrlField(raw.AURA_SOCKET_URL, "AURA_SOCKET_URL", {
    required: !isDevLike,
    fallback: isDevLike ? `http://localhost:${port}` : undefined,
    allowedProtocols: isProd ? ["wss:", "https:"] : ["ws:", "wss:", "http:", "https:"],
    allowLocalhost: isDevLike,
  });

  const corsOrigins = parseCorsOrigins(raw.CORS_ORIGIN, env);
  const jwtAccessSecret = parseSecret(raw.JWT_ACCESS_SECRET, "JWT_ACCESS_SECRET", env);
  const jwtRefreshSecret = parseSecret(raw.JWT_REFRESH_SECRET, "JWT_REFRESH_SECRET", env);

  const authModeRaw = (raw.AURA_AUTH_MODE ?? (isDevLike ? "dev-header" : "jwt-verified")).trim();
  if (authModeRaw !== "dev-header" && authModeRaw !== "jwt-verified") {
    throw new Error(`Invalid AURA_AUTH_MODE "${authModeRaw}".`);
  }

  const identityVerifierRaw = (
    raw.AURA_IDENTITY_VERIFIER ?? (isDevLike ? "test-fake" : "oidc-jwks")
  ).trim();
  if (identityVerifierRaw !== "oidc-jwks" && identityVerifierRaw !== "test-fake") {
    throw new Error(`Invalid AURA_IDENTITY_VERIFIER "${identityVerifierRaw}".`);
  }
  if (!isDevLike && identityVerifierRaw === "test-fake") {
    throw new Error(
      `Local test-fake identity verifier is forbidden in ${env}.`
    );
  }

  const logLevelRaw = (raw.LOG_LEVEL ?? "info").trim();
  const logLevel = VALID_LOG_LEVELS.has(logLevelRaw)
    ? (logLevelRaw as ServerConfig["logLevel"])
    : "info";

  return {
    env,
    port,
    databaseUrl,
    redisUrl,
    apiBaseUrl,
    socketUrl,
    corsOrigins,
    jwtAccessSecret,
    jwtRefreshSecret,
    cryptoMode: (raw.AURA_CRYPTO_MODE ?? "alpha-envelope-v1").trim(),
    alphaCryptoMode: raw.AURA_ALPHA_CRYPTO_MODE?.trim() || undefined,
    authMode: authModeRaw,
    identityVerifier: identityVerifierRaw,
    allowDevAuth: raw.AURA_ALLOW_DEV_AUTH === "true",
    demoMode: raw.AURA_DEMO_MODE === "true",
    logLevel,
    maxBodyBytes: MAX_REQUEST_BODY_BYTES,
    maxEnvelopeBytes: MAX_ENCRYPTED_ENVELOPE_BYTES,
  };
}
