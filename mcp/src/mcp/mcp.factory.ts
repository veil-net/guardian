import { Injectable } from '@nestjs/common';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthenticatedCaller } from '../auth/mcp-auth.service';
import { GuardianApiClient } from '../guardian/guardian-api.client';
import { registerHuntResourcesAndPrompts } from './mcp.hunt';
import { registerPlanPrompt } from './mcp.plan';
import { registerGuardianResourcesAndPrompts } from './mcp.resources';
import { registerGuardianTools } from './mcp.tools';

@Injectable()
export class McpServerFactory {
  constructor(private readonly api: GuardianApiClient) {}

  createForCaller(caller: AuthenticatedCaller): {
    server: McpServer;
    tools: string[];
  } {
    const server = new McpServer(
      {
        name: 'guardian-mcp',
        version: '0.1.0',
      },
      {
        capabilities: {
          tools: {},
          resources: {},
          prompts: {},
        },
        instructions:
          'Guardian Control Plane MCP server. Available tools reflect the live capability scopes and realm scope of your service account.',
      },
    );

    const tools = registerGuardianTools(server, this.api, caller);
    registerGuardianResourcesAndPrompts(server, caller);
    registerHuntResourcesAndPrompts(server, this.api, caller);
    registerPlanPrompt(server, caller);
    return { server, tools };
  }
}
