import {
  createHash,
  createHmac,
  createPublicKey,
  timingSafeEqual,
  verify as cryptoVerify,
  type JsonWebKey,
  type KeyObject,
} from "crypto";
import { Injectable, UnauthorizedException } from "@nestjs/common";
import type { DeploymentEnvironment } from "../config/env";

export interface VerifiedIdentity {
  provider: string;
  subject: string;
  emailHash?: string;
  nonce?: string;
  issuedAt: Date;
  expiresAt: Date;
}

export interface IdentityVerifier {
  verify(assertion: string, expectedNonce?: string): Promise<VerifiedIdentity>;
}

const CLOCK_SKEW_SECONDS = 60;
const ALLOWED_OIDC_ALGS = new Set(["RS256", "ES256"]);

interface JwtHeader {
  alg?: unknown;
  kid?: unknown;
  typ?: unknown;
}

interface JwtPayload {
  iss?: unknown;
  aud?: unknown;
  sub?: unknown;
  exp?: unknown;
  iat?: unknown;
  nbf?: unknown;
  nonce?: unknown;
  email?: unknown;
  email_verified?: unknown;
  emailHash?: unknown;
}

function decodeBase64UrlJson<T>(segment: string): T {
  try {
    const json = Buffer.from(segment, "base64url").toString("utf8");
    const parsed = JSON.parse(json) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("Expected JSON object");
    }
    return parsed as T;
  } catch {
    throw new UnauthorizedException("Invalid identity assertion encoding.");
  }
}

function splitJwt(assertion: string): [string, string, string] {
  if (typeof assertion !== "string") {
    throw new UnauthorizedException("Invalid identity assertion.");
  }
  const parts = assertion.trim().split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new UnauthorizedException("Malformed identity assertion.");
  }
  return [parts[0], parts[1], parts[2]];
}

function validateClaims(
  payload: JwtPayload,
  opts: {
    allowedIssuers: Set<string>;
    audience: string;
    expectedNonce?: string;
    nowSeconds?: number;
  }
): VerifiedIdentity {
  const nowSec = opts.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (typeof payload.iss !== "string" || !opts.allowedIssuers.has(payload.iss)) {
    throw new UnauthorizedException("Invalid identity issuer.");
  }

  const audMatch =
    payload.aud === opts.audience ||
    (Array.isArray(payload.aud) && payload.aud.includes(opts.audience));
  if (!audMatch) {
    throw new UnauthorizedException("Invalid identity audience.");
  }

  if (typeof payload.sub !== "string" || payload.sub.trim().length < 1 || payload.sub.length > 256) {
    throw new UnauthorizedException("Identity assertion missing valid subject claim.");
  }

  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    throw new UnauthorizedException("Identity assertion missing expiration.");
  }
  if (payload.exp + CLOCK_SKEW_SECONDS <= nowSec) {
    throw new UnauthorizedException("Identity assertion expired.");
  }

  if (typeof payload.iat !== "number" || !Number.isFinite(payload.iat)) {
    throw new UnauthorizedException("Identity assertion missing issued-at claim.");
  }
  if (payload.iat - CLOCK_SKEW_SECONDS > nowSec) {
    throw new UnauthorizedException("Identity assertion not yet valid.");
  }

  if (payload.nbf !== undefined) {
    if (typeof payload.nbf !== "number" || payload.nbf - CLOCK_SKEW_SECONDS > nowSec) {
      throw new UnauthorizedException("Identity assertion not yet valid.");
    }
  }

  if (opts.expectedNonce !== undefined) {
    if (typeof payload.nonce !== "string" || payload.nonce !== opts.expectedNonce) {
      throw new UnauthorizedException("Identity assertion nonce mismatch.");
    }
  }

  // Derive emailHash only from a verified provider email claim; never trust raw client emailHash.
  let emailHash: string | undefined;
  if (typeof payload.email === "string" && payload.email_verified === true) {
    emailHash = createHash("sha256")
      .update(`verified-email:${payload.email.trim().toLowerCase()}`)
      .digest("hex");
  }

  return {
    provider: payload.iss,
    subject: payload.sub.trim(),
    ...(emailHash ? { emailHash } : {}),
    ...(typeof payload.nonce === "string" ? { nonce: payload.nonce } : {}),
    issuedAt: new Date(payload.iat * 1000),
    expiresAt: new Date(payload.exp * 1000),
  };
}

