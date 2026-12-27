import { Inject, Injectable, Optional } from "@nestjs/common";
import type { MessageEventDTO } from "@aura/contracts";
import { PrismaService } from "../prisma.service";

export const EVENT_PUBLISHER = Symbol("EVENT_PUBLISHER");
export const OUTBOX_WORKER_OPTIONS = Symbol("OUTBOX_WORKER_OPTIONS");

export interface EventPublisher {
  publish(conversationId: string, event: MessageEventDTO): Promise<void>;
}

export interface OutboxWorkerOptions {
  maxAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  now?: () => Date;
}

const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_BASE_BACKOFF_MS = 1000;
const DEFAULT_MAX_BACKOFF_MS = 60_000;

@Injectable()
export class OutboxWorker {
  private publisher?: EventPublisher;
  private readonly maxAttempts: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly now: () => Date;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(EVENT_PUBLISHER) publisher?: EventPublisher,
    @Optional() @Inject(OUTBOX_WORKER_OPTIONS) options?: OutboxWorkerOptions
  ) {
    this.publisher = publisher;
    this.maxAttempts = options?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.baseBackoffMs = options?.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
    this.maxBackoffMs = options?.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.now = options?.now ?? (() => new Date());
  }

  setPublisher(publisher: EventPublisher): void {
    this.publisher = publisher;
  }

  setPublisherIfUnset(publisher: EventPublisher): void {
    if (!this.publisher) {
      this.publisher = publisher;
    }
  }

  async publishPendingEvents(batchSize = 50): Promise<number> {
    if (!this.publisher) {
      return 0;
    }

    const now = this.now();
    const safeBatchSize = Math.min(Math.max(batchSize, 1), 100);
    const dueRows = await this.prisma.outboxEvent.findMany({
      where: {
        status: "pending",
        nextAttemptAt: { lte: now },
      },
      orderBy: { eventSeq: "asc" },
      take: safeBatchSize,
    });

    let publishedCount = 0;

    for (const row of dueRows) {
      let event: MessageEventDTO;
      try {
        const parsed = JSON.parse(row.payloadJson) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("payload_not_object");
        }
        event = parsed as MessageEventDTO;
      } catch {
        await this.prisma.outboxEvent.update({
          where: { id: row.id },
          data: {
            status: "failed",
            lastError: "malformed_payload",
          },
        });
        continue;
      }

      const suppressionReason = await this.checkFanOutPolicy(
        row.conversationId,
        event.senderUserId
      );
      if (suppressionReason) {
        await this.prisma.outboxEvent.update({
          where: { id: row.id },
          data: {
            status: "published",
            publishedAt: now,
            lastError: suppressionReason,
          },
        });
        continue;
      }

      try {
        await this.publisher.publish(row.conversationId, event);
      } catch (err) {
        const nextAttempts = row.attempts + 1;
        const isTerminal = nextAttempts >= this.maxAttempts;
        const backoffMs = Math.min(
          this.baseBackoffMs * 2 ** (nextAttempts - 1),
          this.maxBackoffMs
        );
        await this.prisma.outboxEvent.update({
          where: { id: row.id },
          data: {
            attempts: nextAttempts,
            status: isTerminal ? "failed" : "pending",
            nextAttemptAt: new Date(now.getTime() + backoffMs),
            lastError: err instanceof Error ? err.message : String(err),
          },
        });
        continue;
      }

      // Note: if the process crashes after publish() succeeds and before this
      // update commits, the next poll re-publishes the same eventId/eventSeq
      // and consumers deduplicate idempotently.
      await this.prisma.outboxEvent.update({
        where: { id: row.id },
        data: {
          status: "published",
          publishedAt: now,
          lastError: null,
        },
      });
      publishedCount += 1;
    }

    return publishedCount;
  }

  private async checkFanOutPolicy(
    conversationId: string,
    senderUserId: string
  ): Promise<string | null> {
    const members = await this.prisma.conversationMember.findMany({
      where: { conversationId },
    });
    const senderIsMember = members.some((m) => m.userId === senderUserId);
    if (!senderIsMember || members.length < 2) {
      return "suppressed:inactive_membership";
    }

    const peerIds = members
      .filter((m) => m.userId !== senderUserId)
      .map((m) => m.userId);
    const activeBlock = await this.prisma.blockedUser.findFirst({
      where: {
        OR: [
          { blockerId: senderUserId, blockedId: { in: peerIds } },
          { blockerId: { in: peerIds }, blockedId: senderUserId },
        ],
      },
    });
    if (activeBlock) {
      return "suppressed:blocked";
    }

    return null;
  }
}
