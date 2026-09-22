import { readFileSync } from 'node:fs';

/**
 * Resolves a value that may be supplied either directly or via a `*_FILE`
 * indirection pointing at a mounted secret.
 *
 * Secrets reach this process as files rather than environment variables:
 * anything able to inspect the container, read `/proc/<pid>/environ`, or dump
 * core can read the environment, but cannot read a file it has no access to.
 */
function fromEnvOrFile(name: string): string | undefined {
  const fileVar = `${name}_FILE`;
  const filePath = process.env[fileVar];

  if (filePath) {
    if (process.env[name]) {
      throw new Error(
        `Both ${name} and ${fileVar} are set. Refusing to guess which wins.`,
      );
    }
    try {
      return readFileSync(filePath, 'utf8').trim();
    } catch (cause) {
      throw new Error(`${fileVar} points at ${filePath}, which is unreadable`, {
        cause,
      });
    }
  }

  return process.env[name];
}

function required(name: string): string {
  const value = fromEnvOrFile(name);
  if (!value) {
    throw new Error(
      `Required configuration ${name} (or ${name}_FILE) is not set`,
    );
  }
  return value;
}

/**
 * The API's own settings -- how it listens, whom it trusts, where its database
 * is. Not the deployment's VeilNet enrolment, which is `GuardianConfig` in
 * config/guardian.config.ts and is loaded as its own namespace.
 */
export interface ApiConfig {
  port: number;
  oidc: {
    /**
     * Expected `iss` claim. This is the *public* Keycloak URL, because that is
     * what Keycloak stamps into tokens, even though we fetch JWKS internally.
     */
    issuer: string;
    audience: string;
    jwksUri: string;
    /**
     * Only FIPS-approved asymmetric signature algorithms are accepted.
     *
     * HS256 is deliberately absent. Accepting a symmetric algorithm alongside
     * asymmetric ones is the classic algorithm-confusion vector: an attacker
     * signs a token using the public key as an HMAC secret and the verifier
     * accepts it. Restricting the algorithm list is the mitigation.
     */
    algorithms: string[];
  };
  database: {
    url: string;
    caPath?: string;
  };
}

export function loadConfiguration(): ApiConfig {
  const issuer = required('OIDC_ISSUER_URL').replace(/\/$/, '');

  return {
    port: Number.parseInt(process.env.PORT ?? '3001', 10),
    oidc: {
      issuer,
      audience: required('OIDC_AUDIENCE'),
      // Fetching JWKS over the internal network keeps token validation working
      // when the edge is unreachable, and avoids a hairpin through the proxy.
      // The issuer we *validate* is still the public URL above.
      jwksUri:
        process.env.OIDC_JWKS_URI_INTERNAL ??
        `${issuer}/protocol/openid-connect/certs`,
      algorithms: ['RS256', 'RS384', 'RS512', 'ES256', 'ES384', 'ES512'],
    },
    database: {
      url: required('DATABASE_URL'),
      caPath: process.env.NODE_EXTRA_CA_CERTS,
    },
  };
}