export interface OidcJwtVerifierOptions {
  allowedIssuers: string[];
  audience: string;
  jwksByKid?: Map<string, JsonWebKey>;
  resolveKey?: (kid: string | undefined, issuer: string) => Promise<KeyObject | JsonWebKey | null>;
}

export class OidcJwtIdentityVerifier implements IdentityVerifier {
  private readonly allowedIssuers: Set<string>;
  private readonly audience: string;
  private readonly jwksByKid: Map<string, JsonWebKey>;
  private readonly resolveKey?: OidcJwtVerifierOptions["resolveKey"];

  constructor(options: OidcJwtVerifierOptions) {
    if (options.allowedIssuers.length === 0) {
      throw new Error("OidcJwtIdentityVerifier requires at least one allowed issuer.");
    }
    this.allowedIssuers = new Set(options.allowedIssuers);
    this.audience = options.audience;
    this.jwksByKid = options.jwksByKid ?? new Map();
    this.resolveKey = options.resolveKey;
  }

  async verify(assertion: string, expectedNonce?: string): Promise<VerifiedIdentity> {
    const [headerB64, payloadB64, sigB64] = splitJwt(assertion);
    const header = decodeBase64UrlJson<JwtHeader>(headerB64);

    if (typeof header.alg !== "string" || !ALLOWED_OIDC_ALGS.has(header.alg)) {
      throw new UnauthorizedException("Unsupported identity assertion algorithm.");
    }

    const payload = decodeBase64UrlJson<JwtPayload>(payloadB64);
    const issuer = typeof payload.iss === "string" ? payload.iss : "";
    const kid = typeof header.kid === "string" ? header.kid : undefined;

    let keyInput: KeyObject | JsonWebKey | null = null;
    if (this.resolveKey) {
      keyInput = await this.resolveKey(kid, issuer);
    } else if (kid && this.jwksByKid.has(kid)) {
      keyInput = this.jwksByKid.get(kid) ?? null;
    }

    if (!keyInput) {
      throw new UnauthorizedException("Unknown identity signing key.");
    }

    const keyObject =
      keyInput instanceof Object && "type" in keyInput
        ? (keyInput as KeyObject)
        : createPublicKey({ key: keyInput as JsonWebKey, format: "jwk" });

    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
    const signature = Buffer.from(sigB64, "base64url");
    const isValid =
      header.alg === "ES256"
        ? cryptoVerify(
            "sha256",
            signingInput,
            { key: keyObject, dsaEncoding: "ieee-p1363" },
            signature
          )
        : cryptoVerify("sha256", signingInput, keyObject, signature);

    if (!isValid) {
      throw new UnauthorizedException("Invalid identity assertion signature.");
    }

    return validateClaims(payload, {
      allowedIssuers: this.allowedIssuers,
      audience: this.audience,
      expectedNonce,
    });
  }
}

export interface LocalFakeVerifierOptions {
  env: DeploymentEnvironment;
  issuer: string;
  audience: string;
  secret?: string;
}

/**
 * Deterministic HMAC-signed identity assertion verifier for local dev/test only.
 * Hard-fails if instantiated in staging or production.
 */
export class LocalFakeIdentityVerifier implements IdentityVerifier {
  private readonly issuer: string;
  private readonly audience: string;
  private readonly secret: string;

