import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module";
import { parseServerEnv } from "./config/env";
import { assertProductionReleaseGate } from "./config/release-gate";
import { SanitizedExceptionFilter } from "./common/schema-validation.pipe";

async function bootstrap() {
  assertProductionReleaseGate(process.env);
  const config = parseServerEnv(process.env);

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // Keep logs minimal; never log HTTP request bodies (zero-knowledge guarantee).
    logger: ["log", "warn", "error"],
  });

  app.useBodyParser("json", { limit: config.maxBodyBytes });
  app.useBodyParser("urlencoded", { limit: config.maxBodyBytes, extended: true });
  app.useGlobalFilters(new SanitizedExceptionFilter());

  app.setGlobalPrefix("v1");
  app.enableCors({
    origin: config.corsOrigins,
    credentials: true,
  });

  await app.listen(config.port);
  console.log(`AURA API (${config.env}) running on ${config.apiBaseUrl}`);
}

bootstrap();
