import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

import { secretMatches } from '../auth/machine.token';
import { INVENTORY_CONFIG, type InventoryConfig } from './inventory.config';

/**
 * Whether `Authorization: Bearer <token>` names the inventory token, compared
 * in constant time. The scheme is matched without regard to case, as RFC 9110
 * has it.
 */
export function bearerMatches(
  header: string | undefined,
  token: string,
): boolean {
  const match = /^bearer +(\S+)$/i.exec(header?.trim() ?? '');
  return match !== null && secretMatches(token, match[1]);
}

/**
 * The collector, and nothing else, on the ingestion route.
 *
 * **Not Keycloak.** The caller is the stack's own collector, which has no
 * session, no subject and no role: the route is `@Public()` to `JwtAuthGuard`,
 * which knows only about people, and authenticated here instead, against the
 * one secret the collector and the API share. As the machine route's is, that
 * is a different mechanism kept visibly apart, not an absence of one.
 *
 * 401 for anything but that bearer; 503 when this API was started without the
 * secret, which nothing presented could match.
 */
@Injectable()
export class OtlpTokenGuard implements CanActivate {
  private readonly logger = new Logger(OtlpTokenGuard.name);
  private readonly token: string | null;

  constructor(config: ConfigService) {
    this.token = config.get<InventoryConfig>(INVENTORY_CONFIG)?.token ?? null;
  }

  canActivate(context: ExecutionContext): boolean {
    if (!this.token) {
      throw new ServiceUnavailableException(
        'The inventory is not configured: secrets/inventory_token is not ' +
          'mounted at GUARDIAN_INVENTORY_TOKEN_FILE. Re-run setup.sh.',
      );
    }

    const request = context.switchToHttp().getRequest<Request>();
    if (bearerMatches(request.headers.authorization, this.token)) return true;

    // AU-2, as JwtAuthGuard records a failed authentication: where from, and
    // nothing about what was presented.
    this.logger.warn(
      `Inventory ingestion refused: no valid bearer, from ${request.ip ?? 'unknown'}`,
    );
    throw new UnauthorizedException();
  }
}
