import { Controller, Get } from "@nestjs/common";
import { Public } from "./auth/principal";

@Controller("health")
export class HealthController {
  @Public()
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
