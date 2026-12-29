import { ForbiddenException, Injectable, UnauthorizedException } from "@nestjs/common";
import { PrismaService } from "../prisma.service";
import type { Principal } from "./principal";

export type ConversationAction = "join" | "send" | "sync" | "typing" | "edit" | "delete" | "receipt";

@Injectable()
export class DeviceService {
  constructor(private readonly prisma: PrismaService) {}

  async assertActiveDevice(principal: Principal): Promise<void> {
    if (!principal?.userId || !principal?.deviceId) {
      throw new UnauthorizedException("Authentication required.");
    }

    const device = await this.prisma.device.findUnique({
      where: { id: principal.deviceId },
      select: { id: true, userId: true, revokedAt: true },
    });

    if (!device || device.userId !== principal.userId || device.revokedAt !== null) {
      throw new ForbiddenException("Device is revoked or does not belong to this account.");
    }
  }

  async authorizeConversation(
    principal: Principal,
    conversationId: string,
    _action: ConversationAction
  ): Promise<void> {
    await this.assertActiveDevice(principal);

    const members = await this.prisma.conversationMember.findMany({
      where: { conversationId },
      select: { userId: true },
    });

    const isMember = members.some((m) => m.userId === principal.userId);
    if (!isMember) {
      throw new ForbiddenException("Not a member of this conversation.");
    }

    const peerIds = members
      .filter((m) => m.userId !== principal.userId)
      .map((m) => m.userId);

    if (peerIds.length > 0) {
      const activeBlock = await this.prisma.blockedUser.findFirst({
        where: {
          OR: [
            { blockerId: principal.userId, blockedId: { in: peerIds } },
            { blockerId: { in: peerIds }, blockedId: principal.userId },
          ],
        },
      });
      if (activeBlock) {
        throw new ForbiddenException("Conversation access blocked.");
      }
    }
  }

  assertSenderDeviceMatches(principal: Principal, senderDeviceId: string): void {
    if (senderDeviceId !== principal.deviceId) {
      throw new ForbiddenException("senderDeviceId does not match authenticated device.");
    }
  }
}
