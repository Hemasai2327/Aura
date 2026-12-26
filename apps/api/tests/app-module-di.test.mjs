import assert from "node:assert/strict";
import { test } from "node:test";
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "../dist/app.module.js";
import { PrismaService } from "../dist/prisma.service.js";
import { ChatGateway } from "../dist/realtime/chat.gateway.js";
import { SessionService } from "../dist/auth/session.service.js";
import { IdentityService } from "../dist/auth/identity.service.js";
import { DeviceService } from "../dist/auth/device.service.js";
import { RateLimitService } from "../dist/auth/rate-limit.service.js";

test("AppModule resolves full NestJS dependency graph without DI errors", async () => {
  const prevInit = PrismaService.prototype.onModuleInit;
  const prevDestroy = PrismaService.prototype.onModuleDestroy;
  const prevEnv = process.env.AURA_ENV;
  const prevNodeEnv = process.env.NODE_ENV;
  const prevVerifier = process.env.AURA_IDENTITY_VERIFIER;

  PrismaService.prototype.onModuleInit = async () => {};
  PrismaService.prototype.onModuleDestroy = async () => {};
  process.env.AURA_ENV = "test";
  process.env.NODE_ENV = "test";
  process.env.AURA_IDENTITY_VERIFIER = "test-fake";

  let ctx;
  try {
    ctx = await NestFactory.createApplicationContext(AppModule, { logger: false });
    assert.ok(ctx.get(IdentityService), "IdentityService must resolve");
    assert.ok(ctx.get(SessionService), "SessionService must resolve");
    assert.ok(ctx.get(DeviceService), "DeviceService must resolve");
    assert.ok(ctx.get(RateLimitService), "RateLimitService must resolve");
    assert.ok(ctx.get(ChatGateway), "ChatGateway must resolve");
  } finally {
    if (ctx) await ctx.close();
    PrismaService.prototype.onModuleInit = prevInit;
    PrismaService.prototype.onModuleDestroy = prevDestroy;
    if (prevEnv === undefined) delete process.env.AURA_ENV;
    else process.env.AURA_ENV = prevEnv;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevVerifier === undefined) delete process.env.AURA_IDENTITY_VERIFIER;
    else process.env.AURA_IDENTITY_VERIFIER = prevVerifier;
  }
});
