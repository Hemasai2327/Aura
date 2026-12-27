import type {
  CreateDeletionRequestDTO,
  CreateSessionDTO,
  EncryptedEnvelopeDTO,
  EncryptedMoodUpdateDTO,
  LogoutSessionDTO,
  MoodVisibility,
  ReceiptStatus,
  RecordReceiptDTO,
  RefreshSessionDTO,
  RegisterDTO,
  RegisterPushTokenDTO,
  ReportAbuseDTO,
} from "./index";

export const MAX_ENCRYPTED_ENVELOPE_BYTES = 64 * 1024; // 64 KiB
export const MAX_REQUEST_BODY_BYTES = 128 * 1024; // 128 KiB

export const ALLOWED_CIPHER_VERSIONS = [
  "alpha-envelope-v1",
  "signal-dr-v1",
  "mls-v1",
] as const;

export const ALLOWED_PLATFORMS = ["ios", "android", "web"] as const;

export const ALLOWED_MOOD_VISIBILITIES: readonly MoodVisibility[] = [
  "only_me",
  "selected_contacts",
  "accepted_contacts",
] as const;

export const ALLOWED_ABUSE_REASONS = [
  "harassment",
  "coercion",
  "impersonation",
  "spam",
  "other",
] as const;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64_REGEX = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const HANDLE_REGEX = /^[a-zA-Z0-9_.-]{2,64}$/;
const EMAIL_HASH_REGEX = /^[a-zA-Z0-9_+/=-]{16,256}$/;
const TERMS_VERSION_REGEX = /^v\d+(?:\.\d+){0,2}$/;
const KEY_ID_REGEX = /^[a-zA-Z0-9_.:+/=-]{1,128}$/;
const INVITE_TOKEN_REGEX = /^[A-Za-z0-9_-]{16,128}$/;
const ISO_DATETIME_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export class SchemaValidationError extends Error {
  readonly code: "VALIDATION_ERROR" | "PAYLOAD_TOO_LARGE";
  readonly statusCode: 400 | 413;
  readonly issues: string[];

  constructor(
    message: string,
    issues: string[],
    statusCode: 400 | 413 = 400
  ) {
    super(message);
    this.name = "SchemaValidationError";
    this.code = statusCode === 413 ? "PAYLOAD_TOO_LARGE" : "VALIDATION_ERROR";
    this.statusCode = statusCode;
    this.issues = issues;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertPlainObject(
  value: unknown,
  path: string
): asserts value is Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new SchemaValidationError(`Invalid ${path} payload.`, [
      `Expected object at "${path}"`,
    ]);
  }
}

function rejectUnknownKeys(
  obj: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  prefix = ""
): void {
  const unexpected: string[] = [];
  for (const key of Object.keys(obj)) {
    const keyPath = prefix ? `${prefix}.${key}` : key;
    if (!allowedKeys.has(key)) {
      unexpected.push(`Unexpected field at "${keyPath}"`);
    }
  }
  if (unexpected.length > 0) {
    throw new SchemaValidationError("Unexpected fields in payload.", unexpected);
  }
}

function utf8ByteLength(value: unknown): number {
  const serialized = JSON.stringify(value);
  if (typeof serialized !== "string") return 0;
  return new TextEncoder().encode(serialized).length;
}

function assertMaxEnvelopeSize(value: unknown, maxBytes = MAX_ENCRYPTED_ENVELOPE_BYTES): void {
  const bytes = utf8ByteLength(value);
  if (bytes > maxBytes) {
    throw new SchemaValidationError(
      `Payload exceeds maximum allowed size of ${maxBytes} bytes.`,
      [`Payload size exceeds ${maxBytes} bytes`],
      413
    );
  }
}

function parseUuid(value: unknown, path: string): string {
  if (typeof value !== "string" || !UUID_REGEX.test(value)) {
    throw new SchemaValidationError("Validation failed.", [`Expected valid UUID at "${path}"`]);
  }
  return value;
}

