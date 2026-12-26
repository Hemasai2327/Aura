import {
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Query,
} from "@nestjs/common";
import {
  parseConversationListQuery,
  parseUuidParam,
  type ConversationListResponse,
  type ConversationPeerKeysResponse,
  type ConversationSummary,
  type PeerPublicDeviceKey,
} from "@aura/contracts";
import { DeviceService } from "../auth/device.service";
import { CurrentPrincipal, type Principal } from "../auth/principal";
import { RateLimitService } from "../auth/rate-limit.service";
import { SchemaValidationPipe } from "../common/schema-validation.pipe";
import { PrismaService } from "../prisma.service";

interface ConversationWithMembers {
  id: string;
  nextSeq: number;
  createdAt: Date;
  members: Array<{
    userId: string;
    joinedAt: Date;
    user: {
      id: string;
      handle: string;
      deletedAt: Date | null;
    };
  }>;
}

function toConversationSummary(conv: ConversationWithMembers): ConversationSummary {
  return {
    id: conv.id,
    nextSeq: conv.nextSeq,
    createdAt: conv.createdAt.toISOString(),
    participants: conv.members.map((m) => ({
      userId: m.userId,
      handle: m.user.deletedAt ? "deleted_user" : m.user.handle,
      joinedAt: m.joinedAt.toISOString(),
    })),
  };
}

@Controller("conversations")
export class ConversationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly devices: DeviceService,
    private readonly rateLimit: RateLimitService
  ) {}

  @Get()
  async listConversations(
    @CurrentPrincipal() principal: Principal,
    @Query(new SchemaValidationPipe(parseConversationListQuery))
    query: { cursor?: string; limit: number }
  ): Promise<ConversationListResponse> {
    await this.devices.assertActiveDevice(principal);
    await this.rateLimit.consume("conversations.list", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });

    const limit = query.limit;
    const rows = await this.prisma.conversation.findMany({
      where: {
        members: {
          some: { userId: principal.userId },
        },
      },
      include: {
        members: {
          include: {
            user: {
              select: {
                id: true,
                handle: true,
                deletedAt: true,
              },
            },
          },
        },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? (pageRows[pageRows.length - 1]?.id ?? null) : null;

    return {
      conversations: pageRows.map(toConversationSummary),
      nextCursor,
    };
  }

  @Get(":id")
  async getConversation(
    @CurrentPrincipal() principal: Principal,
    @Param("id", new SchemaValidationPipe((v) => parseUuidParam(v, "id"))) conversationId: string
  ): Promise<ConversationSummary> {
    await this.devices.assertActiveDevice(principal);
    await this.rateLimit.consume("conversations.get", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });

    const conv = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        members: {
          include: {
            user: {
              select: {
                id: true,
                handle: true,
                deletedAt: true,
              },
            },
          },
        },
      },
    });

    if (!conv) {
      throw new NotFoundException("Conversation not found.");
    }

    const isMember = conv.members.some((m) => m.userId === principal.userId);
    if (!isMember) {
      throw new ForbiddenException("Not a member of this conversation.");
    }

    return toConversationSummary(conv);
  }

  @Get(":id/peer-keys")
  async getPeerKeys(
    @CurrentPrincipal() principal: Principal,
    @Param("id", new SchemaValidationPipe((v) => parseUuidParam(v, "id"))) conversationId: string
  ): Promise<ConversationPeerKeysResponse> {
    await this.devices.assertActiveDevice(principal);
    await this.rateLimit.consume("conversations.peer_keys", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });

    const conv = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        members: {
          select: { userId: true },
        },
      },
    });

    if (!conv) {
      throw new NotFoundException("Conversation not found.");
    }

    const isMember = conv.members.some((m) => m.userId === principal.userId);
    if (!isMember) {
      throw new ForbiddenException("Not a member of this conversation.");
    }

    const peerIds = conv.members
      .filter((m) => m.userId !== principal.userId)
      .map((m) => m.userId);

    if (peerIds.length === 0) {
      return { conversationId: conv.id, devices: [] };
    }

    const activeBlock = await this.prisma.blockedUser.findFirst({
      where: {
        OR: [
          { blockerId: principal.userId, blockedId: { in: peerIds } },
          { blockerId: { in: peerIds }, blockedId: principal.userId },
        ],
      },
      select: { id: true },
    });
    if (activeBlock) {
      throw new ForbiddenException("Conversation access blocked.");
    }

    const activeDevices = await this.prisma.device.findMany({
      where: {
        userId: { in: peerIds },
        revokedAt: null,
        user: { deletedAt: null },
      },
      select: {
        id: true,
        userId: true,
        platform: true,
        identityKey: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
    });

    return {
      conversationId: conv.id,
      devices: activeDevices.map((d) => ({
        deviceId: d.id,
        userId: d.userId,
        platform: d.platform as PeerPublicDeviceKey["platform"],
        identityKey: d.identityKey,
        createdAt: d.createdAt.toISOString(),
      })),
    };
  }
}
