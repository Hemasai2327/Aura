import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AuthController } from "./auth/auth.controller";
import { AuthGuard } from "./auth/auth.guard";
import { DeviceService } from "./auth/device.service";
import { IdentityService } from "./auth/identity.service";
import { RateLimitService } from "./auth/rate-limit.service";
import { SessionRepository } from "./auth/session.repository";
import { SessionService } from "./auth/session.service";
import { ConversationsController } from "./conversations/conversations.controller";
import { HealthController } from "./health.controller";
import { InvitesController } from "./invites/invites.controller";
import { MessagesController } from "./messages/messages.controller";
import { MessageEventsService } from "./messages/message-events.service";
import { MessagesService } from "./messages/messages.service";
import { MoodsController } from "./moods/moods.controller";
import { PrismaService } from "./prisma.service";
import { DeletionService } from "./privacy/deletion.service";
import { PrivacyController } from "./privacy/privacy.controller";
import { ReportService } from "./privacy/report.service";
import { PushController } from "./push/push.controller";
import { PushService } from "./push/push.service";
import { PushWorker } from "./push/push-worker";
import { ChatGateway } from "./realtime/chat.gateway";
import { OutboxWorker } from "./realtime/outbox-worker";

@Module({
  controllers: [
    HealthController,
    AuthController,
    ConversationsController,
    MessagesController,
    InvitesController,
    MoodsController,
    PrivacyController,
    PushController,
  ],
  providers: [
    PrismaService,
    IdentityService,
    SessionRepository,
    SessionService,
    DeviceService,
    RateLimitService,
    ReportService,
    DeletionService,
    MessageEventsService,
    MessagesService,
    PushService,
    PushWorker,
    OutboxWorker,
    ChatGateway,
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
  ],
})
export class AppModule {}