function parseBase64(
  value: unknown,
  path: string,
  opts: { allowEmpty?: boolean; minLength?: number; maxLength?: number } = {}
): string {
  const { allowEmpty = false, minLength = 1, maxLength = MAX_ENCRYPTED_ENVELOPE_BYTES } = opts;
  if (typeof value !== "string") {
    throw new SchemaValidationError("Validation failed.", [`Expected base64 string at "${path}"`]);
  }
  if (allowEmpty && value === "") {
    return value;
  }
  if (value.length < minLength) {
    throw new SchemaValidationError("Validation failed.", [`Value too short at "${path}"`]);
  }
  if (value.length > maxLength) {
    throw new SchemaValidationError(
      `Payload exceeds maximum allowed size.`,
      [`Value exceeds maximum length at "${path}"`],
      413
    );
  }
  if (value.length % 4 !== 0 || !BASE64_REGEX.test(value)) {
    throw new SchemaValidationError("Validation failed.", [`Expected valid base64 at "${path}"`]);
  }
  return value;
}

function parseIsoDatetime(value: unknown, path: string): string {
  if (
    typeof value !== "string" ||
    !ISO_DATETIME_REGEX.test(value) ||
    Number.isNaN(Date.parse(value))
  ) {
    throw new SchemaValidationError("Validation failed.", [
      `Expected ISO-8601 datetime at "${path}"`,
    ]);
  }
  return value;
}

function parseEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  path: string
): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new SchemaValidationError("Validation failed.", [
      `Invalid value at "${path}"`,
    ]);
  }
  return value as T;
}

function parseKeyId(value: unknown, path: string): string {
  if (typeof value !== "string" || !KEY_ID_REGEX.test(value)) {
    throw new SchemaValidationError("Validation failed.", [
      `Expected valid key identifier at "${path}"`,
    ]);
  }
  return value;
}

const ENVELOPE_KEYS = new Set([
  "conversationId",
  "clientMsgId",
  "senderDeviceId",
  "cipherVersion",
  "ciphertextB64",
  "nonceB64",
  "authTagB64",
  "keyId",
  "createdAtClient",
]);

export function parseEnvelope(input: unknown): EncryptedEnvelopeDTO {
  assertPlainObject(input, "envelope");
  assertMaxEnvelopeSize(input, MAX_ENCRYPTED_ENVELOPE_BYTES);
  rejectUnknownKeys(input, ENVELOPE_KEYS);

  return {
    conversationId: parseUuid(input.conversationId, "conversationId"),
    clientMsgId: parseUuid(input.clientMsgId, "clientMsgId"),
    senderDeviceId: parseUuid(input.senderDeviceId, "senderDeviceId"),
    cipherVersion: parseEnum(input.cipherVersion, ALLOWED_CIPHER_VERSIONS, "cipherVersion"),
    ciphertextB64: parseBase64(input.ciphertextB64, "ciphertextB64"),
    nonceB64: parseBase64(input.nonceB64, "nonceB64", { minLength: 4, maxLength: 128 }),
    authTagB64: parseBase64(input.authTagB64, "authTagB64", { minLength: 4, maxLength: 128 }),
    keyId: parseKeyId(input.keyId, "keyId"),
    createdAtClient: parseIsoDatetime(input.createdAtClient, "createdAtClient"),
  };
}

const EDIT_ENVELOPE_KEYS = new Set([
  "ciphertextB64",
  "nonceB64",
  "authTagB64",
  "keyId",
]);

export function parseEditEnvelope(
  input: unknown
): Pick<EncryptedEnvelopeDTO, "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId"> {
  assertPlainObject(input, "editEnvelope");
  assertMaxEnvelopeSize(input, MAX_ENCRYPTED_ENVELOPE_BYTES);
  rejectUnknownKeys(input, EDIT_ENVELOPE_KEYS);

  return {
    ciphertextB64: parseBase64(input.ciphertextB64, "ciphertextB64"),
    nonceB64: parseBase64(input.nonceB64, "nonceB64", { minLength: 4, maxLength: 128 }),
    authTagB64: parseBase64(input.authTagB64, "authTagB64", { minLength: 4, maxLength: 128 }),
    keyId: parseKeyId(input.keyId, "keyId"),
  };
}

