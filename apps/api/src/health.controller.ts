import { Controller, Get } from "@nestjs/common";

@Controller("health")
export class HealthController {
  @Get()
  check() {
    return {
      status: "ok",
      service: "aura-api",
      cryptoMode: process.env.AURA_ALPHA_CRYPTO_MODE ?? "envelope-v1",
      zeroPlaintextLogs: true,
      timestamp: new Date().toISOString(),
    };
  }
}
