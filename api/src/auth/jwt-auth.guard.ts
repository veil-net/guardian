import {
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { IS_PUBLIC_KEY } from './decorators';
import type { GuardianPrincipal } from './roles';

/**
 * Authenticates every request by default.
 *
 * Registered globally as an `APP_GUARD`, so a new controller is protected the
 * moment it exists. Reaching a handler without a valid token requires an
 * explicit `@Public()`, which shows up in review; forgetting to protect a route
 * does not silently expose it.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  private readonly logger = new Logger(JwtAuthGuard.name);

  constructor(private readonly reflector: Reflector) {
    super();
  }

  canActivate(context: ExecutionContext) {
    // Method-level @Public() overrides a protected controller, which is what
    // lets /health sit inside an otherwise-authenticated surface.
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) return true;

    return super.canActivate(context);
  }

  handleRequest<TUser = GuardianPrincipal>(
    err: unknown,
    user: TUser | false,
    info: unknown,
    context: ExecutionContext,
  ): TUser {
    if (err || !user) {
      const request = context.switchToHttp().getRequest<{
        method?: string;
        url?: string;
        ip?: string;
      }>();

      // AU-2: failed authentication is an auditable event. The reason is logged
      // server-side but deliberately not returned to the caller -- distinguishing
      // "expired" from "bad signature" from "wrong audience" tells an attacker
      // which part of their forgery to fix.
      const reason =
        (err as Error | undefined)?.message ??
        (info as Error | undefined)?.message ??
        'no credentials presented';

      this.logger.warn(
        `Authentication failed: ${request.method ?? '?'} ${request.url ?? '?'} ` +
          `from ${request.ip ?? 'unknown'}: ${reason}`,
      );

      throw new UnauthorizedException();
    }

    return user;
  }
}