export function parseTombstoneEnvelope(
  input: unknown
): Partial<Pick<EncryptedEnvelopeDTO, "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId">> | undefined {
  if (input === undefined) return undefined;
  assertPlainObject(input, "tombstoneEnvelope");
  assertMaxEnvelopeSize(input, MAX_ENCRYPTED_ENVELOPE_BYTES);
  rejectUnknownKeys(input, EDIT_ENVELOPE_KEYS);

  const out: Partial<Pick<EncryptedEnvelopeDTO, "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId">> = {};
  if (input.ciphertextB64 !== undefined) {
    out.ciphertextB64 = parseBase64(input.ciphertextB64, "ciphertextB64", { allowEmpty: true });
  }
  if (input.nonceB64 !== undefined) {
    out.nonceB64 = parseBase64(input.nonceB64, "nonceB64", {
      allowEmpty: true,
      maxLength: 128,
    });
  }
  if (input.authTagB64 !== undefined) {
    out.authTagB64 = parseBase64(input.authTagB64, "authTagB64", {
      allowEmpty: true,
      maxLength: 128,
    });
  }
  if (input.keyId !== undefined) {
    out.keyId = parseKeyId(input.keyId, "keyId");
  }
  return out;
}

const REGISTER_KEYS = new Set([
  "handle",
  "emailHash",
  "ageConfirmed18Plus",
  "platform",
  "identityKey",
  "termsVersion",
]);

export function parseRegisterDTO(input: unknown): RegisterDTO {
  assertPlainObject(input, "register");
  assertMaxEnvelopeSize(input, MAX_REQUEST_BODY_BYTES);
  rejectUnknownKeys(input, REGISTER_KEYS);

  if (input.ageConfirmed18Plus !== true) {
    throw new SchemaValidationError("AURA pilot is restricted to adults (18+).", [
      'Expected literal boolean true at "ageConfirmed18Plus"',
    ]);
  }

  if (typeof input.handle !== "string" || !HANDLE_REGEX.test(input.handle.trim())) {
    throw new SchemaValidationError("Validation failed.", ['Invalid value at "handle"']);
  }

  if (typeof input.emailHash !== "string" || !EMAIL_HASH_REGEX.test(input.emailHash.trim())) {
    throw new SchemaValidationError("Validation failed.", ['Invalid value at "emailHash"']);
  }

  const platform = parseEnum(input.platform, ALLOWED_PLATFORMS, "platform");
  const identityKey = parseBase64(input.identityKey, "identityKey", {
    minLength: 16,
    maxLength: 4096,
  });

  let termsVersion: string | undefined;
  if (input.termsVersion !== undefined) {
    if (typeof input.termsVersion !== "string" || !TERMS_VERSION_REGEX.test(input.termsVersion)) {
      throw new SchemaValidationError("Validation failed.", [
        'Invalid value at "termsVersion"',
      ]);
    }
    termsVersion = input.termsVersion;
  }

  return {
    handle: input.handle.trim().toLowerCase(),
    emailHash: input.emailHash.trim(),
    ageConfirmed18Plus: true,
    platform,
    identityKey,
    ...(termsVersion !== undefined ? { termsVersion } : {}),
  };
}

export const MAX_MOOD_EXPIRY_MS = 8 * 60 * 60 * 1000; // 8 hours
const MAX_MOOD_RECIPIENTS = 100;

const MOOD_UPDATE_KEYS = new Set([
  "visibility",
  "visibilityKeyId",
  "ciphertextB64",
  "nonceB64",
  "expiresAt",
  "allowedRecipientIds",
]);

export function parseEncryptedMoodUpdateDTO(input: unknown): EncryptedMoodUpdateDTO {
  assertPlainObject(input, "moodUpdate");
  assertMaxEnvelopeSize(input, MAX_ENCRYPTED_ENVELOPE_BYTES);
  rejectUnknownKeys(input, MOOD_UPDATE_KEYS);

  const visibility = parseEnum(input.visibility, ALLOWED_MOOD_VISIBILITIES, "visibility");
  const expiresAt = parseIsoDatetime(input.expiresAt, "expiresAt");
  const expiresMs = Date.parse(expiresAt);
  const now = Date.now();
  if (expiresMs <= now) {
    throw new SchemaValidationError("Mood expiry must be in the future.", [
      'Expected future timestamp at "expiresAt"',
    ]);
  }
  if (expiresMs > now + MAX_MOOD_EXPIRY_MS) {
    throw new SchemaValidationError("Mood expiry cannot exceed 8 hours.", [
      'Expiry exceeds maximum 8-hour window at "expiresAt"',
    ]);
  }

  let allowedRecipientIds: string[] | undefined;
  if (input.allowedRecipientIds !== undefined) {
    if (!Array.isArray(input.allowedRecipientIds)) {
      throw new SchemaValidationError("Validation failed.", [
        'Expected array of UUIDs at "allowedRecipientIds"',
      ]);
    }
    if (input.allowedRecipientIds.length > MAX_MOOD_RECIPIENTS) {
      throw new SchemaValidationError("Validation failed.", [
        `Expected at most ${MAX_MOOD_RECIPIENTS} items at "allowedRecipientIds"`,
      ]);
    }
    allowedRecipientIds = input.allowedRecipientIds.map((item, idx) =>
      parseUuid(item, `allowedRecipientIds[${idx}]`)
    );
    if (visibility === "only_me" && allowedRecipientIds.length > 0) {
      throw new SchemaValidationError(
        'allowedRecipientIds must be empty when visibility is "only_me".',
        ['Non-empty "allowedRecipientIds" is not allowed when visibility is "only_me"']
      );
    }
  }

  return {
    visibility,
    visibilityKeyId: parseKeyId(input.visibilityKeyId, "visibilityKeyId"),
    ciphertextB64: parseBase64(input.ciphertextB64, "ciphertextB64"),
    nonceB64: parseBase64(input.nonceB64, "nonceB64", { minLength: 4, maxLength: 128 }),
    expiresAt,
    ...(allowedRecipientIds !== undefined ? { allowedRecipientIds } : {}),
  };
}

