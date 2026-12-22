import { Controller, Headers, Param, Post, NotFoundException, BadRequestException } from "@nestjs/common";
import { createHash, randomBytes } from "crypto";
import { parseInviteTokenParam } from "@aura/contracts";
import { SchemaValidationPipe } from "../common/schema-validation.pipe";
import { PrismaService } from "../prisma.service";

@Controller("invites")
export class InvitesController {
  constructor(private readonly prisma: PrismaService) {}

  @Post()
  async createInvite(@Headers("x-aura-user-id") inviterId: string) {
    const rawToken = randomBytes(18).toString("base64url");
    const tokenHash = createHash("sha256").update(rawToken).digest("hex");
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await this.prisma.inviteToken.create({
      data: { tokenHash, inviterId, expiresAt },
    });

    return {
      inviteUrl: `https://aura.app/i/${rawToken}`,
      expiresAt: expiresAt.toISOString(),
    };
  }

  @Post(":token/redeem")
  async redeemInvite(
    @Headers("x-aura-user-id") redeemerId: string,
    @Param("token", new SchemaValidationPipe(parseInviteTokenParam)) rawToken: string
  ) {
    const tokenHash = createHash("sha256").update(rawToken).digest("hex");
    const invite = await this.prisma.inviteToken.findUnique({ where: { tokenHash } });
    if (!invite) throw new NotFoundException("Invite link not found.");
    if (invite.redeemedAt) throw new BadRequestException("Invite link already used.");
    if (invite.expiresAt < new Date()) throw new BadRequestException("Invite link expired.");
    if (invite.inviterId === redeemerId) throw new BadRequestException("Cannot redeem your own invite.");

    const conversation = await this.prisma.$transaction(async (tx) => {
      await tx.inviteToken.update({
        where: { id: invite.id },
        data: { redeemedById: redeemerId, redeemedAt: new Date() },
      });

      return tx.conversation.create({
        data: {
          members: {
            create: [{ userId: invite.inviterId }, { userId: redeemerId }],
          },
        },
      });
    });

    return { conversationId: conversation.id, peerUserId: invite.inviterId };
  }
}
