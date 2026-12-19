import { Module } from "@nestjs/common";
import { PrismaService } from "./prisma.service";
import { HealthController } from "./health.controller";
import { AuthController } from "./auth/auth.controller";
import { MessagesController } from "./messages/messages.controller";
import { MessagesService } from "./messages/messages.service";
import { ChatGateway } from "./realtime/chat.gateway";
import { InvitesController } from "./invites/invites.controller";
import { MoodsController } from "./moods/moods.controller";
import { PrivacyController } from "./privacy/privacy.controller";

@Module({
  controllers: [
    HealthController,
    AuthController,
    MessagesController,
    InvitesController,
    MoodsController,
    PrivacyController,
  ],
  providers: [PrismaService, MessagesService, ChatGateway],
})
export class AppModule {}
