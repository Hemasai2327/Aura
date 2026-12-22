import {
  Injectable,
  Optional,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { DeviceService } from "./device.service";
import { IS_PUBLIC_KEY, type AuthenticatedRequest } from "./principal";
import { SessionService } from "./session.service";

export function extractBearerToken(authorizationHeader: string | string[] | undefined): string | null {
  if (typeof authorizationHeader !== "string") {
    return null;
  }
  const match = /^Bearer\s+([A-Za-z0-9_-]{32,256})$/.exec(authorizationHeader.trim());
  return match?.[1] ?? null;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
    @Optional() private readonly devices?: DeviceService
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = extractBearerToken(request.headers?.authorization);
    if (!token) {
      throw new UnauthorizedException("Bearer access token required.");
    }

    const principal = await this.sessions.authenticate(token);
    if (this.devices) {
      await this.devices.assertActiveDevice(principal);
    }
    request.principal = principal;
    return true;
  }
}
