import {
  Inject,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { eq } from 'drizzle-orm';
import {
  ExtractJwt,
  Strategy,
  type StrategyOptionsWithSecret,
} from 'passport-jwt';
import { passportJwtSecret } from 'jwks-rsa';
import { ConfigService } from '@nestjs/config';
import { DRIZZLE, type Database } from '../database/database.module';
import { agentAccounts, serviceAccounts } from '../database/schema';
import {
  EXTERNAL_AUDITOR,
  GuardianRole,
  SERVICE_ACCOUNT_ROLE,
  type GuardianPrincipal,
  type PrincipalRole,
  type ServiceAccountScope,
} from './roles';
import {
  hasPermission,
  isServiceAccountPermission,
  resolveHumanPermissions,
} from './permissions';
import { TokenRevocations } from './token-revocations';

/** What a `guardian-user` may do: hoisted so `owned-nodes` filtering never reallocates. */
const USER_PERMISSIONS = new Set<string>(
  resolveHumanPermissions([GuardianRole.User]),
);

/**
 * Claims Keycloak issues for a Guardian token. Only the fields this service
 * actually consumes are modelled.
 */
interface KeycloakClaims {
  sub: string;
  iat?: number;
  exp?: number;
  sid?: string;
  azp?: string;
  client_id?: string;
  preferred_username?: string;
  email?: string;
  /** Emitted by the realm-roles protocol mapper configured in the realm. */
  guardian_roles?: string[];
  /** Emitted on service-account client tokens by the hardcoded claim mapper. */
  guardian_principal_type?: string;
  /** Keycloak's built-in realm role claim, used as a fallback. */
  realm_access?: { roles?: string[] };
}

const KNOWN_ROLES = new Set<string>([
  ...Object.values(GuardianRole),
  EXTERNAL_AUDITOR,
  SERVICE_ACCOUNT_ROLE,
]);

/** Touch `service_accounts.last_used_at` at most once a minute per service account. */
const LAST_USED_THROTTLE_MS = 60_000;

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  private readonly logger = new Logger(JwtStrategy.name);
  private readonly lastUsedTouched = new Map<string, number>();

  constructor(
    config: ConfigService,
    private readonly revocations: TokenRevocations,
    @Optional() @Inject(DRIZZLE) private readonly db?: Database,
  ) {
    const issuer = config.getOrThrow<string>('oidc.issuer');
    const audience = config.getOrThrow<string>('oidc.audience');
    const jwksUri = config.getOrThrow<string>('oidc.jwksUri');
    const algorithms = config.getOrThrow<string[]>('oidc.algorithms');

    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      // Expired tokens are rejected by passport-jwt before validate() runs.
      ignoreExpiration: false,
      issuer,
      audience,
      algorithms,
      secretOrKeyProvider: passportJwtSecret({
        jwksUri,
        // Keys are cached and key-id lookups rate limited so that a burst of
        // requests carrying an unknown kid cannot be used to hammer Keycloak.
        cache: true,
        cacheMaxEntries: 10,
        cacheMaxAge: 10 * 60 * 1000,
        rateLimit: true,
        jwksRequestsPerMinute: 10,
        // The signing key comes from JWKS and nowhere else: jwks-rsa's own
        // error handling gives no key for a kid Keycloak does not publish and
        // passes on any other failure, and either ends the request as a 401.
        // A handler of our own would have to call jwks-rsa's callback -- one
        // that only returned the error left the request hanging, on a rotated
        // key or a Keycloak that was down.
      }),
    } as StrategyOptionsWithSecret);
  }

  /**
   * Runs only after the signature, issuer, audience, algorithm and expiry have
   * all been verified. For service accounts, resolves active policy from
   * `service_accounts` so disable/expiry/revocation apply immediately.
   */
  async validate(claims: KeycloakClaims): Promise<GuardianPrincipal> {
    if (!claims.sub) {
      // Without a subject there is nothing to attribute an audit record to.
      throw new UnauthorizedException('Token has no subject claim');
    }

    // Issued before an admin changed this account: its roles, whether it may
    // sign in at all, or its password. The BFF refreshes on a 401, and what
    // comes back -- or doesn't -- reflects the change. See TokenRevocations.
    if (this.revocations.refuses(claims.sub, claims.iat)) {
      throw new UnauthorizedException(
        'This token predates a change to its account; refresh it',
      );
    }

    const raw = claims.guardian_roles ?? claims.realm_access?.roles ?? [];

    // Unknown roles are discarded rather than carried through. A role Guardian
    // does not define cannot grant anything, and letting arbitrary strings into
    // the principal invites someone downstream to compare against them.
    const roles = raw.filter((r): r is PrincipalRole => KNOWN_ROLES.has(r));

    if (raw.length > 0 && roles.length === 0) {
      this.logger.debug(
        `Subject ${claims.sub} presented roles none of which are Guardian roles`,
      );
    }

    const isService =
      claims.guardian_principal_type === 'service_account' ||
      roles.includes(SERVICE_ACCOUNT_ROLE);

    if (isService) {
      if (!this.db) {
        throw new UnauthorizedException('Service account store unavailable');
      }
      const [sa] = await this.db
        .select({
          id: serviceAccounts.id,
          name: serviceAccounts.name,
          clientId: serviceAccounts.clientId,
          scopes: serviceAccounts.scopes,
          realmScope: serviceAccounts.realmScope,
          enabled: serviceAccounts.enabled,
          expiresAt: serviceAccounts.expiresAt,
          revokedAt: serviceAccounts.revokedAt,
          // Whose agent it is, for one bounded to its owner's nodes.
          nodeOwner: agentAccounts.ownerSubject,
        })
        .from(serviceAccounts)
        .leftJoin(
          agentAccounts,
          eq(agentAccounts.serviceAccountId, serviceAccounts.id),
        )
        .where(eq(serviceAccounts.subject, claims.sub))
        .limit(1);

      if (
        !sa ||
        !sa.enabled ||
        sa.revokedAt !== null ||
        sa.expiresAt.getTime() <= Date.now()
      ) {
        throw new UnauthorizedException(
          'Service account is disabled, expired, or revoked',
        );
      }

      // Bounded to an owner's nodes, it reads nothing without one: never as
      // though it were bounded by nothing.
      if (sa.realmScope === 'owned-nodes' && !sa.nodeOwner) {
        throw new UnauthorizedException(
          'Service account is bounded to its owner’s nodes but is no person’s agent',
        );
      }
      // One bounded to its owner's nodes uses only what a user may there,
      // whatever its account came to hold: its owner's other roles reach
      // further than their own nodes.
      const scopes = sa.scopes.filter(
        (s): s is ServiceAccountScope =>
          isServiceAccountPermission(s) &&
          (sa.realmScope !== 'owned-nodes' ||
            hasPermission(USER_PERMISSIONS, s)),
      );
      this.touchLastUsed(sa.id);

      return {
        subject: claims.sub,
        username: `sa:${sa.name}`,
        roles: [SERVICE_ACCOUNT_ROLE],
        kind: 'service',
        clientId: sa.clientId,
        serviceAccountId: sa.id,
        scopes,
        realmScope: sa.realmScope,
        ...(sa.realmScope === 'owned-nodes' && sa.nodeOwner
          ? { nodeOwner: sa.nodeOwner }
          : {}),
        issuedAt: claims.iat ? new Date(claims.iat * 1000) : undefined,
        expiresAt: claims.exp ? new Date(claims.exp * 1000) : undefined,
      };
    }

    return {
      subject: claims.sub,
      username: claims.preferred_username,
      email: claims.email,
      roles,
      kind: 'human',
      sessionId: claims.sid,
      issuedAt: claims.iat ? new Date(claims.iat * 1000) : undefined,
      expiresAt: claims.exp ? new Date(claims.exp * 1000) : undefined,
    };
  }

  private touchLastUsed(serviceAccountId: string): void {
    if (!this.db) return;
    const now = Date.now();
    const prev = this.lastUsedTouched.get(serviceAccountId) ?? 0;
    if (now - prev < LAST_USED_THROTTLE_MS) return;
    for (const [id, touchedAt] of this.lastUsedTouched) {
      if (now - touchedAt >= LAST_USED_THROTTLE_MS) {
        this.lastUsedTouched.delete(id);
      }
    }
    this.lastUsedTouched.set(serviceAccountId, now);
    void this.db
      .update(serviceAccounts)
      .set({ lastUsedAt: new Date(now) })
      .where(eq(serviceAccounts.id, serviceAccountId))
      .catch((error: unknown) => {
        this.logger.warn(
          `Could not update lastUsedAt for service account ${serviceAccountId}: ${String(error)}`,
        );
      });
  }
}