const REPORT_ABUSE_KEYS = new Set([
  "reportedUserId",
  "reason",
  "messageFrankingProof",
]);

const FRANKING_PROOF_KEYS = new Set([
  "messageId",
  "senderSignatureB64",
  "userApprovedExcerpt",
  "timestamp",
]);

export function parseReportAbuseDTO(input: unknown): ReportAbuseDTO {
  assertPlainObject(input, "reportAbuse");
  assertMaxEnvelopeSize(input, MAX_REQUEST_BODY_BYTES);
  rejectUnknownKeys(input, REPORT_ABUSE_KEYS);

  const reportedUserId = parseUuid(input.reportedUserId, "reportedUserId");
  const reason = parseEnum(input.reason, ALLOWED_ABUSE_REASONS, "reason");

  let messageFrankingProof: ReportAbuseDTO["messageFrankingProof"];
  if (input.messageFrankingProof !== undefined) {
    assertPlainObject(input.messageFrankingProof, "messageFrankingProof");
    rejectUnknownKeys(
      input.messageFrankingProof,
      FRANKING_PROOF_KEYS,
      "messageFrankingProof"
    );

    const proof = input.messageFrankingProof;
    if (
      typeof proof.userApprovedExcerpt !== "string" ||
      proof.userApprovedExcerpt.length < 1 ||
      proof.userApprovedExcerpt.length > 2000
    ) {
      throw new SchemaValidationError("Validation failed.", [
        'Invalid string length at "messageFrankingProof.userApprovedExcerpt"',
      ]);
    }

    messageFrankingProof = {
      messageId: parseUuid(proof.messageId, "messageFrankingProof.messageId"),
      senderSignatureB64: parseBase64(
        proof.senderSignatureB64,
        "messageFrankingProof.senderSignatureB64",
        { minLength: 4, maxLength: 4096 }
      ),
      userApprovedExcerpt: proof.userApprovedExcerpt,
      timestamp: parseIsoDatetime(proof.timestamp, "messageFrankingProof.timestamp"),
    };
  }

  return {
    reportedUserId,
    reason,
    ...(messageFrankingProof !== undefined ? { messageFrankingProof } : {}),
  };
}

export function parseUuidParam(input: unknown, fieldName = "id"): string {
  return parseUuid(input, fieldName);
}

export function parseInviteTokenParam(input: unknown): string {
  if (typeof input !== "string" || !INVITE_TOKEN_REGEX.test(input)) {
    throw new SchemaValidationError("Validation failed.", [
      'Invalid invite token at "token"',
    ]);
  }
  return input;
}

const NON_NEGATIVE_INT_REGEX = /^\d+$/;
const SYNC_QUERY_KEYS = new Set(["conversationId", "afterSeq", "limit"]);

