import { Body, Controller, Delete, Get, Headers, Param, Patch, Post, Query } from "@nestjs/common";
import { MessagesService } from "./messages.service";
import {
  parseEditEnvelope,
  parseEnvelope,
  parseSyncQuery,
  parseTombstoneEnvelope,
  parseUuidParam,
  type EncryptedEnvelopeDTO,
} from "@aura/contracts";
import { SchemaValidationPipe } from "../common/schema-validation.pipe";

@Controller("messages")
export class MessagesController {
  constructor(private readonly messages: MessagesService) {}

  @Post()
  async send(
    @Headers("x-aura-user-id") userId: string,
    @Body(new SchemaValidationPipe(parseEnvelope)) body: EncryptedEnvelopeDTO
  ) {
    return this.messages.storeEncryptedEnvelope(userId, body);
  }

  @Get("sync")
  async sync(
    @Headers("x-aura-user-id") userId: string,
    @Query(new SchemaValidationPipe(parseSyncQuery))
    query: { conversationId: string; afterSeq: number }
  ) {
    return this.messages.syncSince(userId, query.conversationId, query.afterSeq);
  }

  @Patch(":id")
  async edit(
    @Headers("x-aura-user-id") userId: string,
    @Param("id", new SchemaValidationPipe((v) => parseUuidParam(v, "id"))) messageId: string,
    @Body(new SchemaValidationPipe(parseEditEnvelope))
    body: Pick<EncryptedEnvelopeDTO, "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId">
  ) {
    return this.messages.editEncryptedEnvelope(userId, messageId, body);
  }

  @Delete(":id")
  async remove(
    @Headers("x-aura-user-id") userId: string,
    @Param("id", new SchemaValidationPipe((v) => parseUuidParam(v, "id"))) messageId: string,
    @Body(new SchemaValidationPipe(parseTombstoneEnvelope))
    body?: Partial<Pick<EncryptedEnvelopeDTO, "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId">>
  ) {
    return this.messages.tombstoneEncryptedEnvelope(userId, messageId, body);
  }
}
