import type { IntentLabel } from "@aura/contracts";

export type LocalMessageStatus =
  | "pending"
  | "encrypting"
  | "sending"
  | "sent"
  | "delivered"
  | "read"
  | "failed";

export interface DraftInput {
  text: string;
  intent?: IntentLabel;
  clientMsgId?: string;
  replyToMessageId?: string;
}

export interface LocalMessage {
  clientMsgId: string;
  serverId?: string;
  conversationId: string;
  sender: "me" | "peer";
  senderUserId?: string;
  senderDeviceId?: string;
  text: string;
  intent?: IntentLabel;
  replyToMessageId?: string;
  status: LocalMessageStatus;
  eventSeq?: number;
  version: number;
  tombstoned: boolean;
  deletedAt?: string | null;
  errorCode?: number;
  errorMessage?: string;
  retryCount: number;
  nextRetryAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface OutboxEntry {
  clientMsgId: string;
  conversationId: string;
  draft: DraftInput;
  envelopeJson?: string;
  status: LocalMessageStatus;
  retryCount: number;
  nextRetryAt?: number;
  lastError?: string;
  lastErrorStatus?: number;
  nonRetryable?: boolean;
  createdAt: number;
  updatedAt: number;
}

const FORWARD_STATUS_RANK: Record<Exclude<LocalMessageStatus, "failed">, number> = {
  pending: 0,
  encrypting: 1,
  sending: 2,
  sent: 3,
  delivered: 4,
  read: 5,
};

const NON_RETRYABLE_HTTP_STATUSES = new Set([400, 401, 403, 404, 409, 422]);

export function extractHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") {
    return undefined;
  }

  const record = error as { status?: unknown; statusCode?: unknown; message?: unknown };
  if (typeof record.status === "number" && Number.isFinite(record.status)) {
    return record.status;
  }
  if (typeof record.statusCode === "number" && Number.isFinite(record.statusCode)) {
    return record.statusCode;
  }
  if (typeof record.message === "string") {
    const match = record.message.match(
      /(?:AURA\s+(?:API|Auth|Refresh)|HTTP|status(?:\s+code)?)\s*[:=]?\s*([45]\d{2})\b/i
    );
    if (match) {
      return Number(match[1]);
    }
  }
  return undefined;
}

export function isRetryableSendError(error: unknown): boolean {
  const status = extractHttpStatus(error);
  if (status !== undefined) {
    if (NON_RETRYABLE_HTTP_STATUSES.has(status)) {
      return false;
    }
    if (status === 408 || status === 429 || status >= 500) {
      return true;
    }
    if (status >= 400 && status < 500) {
      return false;
    }
  }

  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    if (
      error.name === "TypeError" ||
      error.name === "AbortError" ||
      msg.includes("network") ||
      msg.includes("fetch failed") ||
      msg.includes("timeout") ||
      msg.includes("timed out") ||
      msg.includes("econnreset") ||
      msg.includes("econnrefused") ||
      msg.includes("etimedout") ||
      msg.includes("offline")
    ) {
      return true;
    }
  }

  return true;
}

export function advanceMessageStatus(
  current: LocalMessageStatus,
  next: LocalMessageStatus,
  options?: { tombstoned?: boolean }
): LocalMessageStatus {
  if (current === next) {
    return current;
  }

  if (options?.tombstoned) {
    return current;
  }

  if (current === "failed") {
    return next;
  }

  const currentRank = FORWARD_STATUS_RANK[current];
  if (next === "failed") {
    return currentRank < FORWARD_STATUS_RANK.sent ? "failed" : current;
  }

  const nextRank = FORWARD_STATUS_RANK[next];
  return nextRank > currentRank ? next : current;
}

export function computeBackoffMs(
  retryCount: number,
  options?: { baseMs?: number; maxMs?: number }
): number {
  const baseMs = options?.baseMs ?? 1_000;
  const maxMs = options?.maxMs ?? 30_000;
  const exponent = Math.max(0, Math.floor(retryCount) - 1);
  return Math.min(maxMs, baseMs * 2 ** exponent);
}
