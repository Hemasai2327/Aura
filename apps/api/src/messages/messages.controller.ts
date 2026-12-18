import { Body, Controller, Delete, Get, Headers, Param, Patch, Post, Query } from "@nestjs/common";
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
    @Headers("x-aura-user-id") userId: string,
    @Query("conversationId") conversationId: string,
    @Query("afterSeq") afterSeq = "0"
  ) {
    return this.messages.syncSince(userId, conversationId, Number(afterSeq) || 0);
  }

  @Patch(":id")
  async edit(
    @Headers("x-aura-user-id") userId: string,
    @Param("id") messageId: string,
    @Body() body: Pick<EncryptedEnvelopeDTO, "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId">
  ) {
    return this.messages.editEncryptedEnvelope(userId, messageId, body);
  }

  @Delete(":id")
  async remove(
    @Headers("x-aura-user-id") userId: string,
    @Param("id") messageId: string,
    @Body() body?: Partial<Pick<EncryptedEnvelopeDTO, "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId">>
  ) {
    return this.messages.tombstoneEncryptedEnvelope(userId, messageId, body);
  }
}
