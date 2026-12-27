import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import {
  parseEditEnvelope,
  parseEnvelope,
  parseRecordReceiptDTO,
  parseSyncQuery,
  parseTombstoneEnvelope,
  parseUuidParam,
  type EncryptedEnvelopeDTO,
  type RecordReceiptDTO,
} from "@aura/contracts";
import { CurrentPrincipal, type Principal } from "../auth/principal";
import { RateLimitService } from "../auth/rate-limit.service";
import { SchemaValidationPipe } from "../common/schema-validation.pipe";
import { MessagesService } from "./messages.service";

@Controller("messages")
export class MessagesController {
  constructor(
    private readonly messages: MessagesService,
    private readonly rateLimit: RateLimitService
  ) {}

  @Post()
  async send(
    @CurrentPrincipal() principal: Principal,
    @Body(new SchemaValidationPipe(parseEnvelope)) body: EncryptedEnvelopeDTO
  ) {
    await this.rateLimit.consume("messages.send", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });
    return this.messages.storeEncryptedEnvelope(principal.userId, body, principal);
  }

  @Get("sync")
  async sync(
    @CurrentPrincipal() principal: Principal,
    @Query(new SchemaValidationPipe(parseSyncQuery))
    query: { conversationId: string; afterSeq: number; limit?: number }
  ) {
    await this.rateLimit.consume("messages.sync", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });
    return this.messages.syncEventsSince(
      principal.userId,
      query.conversationId,
      query.afterSeq,
      query.limit ?? 50,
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
    await this.rateLimit.consume("messages.edit", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });
    return this.messages.editEncryptedEnvelope(principal.userId, messageId, body, principal);
  }

  @Delete(":id")
  async remove(
    @CurrentPrincipal() principal: Principal,
    @Param("id", new SchemaValidationPipe((v) => parseUuidParam(v, "id"))) messageId: string,
    @Body(new SchemaValidationPipe(parseTombstoneEnvelope))
    body?: Partial<Pick<EncryptedEnvelopeDTO, "ciphertextB64" | "nonceB64" | "authTagB64" | "keyId">>
  ) {
    await this.rateLimit.consume("messages.delete", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });
    return this.messages.tombstoneEncryptedEnvelope(principal.userId, messageId, body, principal);
  }

  @Post(":id/receipt")
  async receipt(
    @CurrentPrincipal() principal: Principal,
    @Param("id", new SchemaValidationPipe((v) => parseUuidParam(v, "id"))) messageId: string,
    @Body(new SchemaValidationPipe(parseRecordReceiptDTO)) body: RecordReceiptDTO
  ) {
    await this.rateLimit.consume("messages.receipt", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });
    return this.messages.recordReceipt(
      principal,
      messageId,
      body.status,
      body.shareReadReceipts
    );
  }
}
