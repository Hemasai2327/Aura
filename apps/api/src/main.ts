import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { assertProductionReleaseGate } from "./config/release-gate";

async function bootstrap() {
  assertProductionReleaseGate(process.env);

  const app = await NestFactory.create(AppModule, {
    // Keep logs minimal; never log HTTP request bodies (zero-knowledge guarantee).
    logger: ["log", "warn", "error"],
  });

  app.setGlobalPrefix("v1");
  app.enableCors({
    origin: process.env.CORS_ORIGIN?.split(",") ?? true,
    credentials: true,
  });

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port);
  console.log(`AURA API running on http://localhost:${port}/v1`);
}

bootstrap();
