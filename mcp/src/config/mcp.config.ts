import { registerAs } from '@nestjs/config';

export const MCP_CONFIG = 'mcp';

export interface McpConfig {
  apiInternalUrl: string;
  /**
   * The address people and AI clients reach guardian at (`GUARDIAN_API_URL`):
   * the OAuth issuer, and with `/mcp` the protected resource.
   */
  publicUrl: string;
  keycloakTokenUrl: string;
  requestTimeoutMs: number;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * `GUARDIAN_API_URL` as an origin, in the form a client normalises it to
 * (`new URL`: the host lowered, a default port dropped), which is how the API
 * names the same issuer (`AgentLinksService.issuer`). Required, and an origin
 * only, as the API requires it: the two must never name different issuers,
 * since ChatGPT compares the `iss` of each answer with this one exactly.
 */
function publicOrigin(raw: string | undefined): string {
  const value = stripTrailingSlash(raw?.trim() ?? '');
  let url: URL | null = null;
  try {
    url = new URL(value);
  } catch {
    // Refused below.
  }
  if (
    !url ||
    !['https:', 'http:'].includes(url.protocol) ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error(
      `GUARDIAN_API_URL is "${value}" and wants an origin, https://host[:port] with no path: ` +
        'the address AI clients link an agent at, the same the API is given.',
    );
  }
  return url.origin;
}

export const mcpConfig = registerAs(MCP_CONFIG, (): McpConfig => ({
  apiInternalUrl: stripTrailingSlash(
    process.env.API_INTERNAL_URL?.trim() || 'http://api:3001',
  ),
  publicUrl: publicOrigin(process.env.GUARDIAN_API_URL),
  keycloakTokenUrl:
    process.env.KEYCLOAK_TOKEN_URL?.trim() ||
    'https://keycloak:8443/auth/realms/guardian/protocol/openid-connect/token',
  requestTimeoutMs: Math.max(
    1_000,
    Number.parseInt(process.env.MCP_REQUEST_TIMEOUT_MS ?? '30000', 10) ||
      30_000,
  ),
}));
