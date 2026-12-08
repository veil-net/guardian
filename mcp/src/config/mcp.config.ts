import { registerAs } from '@nestjs/config';

export const MCP_CONFIG = 'mcp';

export interface McpConfig {
  apiInternalUrl: string;
  keycloakTokenUrl: string;
  requestTimeoutMs: number;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

export const mcpConfig = registerAs(MCP_CONFIG, (): McpConfig => ({
  apiInternalUrl: stripTrailingSlash(
    process.env.API_INTERNAL_URL?.trim() || 'http://api:3001',
  ),
  keycloakTokenUrl:
    process.env.KEYCLOAK_TOKEN_URL?.trim() ||
    'https://keycloak:8443/auth/realms/guardian/protocol/openid-connect/token',
  requestTimeoutMs: Math.max(
    1_000,
    Number.parseInt(process.env.MCP_REQUEST_TIMEOUT_MS ?? '30000', 10) ||
      30_000,
  ),
}));
