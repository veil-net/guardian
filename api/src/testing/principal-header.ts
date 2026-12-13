/**
 * Who calls, as `JwtAuthGuard` would have put it on the request, read from
 * headers a spec sets: `x-roles` (comma-separated) makes a person holding
 * them; `x-scopes`, even empty, makes the agent's service account holding
 * those scopes over every realm. `x-access` is the spec's own: put on the
 * person as `access`, for a stand-in `RealmAccessService` to read as their
 * access to a realm. No principal `JwtAuthGuard` builds carries it; the real
 * service reads `realm_members`.
 *
 * For the specs only: `src/testing/` is outside the build (tsconfig.build.json).
 */
import type { NextFunction, Request, Response } from 'express';

export const SERVICE_ACCOUNT_ID = '9c1b2a5e-0000-4000-8000-0000000000aa';

export function principalFromHeaders(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const list = (header: string) =>
    String(req.headers[header] ?? '')
      .split(',')
      .filter(Boolean);
  Object.assign(req, {
    user:
      req.headers['x-scopes'] === undefined
        ? {
            subject: 'someone',
            roles: list('x-roles'),
            access: req.headers['x-access'],
          }
        : {
            subject: 'service-account-guardian-sa-ai-agent',
            roles: ['guardian-service-account'],
            kind: 'service',
            serviceAccountId: SERVICE_ACCOUNT_ID,
            scopes: list('x-scopes'),
            realmScope: 'all',
          },
  });
  next();
}
