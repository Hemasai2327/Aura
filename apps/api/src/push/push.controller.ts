import { Body, Controller, Delete, Post } from "@nestjs/common";
import {
  parseRegisterPushTokenDTO,
  type RegisterPushTokenDTO,
} from "@aura/contracts";
import { DeviceService } from "../auth/device.service";
import { CurrentPrincipal, type Principal } from "../auth/principal";
import { RateLimitService } from "../auth/rate-limit.service";
import { SchemaValidationPipe } from "../common/schema-validation.pipe";
import { PushService } from "./push.service";

@Controller("push")
export class PushController {
  constructor(
    private readonly devices: DeviceService,
    private readonly rateLimit: RateLimitService,
    private readonly push: PushService
  ) {}

  @Post("token")
  async registerToken(
    @CurrentPrincipal() principal: Principal,
    @Body(new SchemaValidationPipe(parseRegisterPushTokenDTO))
    dto: RegisterPushTokenDTO
  ) {
    await this.devices.assertActiveDevice(principal);
    await this.rateLimit.consume("push.token", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });
    return this.push.registerToken(principal, dto);
  }

  @Delete("token")
  async removeToken(@CurrentPrincipal() principal: Principal) {
    await this.devices.assertActiveDevice(principal);
    await this.rateLimit.consume("push.token", {
      userId: principal.userId,
      deviceId: principal.deviceId,
    });
    return this.push.removeToken(principal);
  }
}
