import { Inject, Injectable, Optional } from "@nestjs/common";
import { type PushDispatchResult, PushService } from "./push.service";

export const PUSH_WORKER_OPTIONS = Symbol("AURA_PUSH_WORKER_OPTIONS");

export interface PushWorkerOptions {
  maxAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_BACKOFF_MS = 500;
const DEFAULT_MAX_BACKOFF_MS = 30_000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

@Injectable()
export class PushWorker {
  private readonly maxAttempts: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly pushService: PushService,
    @Optional() @Inject(PUSH_WORKER_OPTIONS) options?: PushWorkerOptions
  ) {
    this.maxAttempts = Math.max(1, options?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
    this.baseBackoffMs = Math.max(0, options?.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, options?.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS);
    this.sleep = options?.sleep ?? defaultSleep;
  }

  computeBackoffMs(attempt: number): number {
    const safeAttempt = Math.max(1, attempt);
    return Math.min(this.baseBackoffMs * 2 ** (safeAttempt - 1), this.maxBackoffMs);
  }

  async dispatchWithRetry(
    deviceId: string,
    eventId: string
  ): Promise<PushDispatchResult> {
    let lastResult: PushDispatchResult = {
      deviceId,
      eventId,
      status: "failed",
      attempts: 0,
      tokenCleared: false,
    };

    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      const result = await this.pushService.dispatchOpaqueWake(deviceId, eventId);
      lastResult = { ...result, attempts: attempt };

      if (result.status !== "failed") {
        return lastResult;
      }

      if (attempt < this.maxAttempts) {
        const delayMs = this.computeBackoffMs(attempt);
        if (delayMs > 0) {
          await this.sleep(delayMs);
        }
      }
    }

    return lastResult;
  }
}
