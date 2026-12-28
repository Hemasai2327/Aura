import {
  BadRequestException,
  Controller,
  ForbiddenException,
  NotFoundException,
  Optional,
  Param,
  Post,
} from "@nestjs/common";
import { createHash, randomBytes } from "crypto";
import { parseInviteTokenParam } from "@aura/contracts";
import { DeviceService } from "../auth/device.service";
import { CurrentPrincipal, type Principal } from "../auth/principal";
import { RateLimitService } from "../auth/rate-limit.service";
import { SchemaValidationPipe } from "../common/schema-validation.pipe";
import { PrismaService } from "../prisma.service";
import { ChatGateway } from "../realtime/chat.gateway";

const DEFAULT_INVITE_BASE_URL = "https://aura.app/i";
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function resolveInviteBaseUrl(): string {
  const configured = process.env.INVITE_BASE_URL?.trim();
  const base = configured && configured.length > 0 ? configured : DEFAULT_INVITE_BASE_URL;
  return base.replace(/\/+$/, "");
}

@Controller("invites")
export class InvitesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly devices: DeviceService,
    private readonly rateLimit: RateLimitService,
    @Optional() private readonly gateway?: ChatGateway
  ) {}

  @Post()
  async createInvite(@CurrentPrincipal() principal: Principal) {
    await this.devices.assertActiveDevice(principal);
    await this.rateLimit.consume("invites.create", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });
    const inviterId = principal.userId;
    const rawToken = randomBytes(18).toString("base64url");
    const tokenHash = createHash("sha256").update(rawToken).digest("hex");
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

    await this.prisma.inviteToken.create({
      data: { tokenHash, inviterId, expiresAt },
    });

    return {
      inviteUrl: `${resolveInviteBaseUrl()}/${rawToken}`,
      expiresAt: expiresAt.toISOString(),
    };
  }

  @Post(":token/redeem")
  async redeemInvite(
    @CurrentPrincipal() principal: Principal,
    @Param("token", new SchemaValidationPipe(parseInviteTokenParam)) rawToken: string
  ) {
    await this.devices.assertActiveDevice(principal);
    await this.rateLimit.consume("invites.redeem", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });

    const redeemerId = principal.userId;
    const tokenHash = createHash("sha256").update(rawToken).digest("hex");
    const now = new Date();

    const result = await this.prisma.$transaction(async (tx) => {
      const invite = await tx.inviteToken.findUnique({ where: { tokenHash } });
      if (!invite) {
        throw new NotFoundException("Invite link not found.");
      }
      if (invite.inviterId === redeemerId) {
        throw new BadRequestException("Cannot redeem your own invite.");
      }
      if (invite.redeemedAt || invite.expiresAt <= now) {
        throw new BadRequestException("Invite link already used or expired.");
      }

      const activeUsers = await tx.user.findMany({
        where: {
          id: { in: [invite.inviterId, redeemerId] },
          deletedAt: null,
        },
        select: { id: true },
      });
      if (activeUsers.length !== 2) {
        throw new ForbiddenException("Invite cannot be redeemed for an inactive account.");
      }

      const activeBlock = await tx.blockedUser.findFirst({
        where: {
          OR: [
            { blockerId: invite.inviterId, blockedId: redeemerId },
            { blockerId: redeemerId, blockedId: invite.inviterId },
          ],
        },
        select: { id: true },
      });
      if (activeBlock) {
        throw new ForbiddenException("Invite cannot be redeemed because a block is active.");
      }

      const claim = await tx.inviteToken.updateMany({
        where: {
          id: invite.id,
          redeemedAt: null,
          expiresAt: { gt: now },
        },
        data: {
          redeemedById: redeemerId,
          redeemedAt: now,
        },
      });
      if (claim.count !== 1) {
        throw new BadRequestException("Invite link already used or expired.");
      }

      // Serialize 1:1 pair lookup/creation per sorted user-ID pair so concurrent
      // redemptions of different invites between the same two users cannot create duplicates.
      if (typeof tx.$executeRaw === "function") {
        const [pairA, pairB] = [invite.inviterId, redeemerId].sort();
        const digest = createHash("sha256").update(`${pairA}:${pairB}`).digest();
        const lockKey1 = digest.readInt32BE(0);
        const lockKey2 = digest.readInt32BE(4);
        // Wrap pg_advisory_xact_lock in a subquery returning int so Prisma never tries to deserialize Postgres void.
        await tx.$executeRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(${lockKey1}::int, ${lockKey2}::int)) AS _lock`;
      }

      // One-active-pair normalization: reuse an existing 1:1 conversation if one exists.
      const candidateConversations = await tx.conversation.findMany({
        where: {
          AND: [
            { members: { some: { userId: invite.inviterId } } },
            { members: { some: { userId: redeemerId } } },
          ],
        },
        include: {
          members: { select: { userId: true } },
        },
        orderBy: { createdAt: "asc" },
      });

      const existingPair = candidateConversations.find(
        (conv) =>
          conv.members.length === 2 &&
          conv.members.some((m) => m.userId === invite.inviterId) &&
          conv.members.some((m) => m.userId === redeemerId)
      );

      if (existingPair) {
        return { conversationId: existingPair.id, peerUserId: invite.inviterId };
      }

      const conversation = await tx.conversation.create({
        data: {
          members: {
            create: [{ userId: invite.inviterId }, { userId: redeemerId }],
          },
        },
      });

      return { conversationId: conversation.id, peerUserId: invite.inviterId };
    });

    this.gateway?.broadcastConversationPaired(
      result.conversationId,
      result.peerUserId,
      redeemerId
    );

    return result;
  }
}
