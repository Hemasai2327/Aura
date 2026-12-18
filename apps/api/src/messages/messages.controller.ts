import { Body, Controller, Get, Headers, Post, Query } from "@nestjs/common";
import { MessagesService } from "./messages.service";
import type { EncryptedEnvelopeDTO } from "@aura/contracts";

@Controller("messages")
export class MessagesController {
  constructor(private readonly messages: MessagesService) {}

  @Post()
  async send(
    @Headers("x-aura-user-id") userId: string,
    @Body() body: EncryptedEnvelopeDTO
  ) {
    return this.messages.storeEncryptedEnvelope(userId, body);
  }

  @Get("sync")
  async sync(
    @Query("conversationId") conversationId: string,
    @Query("afterSeq") afterSeq = "0"
  ) {
    return this.messages.syncSince(conversationId, Number(afterSeq) || 0);
  }
}
