import {
  Body,
  Controller,
  Delete,
  Get,
  Optional,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import {
  parseEditEnvelope,
  parseEnvelope,
  parseSyncQuery,
  parseTombstoneEnvelope,
  parseUuidParam,
  type EncryptedEnvelopeDTO,
} from "@aura/contracts";
import { CurrentPrincipal, type Principal } from "../auth/principal";
import { RateLimitService } from "../auth/rate-limit.service";
import { SchemaValidationPipe } from "../common/schema-validation.pipe";
import { MessagesService } from "./messages.service";

@Controller("messages")
export class MessagesController {
  constructor(
    private readonly messages: MessagesService,
    @Optional() private readonly rateLimit?: RateLimitService
  ) {}

  @Post()
  async send(
    @CurrentPrincipal() principal: Principal,
    @Body(new SchemaValidationPipe(parseEnvelope)) body: EncryptedEnvelopeDTO
  ) {
    if (this.rateLimit) {
      await this.rateLimit.consume("messages.send", {
        userId: principal.userId,
        deviceId: principal.deviceId,
      });
    }
    return this.messages.storeEncryptedEnvelope(principal.userId, body, principal);
  }

  @Get("sync")
  async sync(
    @CurrentPrincipal() principal: Principal,
    @Query(new SchemaValidationPipe(parseSyncQuery))
    query: { conversationId: string; afterSeq: number }
  ) {
    if (this.rateLimit) {
      await this.rateLimit.consume("messages.sync", {
        userId: principal.userId,
        deviceId: principal.deviceId,
      });
    }
    return this.messages.syncSince(
      principal.userId,
      query.conversationId,
      query.afterSeq,
      50,
      principal
    );
  }

  @Patch(":id")
  async edit(
    @CurrentPrincipal() principal: Principal,
    @Param("id", new SchemaValidationPipe((v) => parseUuidParam(v, "id"))) messageId: string,
    @Body(new SchemaValidationPipe(parseEditEnvelope))
    body: Pick<EncryptedEnvelopeDTO, "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId">
  ) {
    if (this.rateLimit) {
      await this.rateLimit.consume("messages.edit", {
        userId: principal.userId,
        deviceId: principal.deviceId,
      });
    }
    return this.messages.editEncryptedEnvelope(principal.userId, messageId, body, principal);
  }

  @Delete(":id")
  async remove(
    @CurrentPrincipal() principal: Principal,
    @Param("id", new SchemaValidationPipe((v) => parseUuidParam(v, "id"))) messageId: string,
    @Body(new SchemaValidationPipe(parseTombstoneEnvelope))
    body?: Partial<Pick<EncryptedEnvelopeDTO, "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId">>
  ) {
    if (this.rateLimit) {
      await this.rateLimit.consume("messages.delete", {
        userId: principal.userId,
        deviceId: principal.deviceId,
      });
    }
    return this.messages.tombstoneEncryptedEnvelope(principal.userId, messageId, body, principal);
  }
}