function parseStrictNonNegativeInt(value: unknown, path: string): number {
  let raw: number;
  if (typeof value === "string") {
    if (!NON_NEGATIVE_INT_REGEX.test(value)) {
      throw new SchemaValidationError("Validation failed.", [
        `Expected non-negative integer at "${path}"`,
      ]);
    }
    raw = Number(value);
  } else if (typeof value === "number") {
    raw = value;
  } else {
    throw new SchemaValidationError("Validation failed.", [
      `Expected non-negative integer at "${path}"`,
    ]);
  }
  if (!Number.isInteger(raw) || raw < 0 || raw > Number.MAX_SAFE_INTEGER) {
    throw new SchemaValidationError("Validation failed.", [
      `Expected non-negative integer at "${path}"`,
    ]);
  }
  return raw;
}

export function parseSyncQuery(input: unknown): {
  conversationId: string;
  afterSeq: number;
  limit: number;
} {
  assertPlainObject(input, "query");
  rejectUnknownKeys(input, SYNC_QUERY_KEYS);

  const conversationId = parseUuid(input.conversationId, "conversationId");
  const afterSeq =
    input.afterSeq !== undefined
      ? parseStrictNonNegativeInt(input.afterSeq, "afterSeq")
      : 0;

  let limit = 50;
  if (input.limit !== undefined) {
    const parsedLimit = parseStrictNonNegativeInt(input.limit, "limit");
    if (parsedLimit < 1 || parsedLimit > 100) {
      throw new SchemaValidationError("Validation failed.", [
        'Expected integer between 1 and 100 at "limit"',
      ]);
    }
    limit = parsedLimit;
  }

  return { conversationId, afterSeq, limit };
}

const CONVERSATION_LIST_QUERY_KEYS = new Set(["cursor", "limit"]);

export function parseConversationListQuery(input: unknown): {
  cursor?: string;
  limit: number;
} {
  if (input === undefined || input === null) {
    return { limit: 20 };
  }
  assertPlainObject(input, "query");
  rejectUnknownKeys(input, CONVERSATION_LIST_QUERY_KEYS);

  let cursor: string | undefined;
  if (input.cursor !== undefined && input.cursor !== "") {
    cursor = parseUuid(input.cursor, "cursor");
  }

  let limit = 20;
  if (input.limit !== undefined && input.limit !== "") {
    const raw =
      typeof input.limit === "string" ? Number(input.limit) : input.limit;
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < 1 ||
      raw > 50
    ) {
      throw new SchemaValidationError("Validation failed.", [
        'Expected integer between 1 and 50 at "limit"',
      ]);
    }
    limit = raw;
  }

  return {
    ...(cursor !== undefined ? { cursor } : {}),
    limit,
  };
}

const SOCKET_JOIN_KEYS = new Set(["conversationId"]);

export function parseSocketJoinPayload(input: unknown): { conversationId: string } {
  assertPlainObject(input, "conversation.join");
  rejectUnknownKeys(input, SOCKET_JOIN_KEYS);
  return {
    conversationId: parseUuid(input.conversationId, "conversationId"),
  };
}

const SOCKET_TYPING_KEYS = new Set(["conversationId", "userId"]);

export function parseSocketTypingPayload(input: unknown): {
  conversationId: string;
  userId: string;
} {
  assertPlainObject(input, "typing");
  rejectUnknownKeys(input, SOCKET_TYPING_KEYS);
  return {
    conversationId: parseUuid(input.conversationId, "conversationId"),
    userId: parseUuid(input.userId, "userId"),
  };
}

const OPAQUE_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,256}$/;
const NONCE_REGEX = /^[A-Za-z0-9_.:-]{8,256}$/;

const CREATE_SESSION_KEYS = new Set([
  "identityAssertion",
  "handle",
  "platform",
  "identityKey",
  "deviceId",
  "nonce",
  "ageConfirmed18Plus",
  "termsAccepted",
  "privacyAccepted",
  "termsVersion",
  "privacyVersion",
  "optionalCameraAccepted",
]);

function parseLiteralTrue(value: unknown, path: string, message: string): true {
  if (value !== true) {
    throw new SchemaValidationError(message, [`Expected literal boolean true at "${path}"`]);
  }
  return true;
}

function parseVersionString(value: unknown, path: string): string {
  if (typeof value !== "string" || !TERMS_VERSION_REGEX.test(value)) {
    throw new SchemaValidationError("Validation failed.", [`Invalid value at "${path}"`]);
  }
  return value;
}