  constructor(options: LocalFakeVerifierOptions) {
    if (options.env !== "development" && options.env !== "test") {
      throw new Error(
        `LocalFakeIdentityVerifier is forbidden in ${options.env}; use OidcJwtIdentityVerifier.`
      );
    }
    this.issuer = options.issuer;
    this.audience = options.audience;
    this.secret = options.secret ?? "local_test_only_identity_verifier_secret_32ch";
  }

  mintTestAssertion(claims: {
    subject: string;
    issuer?: string;
    audience?: string;
    nonce?: string;
    expiresInSeconds?: number;
  }): string {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = Buffer.from(
      JSON.stringify({ alg: "HS256", typ: "JWT", kid: "local-test" }),
      "utf8"
    ).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({
        iss: claims.issuer ?? this.issuer,
        aud: claims.audience ?? this.audience,
        sub: claims.subject,
        iat: nowSec - 1,
        exp: nowSec + (claims.expiresInSeconds ?? 300),
        ...(claims.nonce ? { nonce: claims.nonce } : {}),
      }),
      "utf8"
    ).toString("base64url");
    const sig = createHmac("sha256", this.secret)
      .update(`${header}.${payload}`)
      .digest("base64url");
    return `${header}.${payload}.${sig}`;
  }

  async verify(assertion: string, expectedNonce?: string): Promise<VerifiedIdentity> {
    const [headerB64, payloadB64, sigB64] = splitJwt(assertion);
    const header = decodeBase64UrlJson<JwtHeader>(headerB64);

    if (header.alg !== "HS256") {
      throw new UnauthorizedException("Unsupported test identity assertion algorithm.");
    }

    const expectedSig = createHmac("sha256", this.secret)
      .update(`${headerB64}.${payloadB64}`)
      .digest();
    const providedSig = Buffer.from(sigB64, "base64url");
    if (
      expectedSig.length !== providedSig.length ||
      !timingSafeEqual(expectedSig, providedSig)
    ) {
      throw new UnauthorizedException("Invalid identity assertion signature.");
    }

    const payload = decodeBase64UrlJson<JwtPayload>(payloadB64);
    return validateClaims(payload, {
      allowedIssuers: new Set([this.issuer]),
      audience: this.audience,
      expectedNonce,
    });
  }
}

@Injectable()
export class IdentityService implements IdentityVerifier {
  private verifier: IdentityVerifier;

  static withVerifier(verifier: IdentityVerifier): IdentityService {
    const instance = Object.create(IdentityService.prototype) as IdentityService;
    instance.verifier = verifier;
    return instance;
  }

  constructor() {
    const auraEnv = (process.env.AURA_ENV?.trim() ||
      process.env.NODE_ENV?.trim() ||
      "development") as DeploymentEnvironment;
    const mode = (
      process.env.AURA_IDENTITY_VERIFIER?.trim() ||
      (auraEnv === "development" || auraEnv === "test" ? "test-fake" : "oidc-jwks")
    );

    if (mode === "test-fake") {
      this.verifier = new LocalFakeIdentityVerifier({
        env: auraEnv,
        issuer: process.env.AURA_OIDC_ISSUER?.trim() || "https://local.aura.test",
        audience: process.env.AURA_OIDC_AUDIENCE?.trim() || "aura-api",
        secret:
          process.env.AURA_FAKE_IDENTITY_SECRET?.trim() ||
          process.env.JWT_ACCESS_SECRET?.trim() ||
          undefined,
      });
      return;
    }

    if (mode !== "oidc-jwks") {
      throw new Error(`Invalid AURA_IDENTITY_VERIFIER "${mode}".`);
    }

    const issuers = (process.env.AURA_OIDC_ISSUER ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const audience = process.env.AURA_OIDC_AUDIENCE?.trim() || "aura-api";
    this.verifier = new OidcJwtIdentityVerifier({
      allowedIssuers: issuers.length > 0 ? issuers : ["https://accounts.google.com"],
      audience,
    });
  }

  verify(assertion: string, expectedNonce?: string): Promise<VerifiedIdentity> {
    return this.verifier.verify(assertion, expectedNonce);
  }
}
