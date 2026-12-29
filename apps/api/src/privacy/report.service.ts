import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { ReportAbuseDTO } from "@aura/contracts";
import type { Principal } from "../auth/principal";
import { PrismaService } from "../prisma.service";

export const UNVERIFIED_USER_REPORT = "unverified_user_report";

@Injectable()
export class ReportService {
  constructor(private readonly prisma: PrismaService) {}

  async createReport(principal: Principal, dto: ReportAbuseDTO) {
    if (dto.reportedUserId === principal.userId) {
      throw new BadRequestException("Cannot report yourself.");
    }

    const reportedUser = await this.prisma.user.findUnique({
      where: { id: dto.reportedUserId },
      select: { id: true, deletedAt: true },
    });
    if (!reportedUser || reportedUser.deletedAt !== null) {
      throw new NotFoundException("Reported user not found.");
    }

    let conversationId: string | undefined;
    if (dto.messageFrankingProof) {
      const proof = dto.messageFrankingProof;
      const message = await this.prisma.messageEnvelope.findUnique({
        where: { id: proof.messageId },
        select: { id: true, conversationId: true, senderUserId: true },
      });
      if (!message) {
        throw new BadRequestException("Referenced message does not exist.");
      }
      if (message.senderUserId !== dto.reportedUserId) {
        throw new ForbiddenException(
          "Reported user is not the sender of the referenced message."
        );
      }

      const [reporterMember, reportedMember] = await Promise.all([
        this.prisma.conversationMember.findUnique({
          where: {
            conversationId_userId: {
              conversationId: message.conversationId,
              userId: principal.userId,
            },
          },
          select: { userId: true },
        }),
        this.prisma.conversationMember.findUnique({
          where: {
            conversationId_userId: {
              conversationId: message.conversationId,
              userId: dto.reportedUserId,
            },
          },
          select: { userId: true },
        }),
      ]);

      if (!reporterMember || !reportedMember) {
        throw new ForbiddenException(
          "Report participants do not belong to the referenced conversation."
        );
      }

      conversationId = message.conversationId;
    }

    // Store submitted excerpt explicitly labeled as unverified until cryptographic
    // franking verification is implemented. Never log excerpts or signatures.
    const report = await this.prisma.abuseReport.create({
      data: {
        reporterUserId: principal.userId,
        reportedUserId: dto.reportedUserId,
        reason: dto.reason,
        messageId: dto.messageFrankingProof?.messageId,
        conversationId,
        senderSignatureB64: dto.messageFrankingProof?.senderSignatureB64,
        userApprovedExcerpt: dto.messageFrankingProof?.userApprovedExcerpt,
        verificationStatus: UNVERIFIED_USER_REPORT,
      },
    });

    return {
      reportId: report.id,
      status: "received",
      verificationStatus: UNVERIFIED_USER_REPORT,
    };
  }
}
