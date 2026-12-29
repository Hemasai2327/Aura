import {
  createParamDecorator,
  SetMetadata,
  UnauthorizedException,
  type ExecutionContext,
} from "@nestjs/common";

export interface Principal {
  userId: string;
  deviceId: string;
  sessionId: string;
}

export const IS_PUBLIC_KEY = "aura:isPublic";

export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export interface AuthenticatedRequest {
  headers: Record<string, string | string[] | undefined>;
  principal?: Principal;
}

export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Principal => {
    const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request?.principal) {
      throw new UnauthorizedException("Authentication required.");
    }
    return request.principal;
  }
);
