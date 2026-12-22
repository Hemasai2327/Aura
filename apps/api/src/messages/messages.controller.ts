import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from "@nestjs/common";
import { MessagesService } from "./messages.service";
import {
  parseEditEnvelope,
  parseEnvelope,
  parseSyncQuery,
  parseTombstoneEnvelope,
  parseUuidParam,
  type EncryptedEnvelopeDTO,
} from "@aura/contracts";
import { CurrentPrincipal, type Principal } from "../auth/principal";
import { SchemaValidationPipe } from "../common/schema-validation.pipe";

@Controller("messages")
export class MessagesController {
  constructor(private readonly messages: MessagesService) {}

  @Post()
  async send(
    @CurrentPrincipal() principal: Principal,
    @Body(new SchemaValidationPipe(parseEnvelope)) body: EncryptedEnvelopeDTO
  ) {
    return this.messages.storeEncryptedEnvelope(principal.userId, body);
  }

  @Get("sync")
  async sync(
    @CurrentPrincipal() principal: Principal,
    @Query(new SchemaValidationPipe(parseSyncQuery))
    query: { conversationId: string; afterSeq: number }
  ) {
    return this.messages.syncSince(principal.userId, query.conversationId, query.afterSeq);
  }

  @Patch(":id")
  async edit(
    @CurrentPrincipal() principal: Principal,
    @Param("id", new SchemaValidationPipe((v) => parseUuidParam(v, "id"))) messageId: string,
    @Body(new SchemaValidationPipe(parseEditEnvelope))
    body: Pick<EncryptedEnvelopeDTO, "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId">
  ) {
    return this.messages.editEncryptedEnvelope(principal.userId, messageId, body);
  }

  @Delete(":id")
  async remove(
    @CurrentPrincipal() principal: Principal,
    @Param("id", new SchemaValidationPipe((v) => parseUuidParam(v, "id"))) messageId: string,
    @Body(new SchemaValidationPipe(parseTombstoneEnvelope))
    body?: Partial<Pick<EncryptedEnvelopeDTO, "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId">>
  ) {
    return this.messages.tombstoneEncryptedEnvelope(principal.userId, messageId, body);
  }
}