export function parseCreateSessionDTO(input: unknown): CreateSessionDTO {
  assertPlainObject(input, "createSession");
  assertMaxEnvelopeSize(input, MAX_REQUEST_BODY_BYTES);
  rejectUnknownKeys(input, CREATE_SESSION_KEYS);

  if (
    typeof input.identityAssertion !== "string" ||
    input.identityAssertion.trim().length < 8 ||
    input.identityAssertion.length > 8192
  ) {
    throw new SchemaValidationError("Validation failed.", [
      'Expected non-empty assertion string at "identityAssertion"',
    ]);
  }

  const ageConfirmed18Plus = parseLiteralTrue(
    input.ageConfirmed18Plus,
    "ageConfirmed18Plus",
    "AURA pilot is restricted to adults (18+)."
  );
  const termsAccepted = parseLiteralTrue(
    input.termsAccepted,
    "termsAccepted",
    "Explicit acceptance of terms is required."
  );
  const privacyAccepted = parseLiteralTrue(
    input.privacyAccepted,
    "privacyAccepted",
    "Explicit acceptance of privacy policy is required."
  );

  if (typeof input.handle !== "string" || !HANDLE_REGEX.test(input.handle.trim())) {
    throw new SchemaValidationError("Validation failed.", ['Invalid value at "handle"']);
  }

  const platform = parseEnum(input.platform, ALLOWED_PLATFORMS, "platform");
  const identityKey = parseBase64(input.identityKey, "identityKey", {
    minLength: 16,
    maxLength: 4096,
  });
  const termsVersion = parseVersionString(input.termsVersion, "termsVersion");
  const privacyVersion = parseVersionString(input.privacyVersion, "privacyVersion");

  const deviceId =
    input.deviceId !== undefined ? parseUuid(input.deviceId, "deviceId") : undefined;

  let nonce: string | undefined;
  if (input.nonce !== undefined) {
    if (typeof input.nonce !== "string" || !NONCE_REGEX.test(input.nonce)) {
      throw new SchemaValidationError("Validation failed.", ['Invalid value at "nonce"']);
    }
    nonce = input.nonce;
  }

  let optionalCameraAccepted: boolean | undefined;
  if (input.optionalCameraAccepted !== undefined) {
    if (typeof input.optionalCameraAccepted !== "boolean") {
      throw new SchemaValidationError("Validation failed.", [
        'Expected boolean at "optionalCameraAccepted"',
      ]);
    }
    optionalCameraAccepted = input.optionalCameraAccepted;
  }

  return {
    identityAssertion: input.identityAssertion.trim(),
    handle: input.handle.trim().toLowerCase(),
    platform,
    identityKey,
    ageConfirmed18Plus,
    termsAccepted,
    privacyAccepted,
    termsVersion,
    privacyVersion,
    ...(deviceId !== undefined ? { deviceId } : {}),
    ...(nonce !== undefined ? { nonce } : {}),
    ...(optionalCameraAccepted !== undefined ? { optionalCameraAccepted } : {}),
  };
}

const REFRESH_SESSION_KEYS = new Set(["refreshToken"]);

export function parseRefreshSessionDTO(input: unknown): RefreshSessionDTO {
  assertPlainObject(input, "refreshSession");
  assertMaxEnvelopeSize(input, MAX_REQUEST_BODY_BYTES);
  rejectUnknownKeys(input, REFRESH_SESSION_KEYS);

  if (typeof input.refreshToken !== "string" || !OPAQUE_TOKEN_REGEX.test(input.refreshToken)) {
    throw new SchemaValidationError("Validation failed.", [
      'Invalid opaque token at "refreshToken"',
    ]);
  }

  return { refreshToken: input.refreshToken };
}

const LOGOUT_SESSION_KEYS = new Set(["refreshToken", "revokeAllDevices"]);

export function parseLogoutSessionDTO(input: unknown): LogoutSessionDTO {
  if (input === undefined || input === null) {
    return {};
  }
  assertPlainObject(input, "logoutSession");
  assertMaxEnvelopeSize(input, MAX_REQUEST_BODY_BYTES);
  rejectUnknownKeys(input, LOGOUT_SESSION_KEYS);

  const out: LogoutSessionDTO = {};
  if (input.refreshToken !== undefined) {
    if (typeof input.refreshToken !== "string" || !OPAQUE_TOKEN_REGEX.test(input.refreshToken)) {
      throw new SchemaValidationError("Validation failed.", [
        'Invalid opaque token at "refreshToken"',
      ]);
    }
    out.refreshToken = input.refreshToken;
  }
  if (input.revokeAllDevices !== undefined) {
    if (typeof input.revokeAllDevices !== "boolean") {
      throw new SchemaValidationError("Validation failed.", [
        'Expected boolean at "revokeAllDevices"',
      ]);
    }
    out.revokeAllDevices = input.revokeAllDevices;
  }
  return out;
}

