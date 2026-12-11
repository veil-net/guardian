import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  hasPermission,
  type AuthenticatedCaller,
} from '../auth/mcp-auth.service';

const ARCHITECTURE_GUIDE = `# Guardian Architecture Reference

Guardian is the control plane for VeilNet post-quantum overlays built on Anchor and Conflux.

## Realm Hierarchy
- **Root realm (depth 0)**: The deployment's own realm, holding genesis relay nodes.
- **Sub-realms (depth > 0)**: Delegated realms minted beneath the root realm, each with its own overlay IPv4 CIDR and cryptographic boundary. Nodes in one sub-realm cannot exchange traffic with nodes in another sub-realm.

## Identity & Access Control
- **Global operators**: Hold a tier on the Guardian role ladder (\`guardian-user\`, \`guardian-auditor\`, \`guardian-manager\`, \`guardian-admin\`).
- **Scoped sub-realm managers (\`guardian-manager\` with \`realmScope: "specific"\`)**: Manager accounts allocated to one or more sub-realms (\`viewer\` or \`operator\`). They see only their allocated sub-realm(s) and cannot access global settings, audit, Manage, PKI, or other realms.
- **Service accounts (\`guardian-service-account\`)**: Confidential Keycloak OIDC \`client_credentials\` clients bound to RBAC resource privileges (\`realms:read\`, \`realms:write\`, \`telemetry:read\`, \`node-control:write\`, \`realm-members:write\`, etc., where \`write\` implies \`read\`) and a realm scope (\`all\`, \`specific\`, or \`own-created\`).
`;

const ENROLMENT_GUIDE = `# Node Enrolment Reference

1. Choose or create a target sub-realm (\`list_realms\` or \`create_sub_realm\`).
2. Commission a node (\`commission_node\`), optionally assigning compartment \`taints\`, a fixed overlay \`address\`, or \`gateway\` mode.
3. Retrieve the enrolment manifest (\`get_node_manifest\` or from the \`commission_node\` response).
4. Fetch the appropriate Conflux binary for the machine's OS/arch (\`get_conflux_release\`).
5. On the target machine, enrol with the manifest and bring up the overlay (\`conflux enrol\` / \`conflux up\`).
6. Verify liveness via \`get_node_in_band\`, \`get_realm_telemetry\`, and \`get_node_flows\`.
`;

const COMPARTMENTS_GUIDE = `# Compartments & Active Control Reference

- **Taints (compartments)**: Anchor enforces containment — two nodes exchange traffic only when one holds every taint label the other carries. Untainted nodes sit in the realm's default shared compartment.
- **Moving taints**: \`set_node_taints\` updates a node's compartment assignment in-band over the overlay without recommissioning.
- **Blocking a node**: \`block_node\` pushes a signed peer block to the realm's nodes (optionally with an ISO-8601 \`notAfter\` expiry). \`unblock_node\` lifts the block.
- **Served subnets**: \`set_node_subnets\` updates which external CIDRs a gateway or router node advertises into its realm.
`;

/**
 * Registers generic MCP resources and scope-aware workflow prompts.
 */
export function registerGuardianResourcesAndPrompts(
  server: McpServer,
  caller: AuthenticatedCaller,
): void {
  server.registerResource(
    'guardian-architecture-guide',
    'guardian://guides/architecture',
    {
      title: 'Guardian Architecture Guide',
      description:
        'Overview of Guardian realms, sub-realms, compartments, scoped accounts, and service accounts.',
      mimeType: 'text/markdown',
    },
    (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'text/markdown',
          text: ARCHITECTURE_GUIDE,
        },
      ],
    }),
  );

  server.registerResource(
    'guardian-enrolment-guide',
    'guardian://guides/enrolment',
    {
      title: 'Node Enrolment Guide',
      description:
        'Step-by-step workflow to commission a node, retrieve its manifest, and verify overlay liveness.',
      mimeType: 'text/markdown',
    },
    (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'text/markdown',
          text: ENROLMENT_GUIDE,
        },
      ],
    }),
  );

  server.registerResource(
    'guardian-compartments-guide',
    'guardian://guides/compartments',
    {
      title: 'Compartments & Active Control Guide',
      description:
        'How Anchor taint containment, peer blocks, and served subnets operate inside a realm.',
      mimeType: 'text/markdown',
    },
    (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'text/markdown',
          text: COMPARTMENTS_GUIDE,
        },
      ],
    }),
  );

  if (
    hasPermission(caller.scopes, 'telemetry:read') ||
    hasPermission(caller.scopes, 'inventory:read')
  ) {
    server.registerPrompt(
      'investigate_realm_flows',
      {
        title: 'Investigate Realm Flows & Cryptographic Posture',
        description:
          'Structured cybersecurity triage workflow for reviewing observed flows, PQC readiness, and active blocks in a realm.',
        argsSchema: {
          realmId: z.string().uuid().describe('Target realm UUID'),
          window: z
            .enum(['15m', '1h', '24h'])
            .optional()
            .describe('Flow lookback window: 15m, 1h, or 24h'),
        },
      },
      ({ realmId, window }) => ({
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Investigate network flows and cryptographic posture for Guardian realm ${realmId}${window ? ` over flow window ${window}` : ''}.`,
                '1. Call `get_realm` and `list_nodes` (if permitted) to establish realm context.',
                '2. Call `get_realm_flows` (window: 15m, 1h, or 24h) and `list_blocks` to inspect active traffic patterns, unexpected destinations, and existing containment.',
                '3. If `inventory:read` is available, call `get_realm_inventory` and `get_realm_migration_plan` (window: 24h, 7d, 30d, or 90d) to identify classical/non-PQC or vulnerable services.',
                '4. Summarize anomalies, risk findings, and concrete remediation steps (such as `block_node` or `set_node_taints` if `node-control:write` is held). Never apply destructive containment without explicit operator confirmation.',
              ].join('\n'),
            },
          },
        ],
      }),
    );
  }

  if (
    caller.realmScope !== 'specific' &&
    hasPermission(caller.scopes, 'realms:write') &&
    hasPermission(caller.scopes, 'realm-members:write')
  ) {
    server.registerPrompt(
      'provision_scoped_realm',
      {
        title: 'Provision Isolated Sub-Realm & Scoped Account',
        description:
          'Workflow to mint a dedicated sub-realm, create a scoped user account restricted to it, and optionally commission starter nodes.',
        argsSchema: {
          realmName: z.string().min(1).max(64).describe('Sub-realm name'),
          cidr: z
            .string()
            .min(7)
            .max(32)
            .describe('Overlay IPv4 CIDR, e.g. 10.42.0.0/24'),
          username: z.string().min(2).max(63).describe('Scoped username'),
          firstName: z.string().min(1).max(64).describe('First name'),
          lastName: z.string().min(1).max(64).describe('Last name'),
          access: z
            .enum(['viewer', 'operator'])
            .optional()
            .describe('Access level (default: operator)'),
        },
      },
      ({ realmName, cidr, username, firstName, lastName, access }) => ({
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Provision an isolated sub-realm "${realmName}" (${cidr}) and a scoped account for ${firstName} ${lastName} (${username}, access=${access ?? 'operator'}).`,
                '1. Call `create_sub_realm` with the requested name and CIDR.',
                '2. Call `provision_scoped_account` in the new sub-realm to create a sub-realm-scoped `guardian-manager` account and capture its one-time temporary password.',
                '3. Return the sub-realm ID, username, temporary password, and first-sign-in instructions (password update + TOTP setup). Never log or repeat the temporary password unnecessarily.',
              ].join('\n'),
            },
          },
        ],
      }),
    );
  }
}
