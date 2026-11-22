import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import {
  ExtractJwt,
  Strategy,
  type StrategyOptionsWithSecret,
} from 'passport-jwt';
import { passportJwtSecret } from 'jwks-rsa';
import { ConfigService } from '@nestjs/config';
import {
  EXTERNAL_AUDITOR,
  GuardianRole,
  type GuardianPrincipal,
  type PrincipalRole,
} from './roles';
import { TokenRevocations } from './token-revocations';

/**
 * Claims Keycloak issues for a Guardian token. Only the fields this service
 * actually consumes are modelled.
 */
interface KeycloakClaims {
  sub: string;
  iat?: number;
  exp?: number;
  sid?: string;
  preferred_username?: string;
  email?: string;
  /** Emitted by the realm-roles protocol mapper configured in the realm. */
  guardian_roles?: string[];
  /** Keycloak's built-in realm role claim, used as a fallback. */
  realm_access?: { roles?: string[] };
}

const KNOWN_ROLES = new Set<string>([
  ...Object.values(GuardianRole),
  EXTERNAL_AUDITOR,
]);

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  private readonly logger = new Logger(JwtStrategy.name);

  constructor(
    config: ConfigService,
    private readonly revocations: TokenRevocations,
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
   * all been verified. Its job is to shape claims into a principal, not to make
   * further trust decisions.
   */
  validate(claims: KeycloakClaims): GuardianPrincipal {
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

    return {
      subject: claims.sub,
      username: claims.preferred_username,
      email: claims.email,
      roles,
      sessionId: claims.sid,
      issuedAt: claims.iat ? new Date(claims.iat * 1000) : undefined,
      expiresAt: claims.exp ? new Date(claims.exp * 1000) : undefined,
    };
  }
}