export const ALLOWED_RECEIPT_STATUSES: readonly ReceiptStatus[] = [
  "delivered",
  "read",
] as const;

const RECORD_RECEIPT_KEYS = new Set(["status", "shareReadReceipts"]);

export function parseRecordReceiptDTO(input: unknown): RecordReceiptDTO {
  assertPlainObject(input, "receipt");
  assertMaxEnvelopeSize(input, MAX_REQUEST_BODY_BYTES);
  rejectUnknownKeys(input, RECORD_RECEIPT_KEYS);

  const status = parseEnum(input.status, ALLOWED_RECEIPT_STATUSES, "status");
  let shareReadReceipts: boolean | undefined;
  if (input.shareReadReceipts !== undefined) {
    if (typeof input.shareReadReceipts !== "boolean") {
      throw new SchemaValidationError("Validation failed.", [
        'Expected boolean at "shareReadReceipts"',
      ]);
    }
    shareReadReceipts = input.shareReadReceipts;
  }

  return {
    status,
    ...(shareReadReceipts !== undefined ? { shareReadReceipts } : {}),
  };
}

const CREATE_DELETION_REQUEST_KEYS = new Set(["emailHash", "handle"]);

export function parseCreateDeletionRequestDTO(input: unknown): CreateDeletionRequestDTO {
  assertPlainObject(input, "deletionRequest");
  assertMaxEnvelopeSize(input, MAX_REQUEST_BODY_BYTES);
  rejectUnknownKeys(input, CREATE_DELETION_REQUEST_KEYS);

  if (typeof input.emailHash !== "string" || !EMAIL_HASH_REGEX.test(input.emailHash.trim())) {
    throw new SchemaValidationError("Validation failed.", ['Invalid value at "emailHash"']);
  }

  let handle: string | undefined;
  if (input.handle !== undefined) {
    if (typeof input.handle !== "string") {
      throw new SchemaValidationError("Validation failed.", ['Invalid value at "handle"']);
    }
    const normalized = input.handle.trim().replace(/^@/, "");
    if (!HANDLE_REGEX.test(normalized)) {
      throw new SchemaValidationError("Validation failed.", ['Invalid value at "handle"']);
    }
    handle = normalized.toLowerCase();
  }

  return {
    emailHash: input.emailHash.trim(),
    ...(handle !== undefined ? { handle } : {}),
  };
}

export const MIN_PUSH_TOKEN_LENGTH = 16;
export const MAX_PUSH_TOKEN_LENGTH = 512;

const REGISTER_PUSH_TOKEN_KEYS = new Set(["token", "platform"]);
const PUSH_TOKEN_DISALLOWED_CHARS_REGEX = /[\s\x00-\x1f\x7f]/;

export function parseRegisterPushTokenDTO(input: unknown): RegisterPushTokenDTO {
  assertPlainObject(input, "registerPushToken");
  assertMaxEnvelopeSize(input, MAX_REQUEST_BODY_BYTES);
  rejectUnknownKeys(input, REGISTER_PUSH_TOKEN_KEYS);

  if (typeof input.token !== "string") {
    throw new SchemaValidationError("Validation failed.", ['Expected string at "token"']);
  }
  const token = input.token.trim();
  if (token.length < MIN_PUSH_TOKEN_LENGTH || token.length > MAX_PUSH_TOKEN_LENGTH) {
    throw new SchemaValidationError("Validation failed.", [
      `Expected push token length between ${MIN_PUSH_TOKEN_LENGTH} and ${MAX_PUSH_TOKEN_LENGTH} at "token"`,
    ]);
  }
  if (PUSH_TOKEN_DISALLOWED_CHARS_REGEX.test(token)) {
    throw new SchemaValidationError("Validation failed.", [
      'Push token must not contain whitespace or control characters at "token"',
    ]);
  }

  let platform: RegisterPushTokenDTO["platform"];
  if (input.platform !== undefined) {
    platform = parseEnum(input.platform, ALLOWED_PLATFORMS, "platform");
  }

  return {
    token,
    ...(platform !== undefined ? { platform } : {}),
  };
}
