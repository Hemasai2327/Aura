const PLACEHOLDER_SECRET = "replace_with_32_plus_char_random_secret";
const PRODUCTION_CRYPTO_MODES = new Set(["libsignal-v1", "openmls-v1"]);

export interface ReleaseGateEnv {
  NODE_ENV?: string;
  AURA_ENV?: string;
  AURA_CRYPTO_MODE?: string;
  AURA_ALPHA_CRYPTO_MODE?: string;
  AURA_AUTH_MODE?: string;
  AURA_IDENTITY_VERIFIER?: string;
  AURA_ALLOW_DEV_AUTH?: string;
  AURA_DEMO_MODE?: string;
  EXPO_PUBLIC_DEMO_MODE?: string;
  AURA_API_URL?: string;
  AURA_SOCKET_URL?: string;
  EXPO_PUBLIC_API_URL?: string;
  EXPO_PUBLIC_SOCKET_URL?: string;
  JWT_ACCESS_SECRET?: string;
  JWT_REFRESH_SECRET?: string;
  [key: string]: string | undefined;
}

function isStrongSecret(value: string | undefined): boolean {
  return Boolean(value && value.trim().length >= 32 && value.trim() !== PLACEHOLDER_SECRET);
}

/**
 * Fail-closed startup gate for production deployments.
 * Rejects alpha crypto, fake/dev auth, weak secrets, and demo builds wired to live APIs.
 */
export function assertProductionReleaseGate(env: ReleaseGateEnv = process.env): void {
  const isDemo = env.AURA_DEMO_MODE === "true" || env.EXPO_PUBLIC_DEMO_MODE === "true";
  const candidateUrls = [
    env.AURA_API_URL?.trim(),
    env.AURA_SOCKET_URL?.trim(),
    env.EXPO_PUBLIC_API_URL?.trim(),
    env.EXPO_PUBLIC_SOCKET_URL?.trim(),
  ].filter((url): url is string => Boolean(url));
  if (isDemo && candidateUrls.some((url) => url !== "offline://demo")) {
    throw new Error(
      "Release gate failure: demo builds must never connect to a live API."
    );
  }

  const nodeEnv = env.NODE_ENV?.trim();
  const auraEnv = env.AURA_ENV?.trim();
  const identityVerifier = env.AURA_IDENTITY_VERIFIER?.trim();

  if (
    (auraEnv === "staging" || auraEnv === "production" || nodeEnv === "production") &&
    identityVerifier &&
    identityVerifier !== "oidc-jwks"
  ) {
    throw new Error(
      `Release gate failure: identity verifier ("${identityVerifier}") is forbidden in staging/production; only oidc-jwks is allowed.`
    );
  }

  if (nodeEnv !== "production" && auraEnv !== "production") {
    return;
  }

  const alphaCryptoMode = env.AURA_ALPHA_CRYPTO_MODE?.trim();
  if (alphaCryptoMode) {
    throw new Error(
      `Release gate failure: alpha crypto mode ("${alphaCryptoMode}") cannot be enabled in production.`
    );
  }

  const cryptoMode = env.AURA_CRYPTO_MODE?.trim();
  if (!cryptoMode || !PRODUCTION_CRYPTO_MODES.has(cryptoMode)) {
    throw new Error(
      "Release gate failure: production requires audited crypto mode (libsignal-v1 or openmls-v1); alpha crypto is blocked."
    );
  }

  if (env.AURA_ALLOW_DEV_AUTH === "true") {
    throw new Error(
      "Release gate failure: dev auth cannot be enabled in production."
    );
  }

  if (env.AURA_AUTH_MODE?.trim() !== "jwt-verified") {
    throw new Error(
      "Release gate failure: production auth mode must be jwt-verified."
    );
  }

  if (!isStrongSecret(env.JWT_ACCESS_SECRET)) {
    throw new Error(
      "Release gate failure: JWT_ACCESS_SECRET must be at least 32 characters and non-placeholder in production."
    );
  }

  if (!isStrongSecret(env.JWT_REFRESH_SECRET)) {
    throw new Error(
      "Release gate failure: JWT_REFRESH_SECRET must be at least 32 characters and non-placeholder in production."
    );
  }
}
