import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { PrismaService } from "./prisma.service";
import { HealthController } from "./health.controller";
import { AuthController } from "./auth/auth.controller";
import { AuthGuard } from "./auth/auth.guard";
import { IdentityService } from "./auth/identity.service";
import { SessionRepository } from "./auth/session.repository";
import { SessionService } from "./auth/session.service";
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
  providers: [
    PrismaService,
    IdentityService,
    SessionRepository,
    SessionService,
    MessagesService,
    ChatGateway,
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
  ],
})
export class AppModule {}
