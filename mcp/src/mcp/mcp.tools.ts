import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type {
  CallToolResult,
  ToolAnnotations,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  hasPermission,
  type AuthenticatedCaller,
} from '../auth/mcp-auth.service';
import {
  GuardianApiClient,
  GuardianApiError,
} from '../guardian/guardian-api.client';
import {
  markDataOps,
  markInventory,
  markSnapshot,
  NOTICE,
  registerHuntTools,
} from './mcp.hunt';
import { registerPlanTools } from './mcp.plan';
import {
  INVENTORY_WINDOW,
  MUTATING,
  READ_ONLY,
  UUID,
  toRequestContext,
  type Register,
} from './mcp.shared';

const SAFE_SEGMENT = z
  .string()
  .min(1)
  .max(128)
  .regex(
    /^(?!\.\.?$)[A-Za-z0-9._-]+$/,
    'must contain only letters, digits, ., _, or - and must not be "." or ".."',
  );
const CERT_SERIAL = z
  .string()
  .min(2)
  .max(128)
  .regex(
    /^[0-9A-Fa-f:]+$/,
    'must be a hex certificate serial (with or without colons)',
  );
const ANCHOR_ID = z
  .string()
  .regex(/^anchor[a-z2-7]{51}[aq]$/, 'must be a valid anchor ID');
const TAINT_LABEL = z
  .string()
  .regex(
    /^[\x21-\x2a\x2d-\x3f\x41-\x7e]{1,64}$/,
    'must be 1-64 printable ASCII characters without spaces, +, or @',
  );

function parseIpv4(addr: string): number[] | null {
  if (!/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(addr)) return null;
  const parts = addr.split('.').map(Number);
  return parts.every((o) => o >= 0 && o <= 255) ? parts : null;
}

function parseIpv6Groups(addr: string): number[] | null {
  if (!addr || addr.includes('%') || addr.includes(':::')) return null;
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const parseSide = (side: string, allowV4: boolean): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes('.')) {
        if (!allowV4 || i !== tokens.length - 1) return null;
        const v4 = parseIpv4(tok);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };
  const left = parseSide(halves[0], halves.length === 1);
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = parseSide(halves[1], true);
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

const CIDR_PREFIX = z.string().refine((value) => {
  const parts = value.split('/');
  if (parts.length !== 2) return false;
  const [addr, mask] = parts;
  if (!/^(0|[1-9][0-9]*)$/.test(mask)) return false;
  const bits = Number(mask);
  if (parseIpv4(addr)) return bits >= 0 && bits <= 32;
  const groups = parseIpv6Groups(addr);
  if (!groups) return false;
  const isV4Mapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  return !isV4Mapped && bits >= 0 && bits <= 128;
}, 'must be a valid IPv4 or IPv6 CIDR prefix (no zone ID or IPv4-mapped IPv6)');
const METRIC_RANGE = z.enum(['1h', '6h', '24h', '7d']);
const FLOW_WINDOW = z.enum(['15m', '1h', '24h']);
const DESTRUCTIVE: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
};

function hasAnyScope(
  caller: AuthenticatedCaller,
  ...required: string[]
): boolean {
  return required.some((scope) => hasPermission(caller.scopes, scope));
}

function okResult(data: unknown): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: typeof data === 'string' ? data : JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorResult(error: unknown): CallToolResult {
  if (error instanceof GuardianApiError) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              error: error.message,
              status: error.status,
              ...(error.details !== undefined &&
              typeof error.details === 'object'
                ? { details: error.details }
                : {}),
            },
            null,
            2,
          ),
        },
      ],
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
  };
}

async function runTool(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return okResult(await fn());
  } catch (error) {
    return errorResult(error);
  }
}

/**
 * Registers the Guardian MCP tools dynamically based on the authenticated
 * service account's live capability scopes.
 *
 * A tool whose required scope(s) are not held by the caller is never registered
 * on the per-request `McpServer`, so the agent only sees and can invoke the
 * operations its service account is authorised for. Every call is re-checked
 * server-side by the Guardian API (`RolesGuard` + `RealmAccessService`).
 */
export function registerGuardianTools(
  server: McpServer,
  api: GuardianApiClient,
  caller: AuthenticatedCaller,
): string[] {
  const ctx = toRequestContext(caller);
  const registered: string[] = [];

  const register: Register = (name, scopes, config, handler) => {
    if (scopes.length > 0 && !hasAnyScope(caller, ...scopes)) {
      return;
    }
    registered.push(name);
    const inputSchema: Record<string, z.ZodType> = config.inputSchema ?? {};
    server.registerTool(
      name,
      {
        title: config.title,
        description: config.description,
        inputSchema,
        annotations: config.annotations,
      },
      async (args) =>
        runTool(() => handler(args as Parameters<typeof handler>[0])),
    );
  };

  // --- Caller identity & deployment status ----------------------------------

  register(
    'get_caller_identity',
    [],
    {
      title: 'Get Caller Identity',
      description:
        'Returns the authenticated service account identity, granted capability scopes, and realm scope.',
      annotations: READ_ONLY,
    },
    () =>
      Promise.resolve({
        clientId: caller.clientId,
        serviceAccountId: caller.serviceAccountId,
        username: caller.username,
        scopes: [...caller.scopes].sort(),
        realmScope: caller.realmScope,
      }),
  );

  if (caller.realmScope === 'all' && caller.scopes.size > 0) {
    register(
      'get_deployment_status',
      [],
      {
        title: 'Get Deployment Status',
        description:
          'Returns Guardian deployment status, credential lifetime/retention windows, and active capabilities (requires realmScope="all" and at least one permission; upstream delegation details require audit-logs:read).',
        annotations: READ_ONLY,
      },
      () => api.get('/guardian', ctx),
    );
  }

  register(
    'get_conflux_release',
    ['realms:read', 'nodes:read'],
    {
      title: 'Get Conflux Release',
      description:
        'Returns the currently staged Conflux release metadata, channel, and downloadable platform binaries.',
      annotations: READ_ONLY,
    },
    () => api.get('/conflux', ctx),
  );

  // --- Realms ---------------------------------------------------------------

  register(
    'list_realms',
    ['realms:read'],
    {
      title: 'List Realms',
      description:
        'Lists Guardian realms visible to this service account according to its realm scope.',
      inputSchema: {
        status: z
          .enum(['active', 'archived'])
          .optional()
          .describe('Optional filter by realm status'),
      },
      annotations: READ_ONLY,
    },
    ({ status }) => api.get('/realms', ctx, { status }),
  );

  register(
    'get_realm',
    ['realms:read'],
    {
      title: 'Get Realm',
      description: 'Gets details of a single Guardian realm by UUID.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
      },
      annotations: READ_ONLY,
    },
    ({ realmId }) => api.get(`/realms/${encodeURIComponent(realmId)}`, ctx),
  );

  if (caller.realmScope !== 'specific') {
    register(
      'create_sub_realm',
      ['realms:write'],
      {
        title: 'Create Sub-Realm',
        description:
          'Mints a new delegated sub-realm beneath the Guardian root realm with an IPv4 CIDR.',
        inputSchema: {
          name: z
            .string()
            .min(1)
            .max(64)
            .describe(
              'Realm name (letters, numbers, spaces, hyphens, underscores)',
            ),
          cidr: z
            .string()
            .min(7)
            .max(32)
            .describe(
              'IPv4 network CIDR for node overlay addresses, e.g. 10.20.0.0/24',
            ),
          description: z
            .string()
            .max(256)
            .optional()
            .describe('Optional description'),
        },
        annotations: MUTATING,
      },
      ({ name, cidr, description }) =>
        api.post('/realms', ctx, { name, cidr, description }),
    );
  }

  register(
    'update_realm',
    ['realms:write'],
    {
      title: 'Update Realm',
      description:
        'Updates the name and/or description of a realm within scope.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        name: z.string().min(1).max(64).optional().describe('New realm name'),
        description: z
          .string()
          .max(256)
          .optional()
          .describe('New realm description'),
      },
      annotations: MUTATING,
    },
    ({ realmId, name, description }) =>
      api.patch(`/realms/${encodeURIComponent(realmId)}`, ctx, {
        ...(name !== undefined ? { name } : {}),
        ...(description !== undefined ? { description } : {}),
      }),
  );

  register(
    'archive_sub_realm',
    ['realms:write'],
    {
      title: 'Archive Sub-Realm',
      description: 'Archives a sub-realm (cannot archive the root realm).',
      inputSchema: {
        realmId: UUID.describe('Sub-realm UUID'),
      },
      annotations: DESTRUCTIVE,
    },
    ({ realmId }) => api.delete(`/realms/${encodeURIComponent(realmId)}`, ctx),
  );

  // --- Scoped accounts & sub-realm members ----------------------------------

  register(
    'list_realm_members',
    ['realm-members:read'],
    {
      title: 'List Sub-Realm Members',
      description:
        'Lists user accounts scoped to a specific sub-realm (`viewer` or `operator`).',
      inputSchema: {
        realmId: UUID.describe('Sub-realm UUID'),
      },
      annotations: READ_ONLY,
    },
    ({ realmId }) =>
      api.get(`/realms/${encodeURIComponent(realmId)}/members`, ctx),
  );

  register(
    'provision_scoped_account',
    ['realm-members:write'],
    {
      title: 'Provision Scoped Sub-Realm Account',
      description:
        'Creates a new standalone `guardian-manager` account scoped strictly to this sub-realm and returns its one-time temporary password. The user must set a new password and configure TOTP on first sign-in.',
      inputSchema: {
        realmId: UUID.describe('Sub-realm UUID'),
        username: z
          .string()
          .min(2)
          .max(63)
          .describe('Lowercase username (2-63 chars)'),
        firstName: z.string().min(1).max(64).describe('First name'),
        lastName: z.string().min(1).max(64).describe('Last name'),
        email: z.string().email().optional().describe('Optional email address'),
        access: z
          .enum(['viewer', 'operator'])
          .optional()
          .describe('Sub-realm access level (default: operator)'),
      },
      annotations: MUTATING,
    },
    ({ realmId, username, firstName, lastName, email, access }) =>
      api.post(
        `/realms/${encodeURIComponent(realmId)}/members/provision`,
        ctx,
        {
          username,
          firstName,
          lastName,
          ...(email !== undefined ? { email } : {}),
          ...(access !== undefined ? { access } : {}),
        },
      ),
  );

  if (caller.realmScope === 'all') {
    register(
      'add_realm_member',
      ['realm-members:write'],
      {
        title: 'Add Sub-Realm Member',
        description:
          'Allocates an existing `guardian-manager` account to a sub-realm (requires realmScope="all").',
        inputSchema: {
          realmId: UUID.describe('Sub-realm UUID'),
          subject: UUID.describe('Keycloak user subject UUID'),
          access: z
            .enum(['viewer', 'operator'])
            .optional()
            .describe('Sub-realm access level (default: operator)'),
        },
        annotations: MUTATING,
      },
      ({ realmId, subject, access }) =>
        api.post(`/realms/${encodeURIComponent(realmId)}/members`, ctx, {
          subject,
          ...(access !== undefined ? { access } : {}),
        }),
    );
  }

  register(
    'update_realm_member',
    ['realm-members:write'],
    {
      title: 'Update Sub-Realm Member Access',
      description:
        'Changes a sub-realm member between `viewer` and `operator` access.',
      inputSchema: {
        realmId: UUID.describe('Sub-realm UUID'),
        subject: UUID.describe('Keycloak user subject UUID'),
        access: z.enum(['viewer', 'operator']).describe('New access level'),
      },
      annotations: MUTATING,
    },
    ({ realmId, subject, access }) =>
      api.patch(
        `/realms/${encodeURIComponent(realmId)}/members/${encodeURIComponent(subject)}`,
        ctx,
        { access },
      ),
  );

  register(
    'remove_realm_member',
    ['realm-members:write'],
    {
      title: 'Remove Sub-Realm Member',
      description:
        'Removes a user account from a sub-realm membership without deleting the Keycloak account.',
      inputSchema: {
        realmId: UUID.describe('Sub-realm UUID'),
        subject: UUID.describe('Keycloak user subject UUID'),
      },
      annotations: DESTRUCTIVE,
    },
    ({ realmId, subject }) =>
      api.delete(
        `/realms/${encodeURIComponent(realmId)}/members/${encodeURIComponent(subject)}`,
        ctx,
      ),
  );

  register(
    'reset_scoped_account_password',
    ['realm-members:write'],
    {
      title: 'Reset Scoped Account Password',
      description:
        'Generates a fresh one-time temporary password for a scoped account that belongs exclusively to this sub-realm.',
      inputSchema: {
        realmId: UUID.describe('Sub-realm UUID'),
        subject: UUID.describe('Keycloak user subject UUID'),
      },
      annotations: MUTATING,
    },
    ({ realmId, subject }) =>
      api.post(
        `/realms/${encodeURIComponent(realmId)}/members/${encodeURIComponent(subject)}/password`,
        ctx,
      ),
  );

  register(
    'set_scoped_account_enabled',
    ['realm-members:write'],
    {
      title: 'Enable or Disable Scoped Account',
      description:
        'Enables or disables a scoped account belonging exclusively to this sub-realm.',
      inputSchema: {
        realmId: UUID.describe('Sub-realm UUID'),
        subject: UUID.describe('Keycloak user subject UUID'),
        enabled: z.boolean().describe('Whether the account should be enabled'),
      },
      annotations: MUTATING,
    },
    ({ realmId, subject, enabled }) =>
      api.patch(
        `/realms/${encodeURIComponent(realmId)}/members/${encodeURIComponent(subject)}/account`,
        ctx,
        { enabled },
      ),
  );

  register(
    'delete_scoped_account',
    ['realm-members:write'],
    {
      title: 'Delete Scoped Account',
      description:
        'Permanently deletes a scoped account belonging exclusively to this sub-realm from Keycloak and removes its membership.',
      inputSchema: {
        realmId: UUID.describe('Sub-realm UUID'),
        subject: UUID.describe('Keycloak user subject UUID'),
      },
      annotations: DESTRUCTIVE,
    },
    ({ realmId, subject }) =>
      api.delete(
        `/realms/${encodeURIComponent(realmId)}/members/${encodeURIComponent(subject)}/account`,
        ctx,
      ),
  );

  // --- Nodes ----------------------------------------------------------------

  register(
    'list_nodes',
    ['nodes:read', 'node-control:write'],
    {
      title: 'List Realm Nodes',
      description: 'Lists commissioned Conflux nodes in a realm.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        status: z
          .enum(['active', 'revoked'])
          .optional()
          .describe('Optional filter by node status'),
        owner: UUID.optional().describe(
          'Optional filter by owner subject UUID',
        ),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, status, owner }) =>
      api.get(`/realms/${encodeURIComponent(realmId)}/nodes`, ctx, {
        status,
        owner,
      }),
  );

  register(
    'get_node',
    ['nodes:read', 'node-control:write'],
    {
      title: 'Get Node',
      description: 'Returns details for a single node in a realm.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, nodeId }) =>
      api.get(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}`,
        ctx,
      ),
  );

  register(
    'commission_node',
    ['nodes:write'],
    {
      title: 'Commission Node',
      description:
        'Commissions a new Conflux node in a realm and returns the node record and initial enrolment manifest.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        name: z.string().min(1).max(64).describe('Node name'),
        description: z.string().max(256).optional(),
        address: z
          .string()
          .optional()
          .describe(
            'Optional specific IPv4 overlay address inside the realm CIDR',
          ),
        taints: z
          .array(z.string().min(1).max(64))
          .max(32)
          .optional()
          .describe('Optional compartment taint labels'),
        flows: z
          .boolean()
          .optional()
          .describe('Whether to enable flow telemetry export (default: true)'),
        gateway: z
          .boolean()
          .optional()
          .describe('Forward-only gateway mode (member nodes only)'),
        exit: z
          .boolean()
          .optional()
          .describe('Internet exit hint (requires gateway: true)'),
        publicAddr: z
          .string()
          .optional()
          .describe('Public host:port (genesis nodes only)'),
      },
      annotations: MUTATING,
    },
    ({
      realmId,
      name,
      description,
      address,
      taints,
      flows,
      gateway,
      exit,
      publicAddr,
    }) =>
      api.post(`/realms/${encodeURIComponent(realmId)}/nodes`, ctx, {
        name,
        ...(description !== undefined ? { description } : {}),
        ...(address !== undefined ? { address } : {}),
        ...(taints !== undefined ? { taints } : {}),
        ...(flows !== undefined ? { flows } : {}),
        ...(gateway !== undefined ? { gateway } : {}),
        ...(exit !== undefined ? { exit } : {}),
        ...(publicAddr !== undefined ? { publicAddr } : {}),
      }),
  );

  register(
    'get_node_manifest',
    ['nodes:write'],
    {
      title: 'Get Node Enrolment Manifest',
      description:
        'Fetches the current Conflux enrolment manifest for an active node.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, nodeId }) =>
      api.get(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/manifest`,
        ctx,
      ),
  );

  register(
    'revoke_node',
    ['nodes:write'],
    {
      title: 'Revoke Node',
      description:
        'Revokes an active node so it can no longer renew credentials.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
      },
      annotations: DESTRUCTIVE,
    },
    ({ realmId, nodeId }) =>
      api.delete(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}`,
        ctx,
      ),
  );

  register(
    'delete_node',
    ['nodes:write'],
    {
      title: 'Permanently Delete Revoked Node',
      description: 'Permanently removes a previously revoked node record.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
      },
      annotations: DESTRUCTIVE,
    },
    ({ realmId, nodeId }) =>
      api.delete(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/permanent`,
        ctx,
      ),
  );

  // --- Realm control --------------------------------------------------------

  register(
    'list_blocks',
    ['node-control:read', 'nodes:read', 'telemetry:read'],
    {
      title: 'List Realm Blocks',
      description: 'Lists active peer blocks enforced across a realm.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
      },
      annotations: READ_ONLY,
    },
    ({ realmId }) =>
      api.get(`/realms/${encodeURIComponent(realmId)}/blocks`, ctx),
  );

  register(
    'block_node',
    ['node-control:write'],
    {
      title: 'Block Node',
      description:
        'Blocks a node from communicating in its realm until unblocked or `notAfter`.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
        reason: z
          .string()
          .min(1)
          .max(256)
          .describe('Audit reason for blocking the node'),
        notAfter: z
          .string()
          .optional()
          .describe('Optional ISO-8601 expiry timestamp for temporary block'),
      },
      annotations: DESTRUCTIVE,
    },
    ({ realmId, nodeId, reason, notAfter }) =>
      api.post(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/block`,
        ctx,
        {
          reason,
          ...(notAfter !== undefined ? { notAfter } : {}),
        },
      ),
  );

  register(
    'unblock_node',
    ['node-control:write'],
    {
      title: 'Unblock Node',
      description: 'Lifts an active peer block on a node.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
      },
      annotations: MUTATING,
    },
    ({ realmId, nodeId }) =>
      api.delete(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/block`,
        ctx,
      ),
  );

  register(
    'list_quarantines',
    ['node-control:read', 'policies:read', 'nodes:read', 'telemetry:read'],
    {
      title: 'List Realm Quarantines',
      description:
        'Lists active soft quarantines enforced across a realm. Sealed allowTaints names are returned only when the caller holds node-control:write.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
      },
      annotations: READ_ONLY,
    },
    ({ realmId }) =>
      api.get(`/realms/${encodeURIComponent(realmId)}/quarantines`, ctx),
  );

  register(
    'quarantine_node',
    ['node-control:write'],
    {
      title: 'Soft-Quarantine Node',
      description:
        'Soft-quarantines a node: overlay data traffic is cut off except allowlisted remediation peers, prefixes, and taints, while policy and order sync stay alive. Always TTL-bounded (1-60 minutes, default 30) so automated actions auto-expire.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
        reason: z
          .string()
          .trim()
          .min(1)
          .refine(
            (s) => Buffer.byteLength(s, 'utf8') <= 256,
            'must be at most 256 bytes of UTF-8',
          )
          .describe('Audit reason for soft-quarantining the node'),
        durationMinutes: z
          .number()
          .int()
          .min(1)
          .max(60)
          .default(30)
          .describe(
            'Required TTL in minutes (1-60, default 30); automatically lifts when expired',
          ),
        allowPeers: z
          .array(ANCHOR_ID)
          .max(64)
          .refine(
            (items) => new Set(items).size === items.length,
            'allowPeers must be unique',
          )
          .optional()
          .describe('Optional allowlisted remediation peer Anchor IDs'),
        allowPrefixes: z
          .array(CIDR_PREFIX)
          .max(64)
          .refine(
            (items) => new Set(items).size === items.length,
            'allowPrefixes must be unique',
          )
          .optional()
          .describe('Optional allowlisted IPv4/IPv6 CIDR prefixes'),
        allowTaints: z
          .array(TAINT_LABEL)
          .max(64)
          .refine(
            (items) => new Set(items).size === items.length,
            'allowTaints must be unique',
          )
          .optional()
          .describe('Optional allowlisted remediation compartments'),
      },
      annotations: DESTRUCTIVE,
    },
    ({
      realmId,
      nodeId,
      reason,
      durationMinutes,
      allowPeers,
      allowPrefixes,
      allowTaints,
    }) =>
      api.post(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/quarantine`,
        ctx,
        {
          reason,
          notAfter: new Date(
            Date.now() + durationMinutes * 60_000,
          ).toISOString(),
          ...(allowPeers !== undefined ? { allowPeers } : {}),
          ...(allowPrefixes !== undefined ? { allowPrefixes } : {}),
          ...(allowTaints !== undefined ? { allowTaints } : {}),
        },
      ),
  );

  register(
    'unquarantine_node',
    ['node-control:write'],
    {
      title: 'Unquarantine Node',
      description: 'Lifts an active soft quarantine on a node.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
      },
      annotations: MUTATING,
    },
    ({ realmId, nodeId }) =>
      api.delete(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/quarantine`,
        ctx,
      ),
  );

  // --- Policies, JIT grants & Active Defense (PR 3) -------------------------

  register(
    'list_jit_grants',
    ['jit-grants:read'],
    {
      title: 'List JIT Grants',
      description:
        'Lists temporary network L4 just-in-time access grants visible to this service account.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        status: z
          .enum(['pending', 'active', 'denied', 'revoked', 'expired'])
          .optional()
          .describe('Optional filter by grant status'),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, status }) =>
      api.get(`/realms/${encodeURIComponent(realmId)}/jit-grants`, ctx, {
        ...(status !== undefined ? { status } : {}),
      }),
  );

  if (caller.realmScope !== 'owned-nodes') {
    register(
      'list_policies',
      ['policies:read'],
      {
        title: 'List Realm Policies',
        description:
          'Lists replicated anchor/policy/1 entries in a realm. Compartment names are redacted unless the caller holds policies:write and operator access to the realm.',
        inputSchema: {
          realmId: UUID.describe('Realm UUID'),
          kind: z
            .enum([
              'rules',
              'rate-limit',
              'residency',
              'canary',
              'tarpit',
              'mirage',
              'freeze-egress',
              'redirect',
              'crypto-gate',
              'dns',
            ])
            .optional()
            .describe('Optional filter by policy kind'),
          status: z
            .enum(['active', 'paused', 'expired', 'deleted'])
            .optional()
            .describe('Optional filter by policy status'),
        },
        annotations: READ_ONLY,
      },
      ({ realmId, kind, status }) =>
        api.get(`/realms/${encodeURIComponent(realmId)}/policies`, ctx, {
          ...(kind !== undefined ? { kind } : {}),
          ...(status !== undefined ? { status } : {}),
        }),
    );

    const utf8Max256 = (s: string) => Buffer.byteLength(s, 'utf8') <= 256;
    const UTF8_256_MSG = 'must be at most 256 bytes of UTF-8';
    const REASON_256 = z
      .string()
      .trim()
      .min(1)
      .refine(utf8Max256, UTF8_256_MSG);
    const BANNER_256 = z.string().refine(utf8Max256, UTF8_256_MSG);
    const isValidPortRange = (portMin: number, portMax: number): boolean =>
      (portMin === 0 && portMax === 0) ||
      (portMin >= 1 && portMax >= portMin && portMax <= 65_535);
    const DEFENSE_TTL = z
      .number()
      .int()
      .min(1)
      .max(60)
      .default(30)
      .describe(
        'Required TTL in minutes (1-60, default 30); automatically expires on its own',
      );

    register(
      'tarpit_node',
      ['policies:write'],
      {
        title: 'Tarpit Node',
        description:
          'Publishes a TTL-bounded TCP tarpit policy on a node to slow down suspect traffic.',
        inputSchema: {
          realmId: UUID.describe('Realm UUID'),
          nodeId: UUID.describe('Target node UUID'),
          dstPrefix: CIDR_PREFIX.optional().describe(
            'Optional destination CIDR prefix',
          ),
          portMin: z.number().int().min(0).max(65_535).default(0),
          portMax: z.number().int().min(0).max(65_535).default(0),
          windowSize: z.number().int().min(0).max(64).default(16),
          trickleIntervalMs: z.number().int().min(0).max(60_000).default(0),
          banner: BANNER_256.default(''),
          durationMinutes: DEFENSE_TTL,
        },
        annotations: MUTATING,
      },
      ({
        realmId,
        nodeId,
        dstPrefix,
        portMin,
        portMax,
        windowSize,
        trickleIntervalMs,
        banner,
        durationMinutes,
      }) => {
        if (!isValidPortRange(portMin, portMax)) {
          return Promise.reject(
            new Error(
              'portMin/portMax must be 0..0 or 1..65535 with portMax >= portMin',
            ),
          );
        }
        if (banner.length > 0) {
          if (trickleIntervalMs < 100 || trickleIntervalMs > 60_000) {
            return Promise.reject(
              new Error(
                'trickleIntervalMs must be 100..60000 when banner is non-empty',
              ),
            );
          }
        } else if (trickleIntervalMs !== 0) {
          return Promise.reject(
            new Error('trickleIntervalMs must be 0 when banner is empty'),
          );
        }
        return api.post(
          `/realms/${encodeURIComponent(realmId)}/policies`,
          ctx,
          {
            kind: 'tarpit',
            name: `MCP tarpit ${nodeId.slice(0, 8)}`,
            targetNodeId: nodeId,
            notAfter: new Date(
              Date.now() + durationMinutes * 60_000,
            ).toISOString(),
            spec: {
              id: `mcp-tp-${nodeId.slice(0, 8)}`,
              ...(dstPrefix !== undefined ? { dstPrefix } : {}),
              portMin,
              portMax,
              windowSize,
              trickleIntervalMs,
              banner,
            },
          },
        );
      },
    );

    register(
      'mirage_node',
      ['policies:write'],
      {
        title: 'Mirage Node',
        description:
          'Publishes a TTL-bounded mirage deception policy on a node advertising fake ports/prefixes.',
        inputSchema: {
          realmId: UUID.describe('Realm UUID'),
          nodeId: UUID.describe('Target node UUID'),
          prefixes: z
            .array(CIDR_PREFIX)
            .min(1)
            .max(16)
            .refine(
              (items) => new Set(items).size === items.length,
              'prefixes must be unique',
            ),
          ports: z
            .array(z.number().int().min(1).max(65_535))
            .max(64)
            .refine(
              (items) => new Set(items).size === items.length,
              'ports must be unique',
            )
            .default([]),
          banners: z
            .array(
              BANNER_256.refine(
                (s) => s.length > 0,
                'banner must not be empty',
              ),
            )
            .max(16)
            .default([]),
          durationMinutes: DEFENSE_TTL,
        },
        annotations: MUTATING,
      },
      ({ realmId, nodeId, prefixes, ports, banners, durationMinutes }) =>
        api.post(`/realms/${encodeURIComponent(realmId)}/policies`, ctx, {
          kind: 'mirage',
          name: `MCP mirage ${nodeId.slice(0, 8)}`,
          targetNodeId: nodeId,
          notAfter: new Date(
            Date.now() + durationMinutes * 60_000,
          ).toISOString(),
          spec: {
            id: `mcp-mg-${nodeId.slice(0, 8)}`,
            prefixes,
            ports,
            banners,
          },
        }),
    );

    register(
      'freeze_node_egress',
      ['policies:write'],
      {
        title: 'Freeze Node Egress',
        description:
          'Publishes a TTL-bounded egress freeze policy on a node to halt suspected exfiltration while keeping control sync alive.',
        inputSchema: {
          realmId: UUID.describe('Realm UUID'),
          nodeId: UUID.describe('Target node UUID'),
          reason: REASON_256.describe('Audit reason for freezing egress'),
          sendIcmp: z.boolean().default(false),
          allowPrefixes: z
            .array(CIDR_PREFIX)
            .max(64)
            .refine(
              (items) => new Set(items).size === items.length,
              'allowPrefixes must be unique',
            )
            .default([]),
          durationMinutes: DEFENSE_TTL,
        },
        annotations: MUTATING,
      },
      ({ realmId, nodeId, reason, sendIcmp, allowPrefixes, durationMinutes }) =>
        api.post(`/realms/${encodeURIComponent(realmId)}/policies`, ctx, {
          kind: 'freeze-egress',
          name: `MCP freeze egress ${nodeId.slice(0, 8)}`,
          targetNodeId: nodeId,
          notAfter: new Date(
            Date.now() + durationMinutes * 60_000,
          ).toISOString(),
          spec: {
            id: `mcp-fe-${nodeId.slice(0, 8)}`,
            reason,
            sendIcmp,
            allowPrefixes,
          },
        }),
    );

    register(
      'revoke_jit_grant',
      ['jit-grants:write'],
      {
        title: 'Revoke JIT Grant',
        description:
          'Revokes an active network L4 JIT grant and requests termination of active flows carrying its grant ID.',
        inputSchema: {
          realmId: UUID.describe('Realm UUID'),
          grantRowId: UUID.describe('JIT grant row UUID'),
          reason: z.string().trim().refine(utf8Max256, UTF8_256_MSG).optional(),
        },
        annotations: DESTRUCTIVE,
      },
      ({ realmId, grantRowId, reason }) =>
        api.post(
          `/realms/${encodeURIComponent(realmId)}/jit-grants/${encodeURIComponent(grantRowId)}/revoke`,
          ctx,
          reason !== undefined ? { reason } : {},
        ),
    );

    // Redirecting traffic to a honeypot requires BOTH policies:write AND node-control:write.
    if (
      hasPermission(caller.scopes, 'policies:write') &&
      hasPermission(caller.scopes, 'node-control:write')
    ) {
      register(
        'redirect_node_to_honeypot',
        ['policies:write'],
        {
          title: 'Redirect Node To Honeypot',
          description:
            'Publishes a TTL-bounded honeypot redirect policy on a node (requires both policies:write and node-control:write).',
          inputSchema: {
            realmId: UUID.describe('Realm UUID'),
            nodeId: UUID.describe('Suspect source/target node UUID'),
            honeypotNodeId: UUID.describe(
              'Active honeypot node UUID (must differ from nodeId)',
            ),
            dstPrefix: CIDR_PREFIX.optional(),
            proto: z
              .number()
              .int()
              .refine(
                (p) => p === 0 || p === 6 || p === 17,
                'proto must be 0, 6, or 17',
              )
              .default(6),
            portMin: z.number().int().min(0).max(65_535).default(0),
            portMax: z.number().int().min(0).max(65_535).default(0),
            honeypotPort: z
              .number()
              .int()
              .min(0)
              .max(65_535)
              .default(2222)
              .describe('0 preserves original destination port'),
            durationMinutes: DEFENSE_TTL,
          },
          annotations: DESTRUCTIVE,
        },
        ({
          realmId,
          nodeId,
          honeypotNodeId,
          dstPrefix,
          proto,
          portMin,
          portMax,
          honeypotPort,
          durationMinutes,
        }) => {
          if (honeypotNodeId.toLowerCase() === nodeId.toLowerCase()) {
            return Promise.reject(
              new Error('honeypotNodeId must differ from nodeId'),
            );
          }
          if (!isValidPortRange(portMin, portMax)) {
            return Promise.reject(
              new Error(
                'portMin/portMax must be 0..0 or 1..65535 with portMax >= portMin',
              ),
            );
          }
          return api.post(
            `/realms/${encodeURIComponent(realmId)}/policies`,
            ctx,
            {
              kind: 'redirect',
              name: `MCP redirect ${nodeId.slice(0, 8)}`,
              targetNodeId: nodeId,
              notAfter: new Date(
                Date.now() + durationMinutes * 60_000,
              ).toISOString(),
              spec: {
                id: `mcp-rd-${nodeId.slice(0, 8)}`,
                honeypotNodeId,
                honeypotPort,
                ...(dstPrefix !== undefined ? { dstPrefix } : {}),
                proto,
                portMin,
                portMax,
              },
            },
          );
        },
      );
    }
  }

  register(
    'kill_node_flows',
    ['node-control:write'],
    {
      title: 'Kill Node Flows',
      description:
        'Sends an OrderKillFlows incident-response order to sever active flows matching optional peer, protocol, destination port, or JIT grant ID filters.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
        peer: ANCHOR_ID.optional().describe('Optional peer Anchor ID filter'),
        proto: z
          .number()
          .int()
          .min(0)
          .max(255)
          .optional()
          .describe('Optional IP protocol number filter (0-255)'),
        dstPort: z
          .number()
          .int()
          .min(0)
          .max(65535)
          .optional()
          .describe('Optional destination port filter (0-65535)'),
        grantId: z
          .string()
          .regex(
            /^[\x21-\x7e]*$/,
            'must contain only printable ASCII characters',
          )
          .refine(
            (s) => Buffer.byteLength(s, 'utf8') <= 64,
            'must be at most 64 bytes of UTF-8',
          )
          .optional()
          .describe('Optional revoked JIT grant ID filter'),
      },
      annotations: DESTRUCTIVE,
    },
    ({ realmId, nodeId, peer, proto, dstPort, grantId }) =>
      api.post(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/kill-flows`,
        ctx,
        {
          ...(peer !== undefined ? { peer } : {}),
          ...(proto !== undefined ? { proto } : {}),
          ...(dstPort !== undefined ? { dstPort } : {}),
          ...(grantId !== undefined ? { grantId } : {}),
        },
      ),
  );

  register(
    'rekey_node',
    ['node-control:write'],
    {
      title: 'Rekey Node',
      description:
        'Sends an OrderRekey incident-response order to rotate ML-KEM session keys for one peer or all active sessions and the local KEM epoch.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
        peer: ANCHOR_ID.optional().describe(
          'Optional peer Anchor ID; omit to rotate all sessions and local KEM epoch',
        ),
      },
      annotations: MUTATING,
    },
    ({ realmId, nodeId, peer }) =>
      api.post(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/rekey`,
        ctx,
        {
          ...(peer !== undefined ? { peer } : {}),
        },
      ),
  );

  register(
    'get_realm_compartments',
    ['node-control:write'],
    {
      title: 'Get Realm Compartments',
      description:
        'Returns the compartment taint assignments for every active node in a realm.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
      },
      annotations: READ_ONLY,
    },
    ({ realmId }) =>
      api.get(`/realms/${encodeURIComponent(realmId)}/compartments`, ctx),
  );

  register(
    'get_node_taints',
    ['node-control:write'],
    {
      title: 'Get Node Taints',
      description:
        'Returns commissioned and moved compartment taint labels for a node.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, nodeId }) =>
      api.get(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/taints`,
        ctx,
      ),
  );

  register(
    'set_node_taints',
    ['node-control:write'],
    {
      title: 'Set Node Taints',
      description:
        'Moves a node to a new set of compartment taint labels over the overlay.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
        taints: z
          .array(z.string().min(1).max(64))
          .max(32)
          .describe(
            'Replacement compartment taint labels (empty for shared compartment)',
          ),
      },
      annotations: MUTATING,
    },
    ({ realmId, nodeId, taints }) =>
      api.put(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/taints`,
        ctx,
        { taints },
      ),
  );

  register(
    'get_node_subnets',
    ['nodes:write', 'node-control:write'],
    {
      title: 'Get Node Served Subnets',
      description: 'Queries the subnets currently served by a node.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, nodeId }) =>
      api.get(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/subnets`,
        ctx,
      ),
  );

  register(
    'set_node_subnets',
    ['nodes:write', 'node-control:write'],
    {
      title: 'Set Node Served Subnets',
      description: 'Updates the subnets served by a node.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
        subnets: z
          .array(z.string().min(1).max(128))
          .max(64)
          .describe('CIDR subnets served by the node'),
      },
      annotations: MUTATING,
    },
    ({ realmId, nodeId, subnets }) =>
      api.put(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/subnets`,
        ctx,
        { subnets },
      ),
  );

  // --- Observability, telemetry & flows -------------------------------------

  register(
    'get_realm_telemetry',
    ['telemetry:read'],
    {
      title: 'Get Realm Telemetry Summary',
      description:
        'Returns current per-node health and telemetry overview for a realm.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
      },
      annotations: READ_ONLY,
    },
    ({ realmId }) =>
      api.get(`/realms/${encodeURIComponent(realmId)}/telemetry`, ctx),
  );

  register(
    'get_node_telemetry',
    ['telemetry:read'],
    {
      title: 'Get Node Telemetry',
      description: 'Returns latest telemetry metrics for a single node.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, nodeId }) =>
      api.get(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/telemetry`,
        ctx,
      ),
  );

  register(
    'get_node_in_band',
    ['telemetry:read'],
    {
      title: 'Get Node Live In-Band Status',
      description:
        'Returns the latest live in-band overlay poll answer from a node.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, nodeId }) =>
      api.get(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/in-band`,
        ctx,
      ),
  );

  register(
    'get_node_metrics',
    ['telemetry:read'],
    {
      title: 'Get Node Metric Series',
      description:
        'Returns historical OTLP/Prometheus metric time series for a node.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Node UUID'),
        range: METRIC_RANGE.optional().describe(
          'Time range: 1h, 6h, 24h, or 7d',
        ),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, nodeId, range }) =>
      api.get(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/metrics`,
        ctx,
        { range },
      ),
  );

  if (caller.realmScope !== 'owned-nodes') {
    register(
      'get_realm_flows',
      ['telemetry:read'],
      {
        title: 'Get Realm Network Flows',
        description:
          'Returns observed network flows across a realm (destinations, protocols, TLS/PQC posture, bytes, and counts) for cybersecurity, traffic, and anomaly analysis.',
        inputSchema: {
          realmId: UUID.describe('Realm UUID'),
          window: FLOW_WINDOW.optional().describe(
            'Optional lookback window: 15m, 1h, or 24h',
          ),
          top: z.number().int().min(1).max(500).optional(),
        },
        annotations: READ_ONLY,
      },
      ({ realmId, window, top }) =>
        api.get(`/realms/${encodeURIComponent(realmId)}/flows`, ctx, {
          window,
          top,
        }),
    );

    register(
      'get_node_flows',
      ['telemetry:read'],
      {
        title: 'Get Node Network Flows',
        description:
          'Returns observed network flows for a specific node inside a realm.',
        inputSchema: {
          realmId: UUID.describe('Realm UUID'),
          nodeId: UUID.describe('Node UUID'),
          window: FLOW_WINDOW.optional().describe(
            'Optional lookback window: 15m, 1h, or 24h',
          ),
        },
        annotations: READ_ONLY,
      },
      ({ realmId, nodeId, window }) =>
        api.get(
          `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/flows`,
          ctx,
          { window },
        ),
    );

    if (
      hasAnyScope(caller, 'telemetry:read') &&
      hasAnyScope(caller, 'flow-records:read')
    ) {
      const canCbom = hasAnyScope(caller, 'inventory:read');
      register(
        'snapshot_node',
        ['telemetry:read'],
        {
          title: 'Collect Node Forensic Snapshot',
          description:
            'Pulls an ephemeral live flow snapshot directly from a node over standing telemetry (works even when console control is off; CBOM requires inventory:read; anchor caps entries at 1024).',
          inputSchema: {
            realmId: UUID.describe('Realm UUID'),
            nodeId: UUID.describe('Node UUID'),
            ...(canCbom
              ? {
                  includeCbom: z
                    .boolean()
                    .optional()
                    .describe('Include CycloneDX CBOM payload in the snapshot'),
                }
              : {}),
            maxEntries: z
              .number()
              .int()
              .min(0)
              .max(65535)
              .optional()
              .describe(
                'Maximum number of flow entries to return (0-65535; capped at 1024 by anchor)',
              ),
          },
          annotations: READ_ONLY,
        },
        async ({ realmId, nodeId, includeCbom, maxEntries }) =>
          markSnapshot(
            await api.post(
              `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}/snapshot`,
              ctx,
              {
                ...(canCbom && includeCbom !== undefined
                  ? { includeCbom }
                  : {}),
                ...(maxEntries !== undefined ? { maxEntries } : {}),
              },
            ),
          ),
      );
    }
  }

  register(
    'get_realm_telemetry_series',
    ['telemetry:read'],
    {
      title: 'Get Realm Telemetry Series',
      description: 'Returns aggregated realm telemetry time series.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        range: METRIC_RANGE.optional().describe(
          'Time range: 1h, 6h, 24h, or 7d',
        ),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, range }) =>
      api.get(`/realms/${encodeURIComponent(realmId)}/telemetry/series`, ctx, {
        range,
      }),
  );

  if (caller.realmScope !== 'owned-nodes') {
    register(
      'get_realm_renewals',
      ['telemetry:read', 'audit-logs:read'],
      {
        title: 'Get Realm Credential Renewals',
        description:
          'Returns recent credential renewal summary and refusal counts for a realm.',
        inputSchema: {
          realmId: UUID.describe('Realm UUID'),
        },
        annotations: READ_ONLY,
      },
      ({ realmId }) =>
        api.get(`/realms/${encodeURIComponent(realmId)}/renewals`, ctx),
    );

    register(
      'get_realm_renewal_history',
      ['telemetry:read', 'audit-logs:read'],
      {
        title: 'Get Realm Renewal History',
        description:
          'Returns paginated credential renewal history for a realm.',
        inputSchema: {
          realmId: UUID.describe('Realm UUID'),
          from: z.string().optional().describe('ISO-8601 start timestamp'),
          to: z.string().optional().describe('ISO-8601 end timestamp'),
          nodeId: UUID.optional().describe('Optional filter by node UUID'),
          limit: z.number().int().min(1).max(200).optional(),
          cursor: z.string().optional(),
        },
        annotations: READ_ONLY,
      },
      ({ realmId, from, to, nodeId, limit, cursor }) =>
        api.get(
          `/realms/${encodeURIComponent(realmId)}/renewals/history`,
          ctx,
          {
            from,
            to,
            node: nodeId,
            limit,
            cursor,
          },
        ),
    );
  }

  // --- Post-quantum inventory & CBOM ----------------------------------------

  // An agent (`inventory:write`) reads every name a remote party chose marked as
  // data, as the flow tools give it; other clients read the answers unchanged.
  const forAgent = hasAnyScope(caller, 'inventory:write')
    ? async (read: Promise<unknown>) => markInventory(await read)
    : (read: Promise<unknown>) => read;

  register(
    'get_realm_inventory',
    ['inventory:read'],
    {
      title: 'Get Realm PQC Inventory',
      description:
        'Returns observed cryptographic services and post-quantum readiness in a realm.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        window: INVENTORY_WINDOW.optional(),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, window }) =>
      forAgent(
        api.get(`/realms/${encodeURIComponent(realmId)}/inventory`, ctx, {
          window,
        }),
      ),
  );

  register(
    'get_realm_inventory_machines',
    ['inventory:read'],
    {
      title: 'Get Realm Inventory Machines',
      description:
        'Returns per-machine cryptographic inventory summary for a realm.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        window: INVENTORY_WINDOW.optional(),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, window }) =>
      api.get(
        `/realms/${encodeURIComponent(realmId)}/inventory/machines`,
        ctx,
        { window },
      ),
  );

  register(
    'get_realm_migration_plan',
    ['inventory:read'],
    {
      title: 'Get Realm PQC Migration Plan',
      description:
        'Returns prioritized post-quantum migration plan steps for a realm.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        window: INVENTORY_WINDOW.optional(),
        source: z
          .enum(['interfaces', 'overlay', 'all'])
          .optional()
          .describe(
            'Whose traffic: the hosts’ own (`interfaces`, the default), the overlay’s, or `all`, the plan Discover shows',
          ),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, window, source }) =>
      forAgent(
        api.get(`/realms/${encodeURIComponent(realmId)}/inventory/plan`, ctx, {
          window,
          source,
        }),
      ),
  );

  register(
    'get_realm_inventory_service',
    ['inventory:read'],
    {
      title: 'Get Realm Inventory Service Detail',
      description:
        'Returns detailed cryptographic evidence for a specific observed service ID.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        serviceId: SAFE_SEGMENT.describe('Observed service ID'),
        window: INVENTORY_WINDOW.optional(),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, serviceId, window }) =>
      forAgent(
        api.get(
          `/realms/${encodeURIComponent(realmId)}/inventory/services/${encodeURIComponent(serviceId)}`,
          ctx,
          { window },
        ),
      ),
  );

  register(
    'get_realm_cbom',
    ['inventory:read'],
    {
      title: 'Get Realm CBOM',
      description:
        'Returns the CycloneDX 1.6 Cryptographic Bill of Materials (CBOM) for a realm.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        window: INVENTORY_WINDOW.optional(),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, window }) =>
      api.get(`/realms/${encodeURIComponent(realmId)}/inventory/cbom`, ctx, {
        window,
      }),
  );

  register(
    'get_realm_readiness_report',
    ['inventory:read'],
    {
      title: 'Get Realm PQC Readiness Report',
      description: 'Returns the PQC readiness report for a single realm.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        window: INVENTORY_WINDOW.optional(),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, window }) =>
      forAgent(
        api.get(
          `/realms/${encodeURIComponent(realmId)}/inventory/report`,
          ctx,
          { window },
        ),
      ),
  );

  if (caller.realmScope === 'all') {
    register(
      'get_all_realms_cbom',
      ['inventory:read'],
      {
        title: 'Get All-Realms CBOM',
        description:
          'Returns the combined CycloneDX 1.6 CBOM across all realms (requires realmScope=all).',
        inputSchema: {
          window: INVENTORY_WINDOW.optional(),
        },
        annotations: READ_ONLY,
      },
      ({ window }) => api.get('/inventory/cbom', ctx, { window }),
    );

    register(
      'get_all_realms_readiness_report',
      ['inventory:read'],
      {
        title: 'Get All-Realms PQC Readiness Report',
        description:
          'Returns the combined PQC readiness report across all realms (requires realmScope=all).',
        inputSchema: {
          window: INVENTORY_WINDOW.optional(),
        },
        annotations: READ_ONLY,
      },
      ({ window }) => forAgent(api.get('/inventory/report', ctx, { window })),
    );
  }

  // --- Audit & compliance ---------------------------------------------------

  register(
    'get_realm_control_events',
    ['node-control:read', 'audit-logs:read'],
    {
      title: 'Get Realm Control Events',
      description:
        'Returns paginated control-plane audit events (blocks, taint moves, subnet edits, node actions) for a realm.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        from: z.string().optional(),
        to: z.string().optional(),
        nodeId: UUID.optional(),
        limit: z.number().int().min(1).max(200).optional(),
        cursor: z.string().optional(),
      },
      annotations: READ_ONLY,
    },
    ({ realmId, from, to, nodeId, limit, cursor }) =>
      api.get(`/realms/${encodeURIComponent(realmId)}/control-events`, ctx, {
        from,
        to,
        node: nodeId,
        limit,
        cursor,
      }),
  );

  if (caller.realmScope === 'all') {
    register(
      'get_all_control_events',
      ['audit-logs:read'],
      {
        title: 'Get All Control Events',
        description:
          'Returns paginated control-plane audit events across all realms (requires realmScope=all).',
        inputSchema: {
          from: z.string().optional(),
          to: z.string().optional(),
          limit: z.number().int().min(1).max(200).optional(),
          cursor: z.string().optional(),
        },
        annotations: READ_ONLY,
      },
      ({ from, to, limit, cursor }) =>
        api.get('/control-events', ctx, { from, to, limit, cursor }),
    );

    register(
      'get_audit_catalogue',
      ['compliance:read'],
      {
        title: 'Get Compliance Check Catalogue',
        description:
          'Returns the automated compliance verification check catalogue for the active jurisdiction profile.',
        annotations: READ_ONLY,
      },
      () => api.get('/audit/catalogue', ctx),
    );

    register(
      'list_audit_tests',
      ['compliance:read'],
      {
        title: 'List Compliance Test Runs',
        description: 'Lists recent compliance verification runs.',
        annotations: READ_ONLY,
      },
      () => api.get('/audit/tests', ctx),
    );

    register(
      'get_audit_test',
      ['compliance:read'],
      {
        title: 'Get Compliance Test Detail',
        description:
          'Returns detailed findings for a compliance catalogue test by its slug ID (e.g. no-weak-transport).',
        inputSchema: {
          testId: SAFE_SEGMENT.describe(
            'Compliance test slug ID (from list_audit_tests)',
          ),
        },
        annotations: READ_ONLY,
      },
      ({ testId }) =>
        api.get(`/audit/tests/${encodeURIComponent(testId)}`, ctx),
    );

    register(
      'get_sign_ins',
      ['audit-logs:read'],
      {
        title: 'Get Sign-In Audit Log',
        description: 'Returns paginated Keycloak sign-in audit events.',
        inputSchema: {
          from: z.string().optional(),
          to: z.string().optional(),
          type: z.string().optional(),
          userId: UUID.optional(),
          limit: z.number().int().min(1).max(200).optional(),
          cursor: z.string().optional(),
        },
        annotations: READ_ONLY,
      },
      ({ from, to, type, userId, limit, cursor }) =>
        api.get('/audit/sign-ins', ctx, {
          from,
          to,
          type,
          user: userId,
          limit,
          cursor,
        }),
    );

    register(
      'get_keycloak_changes',
      ['audit-logs:read'],
      {
        title: 'Get Keycloak Admin Changes',
        description: 'Returns paginated Keycloak administrative change events.',
        inputSchema: {
          from: z.string().optional(),
          to: z.string().optional(),
          limit: z.number().int().min(1).max(200).optional(),
          cursor: z.string().optional(),
        },
        annotations: READ_ONLY,
      },
      ({ from, to, limit, cursor }) =>
        api.get('/audit/keycloak-changes', ctx, { from, to, limit, cursor }),
    );
    register(
      'run_compliance_tests',
      ['compliance:write'],
      {
        title: 'Run Compliance Tests',
        description:
          'Runs all automated Guardian compliance checks and returns the updated test results.',
        annotations: MUTATING,
      },
      () => api.post('/audit/tests/run', ctx),
    );
  }

  // --- PKI ------------------------------------------------------------------

  if (caller.realmScope === 'all') {
    register(
      'get_pki_toolkit',
      ['pki-authorities:read', 'pki-certificates:read'],
      {
        title: 'Get PKI Toolkit Status',
        description:
          'Returns Conflux PKI toolkit capabilities and supported post-quantum/classical algorithms.',
        annotations: READ_ONLY,
      },
      () => api.get('/pki/toolkit', ctx),
    );

    register(
      'list_pki_authorities',
      ['pki-authorities:read', 'pki-certificates:read'],
      {
        title: 'List PKI Authorities',
        description: 'Lists Guardian-managed certificate authorities.',
        annotations: READ_ONLY,
      },
      () => api.get('/pki/authorities', ctx),
    );

    register(
      'get_pki_authority',
      ['pki-authorities:read', 'pki-certificates:read'],
      {
        title: 'Get PKI Authority',
        description: 'Returns details for a single certificate authority.',
        inputSchema: {
          authorityId: UUID.describe('Authority UUID'),
        },
        annotations: READ_ONLY,
      },
      ({ authorityId }) =>
        api.get(`/pki/authorities/${encodeURIComponent(authorityId)}`, ctx),
    );

    register(
      'publish_pki_crl',
      ['pki-authorities:write'],
      {
        title: 'Publish Authority CRL',
        description:
          'Publishes fresh certificate revocation lists for a Guardian authority.',
        inputSchema: {
          authorityId: UUID.describe('Authority UUID'),
        },
        annotations: MUTATING,
      },
      ({ authorityId }) =>
        api.post(
          `/pki/authorities/${encodeURIComponent(authorityId)}/crl`,
          ctx,
        ),
    );

    register(
      'list_pki_certificates',
      ['pki-certificates:read'],
      {
        title: 'List PKI Certificates',
        description:
          'Lists issued X.509 certificates, optionally filtered by authorityId or status.',
        inputSchema: {
          authorityId: UUID.optional(),
          status: z.string().optional(),
        },
        annotations: READ_ONLY,
      },
      async ({ authorityId, status }) => {
        const list = await api.get<
          Array<{ authorityId?: string; status?: string }>
        >('/pki/certificates', ctx);
        if (!Array.isArray(list)) return list;
        return list.filter(
          (c) =>
            (!authorityId || c.authorityId === authorityId) &&
            (!status || c.status === status),
        );
      },
    );

    register(
      'get_pki_certificate',
      ['pki-certificates:read'],
      {
        title: 'Get PKI Certificate',
        description:
          'Returns metadata for a single certificate by hex serial (with or without colons).',
        inputSchema: {
          serial: CERT_SERIAL.describe('Certificate serial number'),
        },
        annotations: READ_ONLY,
      },
      ({ serial }) =>
        api.get(`/pki/certificates/${encodeURIComponent(serial)}`, ctx),
    );

    register(
      'list_pki_endpoints',
      ['endpoints:read'],
      {
        title: 'List Watched TLS Endpoints',
        description:
          'Lists TLS endpoints monitored by Guardian PKI and their latest probe results.',
        annotations: READ_ONLY,
      },
      () => api.get('/pki/endpoints', ctx),
    );

    register(
      'get_pki_events',
      ['audit-logs:read'],
      {
        title: 'Get PKI Audit Events',
        description:
          'Returns paginated PKI issuance, renewal, and revocation events.',
        inputSchema: {
          from: z.string().optional(),
          to: z.string().optional(),
          limit: z.number().int().min(1).max(200).optional(),
          cursor: z.string().optional(),
        },
        annotations: READ_ONLY,
      },
      ({ from, to, limit, cursor }) =>
        api.get('/pki/events', ctx, { from, to, limit, cursor }),
    );

    register(
      'inspect_pki_request',
      ['pki-certificates:write'],
      {
        title: 'Inspect PKCS#10 CSR',
        description:
          'Inspects a PEM-encoded PKCS#10 certificate signing request.',
        inputSchema: {
          request: z.string().min(64).max(65_536).describe('PEM-encoded CSR'),
        },
        annotations: READ_ONLY,
      },
      ({ request }) => api.post('/pki/requests', ctx, { request }),
    );

    register(
      'issue_pki_certificate',
      ['pki-certificates:write'],
      {
        title: 'Issue PKI Certificate',
        description:
          'Issues an X.509 certificate from a Guardian authority, either signing a PEM CSR (`request`) or generating a key with `algorithm` + `passphrase`.',
        inputSchema: {
          authorityId: UUID.describe('Issuing authority UUID'),
          profile: z
            .enum(['server', 'client', 'server+client'])
            .describe('Certificate extended key usage profile'),
          request: z.string().min(64).max(65_536).optional(),
          algorithm: z
            .enum([
              'ml-dsa-44',
              'ml-dsa-65',
              'ml-dsa-87',
              'ecdsa-p256',
              'ecdsa-p384',
              'ecdsa-p521',
              'rsa-2048',
              'rsa-3072',
              'rsa-4096',
              'ed25519',
            ])
            .optional(),
          passphrase: z.string().min(8).max(256).optional(),
          commonName: z.string().min(1).max(64).optional(),
          names: z.array(z.string()).max(32).optional(),
          days: z.number().int().min(1).max(825).optional(),
        },
        annotations: MUTATING,
      },
      (args) => api.post('/pki/certificates', ctx, args),
    );

    register(
      'renew_pki_certificate',
      ['pki-certificates:write'],
      {
        title: 'Renew PKI Certificate',
        description:
          'Renews an issued certificate by hex serial number (with or without colons).',
        inputSchema: {
          serial: CERT_SERIAL.describe('Certificate serial number'),
          passphrase: z.string().min(8).max(256).optional(),
          days: z.number().int().min(1).max(825).optional(),
        },
        annotations: MUTATING,
      },
      ({ serial, passphrase, days }) =>
        api.post(`/pki/certificates/${encodeURIComponent(serial)}/renew`, ctx, {
          ...(passphrase !== undefined ? { passphrase } : {}),
          ...(days !== undefined ? { days } : {}),
        }),
    );

    register(
      'revoke_pki_certificate',
      ['pki-authorities:write'],
      {
        title: 'Revoke PKI Certificate',
        description:
          'Revokes an issued certificate by hex serial number and publishes an updated CRL.',
        inputSchema: {
          serial: CERT_SERIAL.describe('Certificate serial number'),
          reason: z
            .enum([
              'unspecified',
              'keyCompromise',
              'affiliationChanged',
              'superseded',
              'cessationOfOperation',
            ])
            .describe('RFC 5280 revocation reason'),
        },
        annotations: DESTRUCTIVE,
      },
      ({ serial, reason }) =>
        api.post(
          `/pki/certificates/${encodeURIComponent(serial)}/revoke`,
          ctx,
          {
            reason,
          },
        ),
    );

    register(
      'watch_pki_endpoint',
      ['endpoints:write'],
      {
        title: 'Watch TLS Endpoint',
        description:
          'Adds a TLS host:port to Guardian PKI endpoint monitoring.',
        inputSchema: {
          host: z.string().min(1).max(253).describe('DNS name or IP address'),
          port: z.number().int().min(1).max(65_535).describe('TCP port'),
          serverName: z
            .string()
            .min(1)
            .max(253)
            .optional()
            .describe('Optional TLS SNI override'),
        },
        annotations: MUTATING,
      },
      ({ host, port, serverName }) =>
        api.post('/pki/endpoints', ctx, {
          host,
          port,
          ...(serverName !== undefined ? { serverName } : {}),
        }),
    );

    register(
      'probe_pki_endpoints',
      ['endpoints:write'],
      {
        title: 'Probe All Watched TLS Endpoints',
        description:
          'Triggers an immediate TLS probe across all watched endpoints.',
        annotations: MUTATING,
      },
      () => api.post('/pki/endpoints/probe', ctx),
    );

    register(
      'probe_pki_endpoint',
      ['endpoints:write'],
      {
        title: 'Probe Watched TLS Endpoint',
        description: 'Triggers an immediate TLS probe of one watched endpoint.',
        inputSchema: {
          endpointId: UUID.describe('Endpoint UUID'),
        },
        annotations: MUTATING,
      },
      ({ endpointId }) =>
        api.post(`/pki/endpoints/${encodeURIComponent(endpointId)}/probe`, ctx),
    );

    register(
      'remove_pki_endpoint',
      ['endpoints:write'],
      {
        title: 'Remove Watched TLS Endpoint',
        description: 'Removes a TLS endpoint from PKI monitoring.',
        inputSchema: {
          endpointId: UUID.describe('Endpoint UUID'),
        },
        annotations: DESTRUCTIVE,
      },
      ({ endpointId }) =>
        api.delete(`/pki/endpoints/${encodeURIComponent(endpointId)}`, ctx),
    );
  }

  // --- Data plane (anchor/data/1) -------------------------------------------
  // Host-local RPCs (CreateBucket, RotateBucketKey, ScrubDataNode) are
  // intentionally NOT exposed as MCP tools (operator CLI on the data node).
  const DATA_BUCKET = z
    .string()
    .min(1)
    .max(63)
    .regex(
      /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/,
      'must be lowercase ASCII letters, digits, hyphens, or dots starting and ending with a letter or digit',
    )
    .refine((v) => !v.includes('..'), 'must not contain ".."');

  const DATA_FREEZE_TTL = z
    .number()
    .int()
    .min(1)
    .max(60)
    .describe(
      'Mandatory TTL in minutes (1-60); automatically expires on its own',
    );

  register(
    'query_data_ops',
    ['data-audit:read'],
    {
      title: 'Query Data Operations Audit',
      description:
        'Queries observed PQC RAID data-node operations (anchor.data_op), refusals, corruption alerts, and canary hits.',
      inputSchema: {
        realmId: UUID.optional().describe('Optional realm UUID filter'),
        bucket: DATA_BUCKET.optional().describe('Optional bucket name filter'),
        op: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe(
            'Optional operation filter (e.g. GET, PUT, KEY_ROTATE, CANARY_HIT)',
          ),
        outcome: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe('Optional outcome filter (e.g. ok, refused, corrupt)'),
        nodeId: UUID.optional().describe('Optional data node UUID filter'),
        callerAnchorId: ANCHOR_ID.optional().describe(
          'Optional caller Anchor ID filter',
        ),
        from: z
          .string()
          .optional()
          .describe('Optional RFC 3339 start timestamp'),
        to: z.string().optional().describe('Optional RFC 3339 end timestamp'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe('Page size (1-200)'),
        cursor: z
          .string()
          .min(1)
          .max(256)
          .optional()
          .describe('Opaque pagination cursor'),
      },
      annotations: READ_ONLY,
    },
    async ({ realmId, ...filters }) => {
      const path = realmId
        ? `/realms/${encodeURIComponent(realmId)}/data/audit`
        : '/data/audit';
      const query: Record<string, string | number | boolean> = {};
      for (const [k, v] of Object.entries(filters)) {
        if (v !== undefined) query[k] = v;
      }
      return markDataOps(
        await api.get(
          path,
          ctx,
          Object.keys(query).length > 0 ? query : undefined,
        ),
      );
    },
  );

  register(
    'get_data_cluster_health',
    ['data-nodes:read'],
    {
      title: 'Get Data Cluster Health',
      description:
        'Returns PQC RAID data-node fleet health, zone distribution, Prometheus anchor_data_* totals, active freezes, and 24h event counts.',
      inputSchema: {
        realmId: UUID.optional().describe('Optional realm UUID filter'),
      },
      annotations: READ_ONLY,
    },
    ({ realmId }) =>
      api.get(
        realmId
          ? `/realms/${encodeURIComponent(realmId)}/data/cluster`
          : '/data/cluster',
        ctx,
      ),
  );

  register(
    'freeze_data_bucket',
    ['data-nodes:write'],
    {
      title: 'Freeze Data Bucket',
      description:
        'Publishes a TTL-bounded (1-60 min) PolicyDataFreeze entry against a bucket and/or suspect AnchorID. decoyBucket requires both data-nodes:write and node-control:write.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        bucket: DATA_BUCKET.optional().describe('Target bucket name'),
        suspect: ANCHOR_ID.optional().describe(
          'Optional suspect caller Anchor ID',
        ),
        reason: z
          .string()
          .trim()
          .min(1)
          .max(256)
          .refine(
            (s) => Buffer.byteLength(s, 'utf8') <= 256,
            'must be at most 256 UTF-8 bytes',
          )
          .optional()
          .describe('Optional audit reason (<= 256 UTF-8 bytes)'),
        decoyBucket: DATA_BUCKET.optional().describe(
          'Optional decoy bucket for transparent suspect read redirection (requires node-control:write)',
        ),
        durationMinutes: DATA_FREEZE_TTL,
      },
      annotations: DESTRUCTIVE,
    },
    ({ realmId, bucket, suspect, reason, decoyBucket, durationMinutes }) => {
      if (!bucket && !suspect) {
        return Promise.reject(
          new Error(
            'A data freeze must name a bucket, a suspect AnchorID, or both.',
          ),
        );
      }
      if (decoyBucket) {
        if (!hasPermission(caller.scopes, 'node-control:write')) {
          return Promise.reject(
            new Error(
              'decoyBucket redirect requires both data-nodes:write and node-control:write permissions.',
            ),
          );
        }
        if (!bucket || !suspect) {
          return Promise.reject(
            new Error('decoyBucket redirect requires both bucket and suspect.'),
          );
        }
        if (decoyBucket === bucket) {
          return Promise.reject(
            new Error('decoyBucket must differ from the target bucket.'),
          );
        }
      }
      const notAfter = new Date(
        Date.now() + durationMinutes * 60_000,
      ).toISOString();
      return api.post(
        `/realms/${encodeURIComponent(realmId)}/data/freezes`,
        ctx,
        {
          ...(bucket ? { bucket } : {}),
          ...(suspect ? { suspect } : {}),
          ...(reason ? { reason } : {}),
          ...(decoyBucket ? { decoyBucket } : {}),
          notAfter,
        },
      );
    },
  );

  register(
    'unfreeze_data_bucket',
    ['data-nodes:write'],
    {
      title: 'Unfreeze Data Bucket',
      description:
        'Removes an active PolicyDataFreeze entry by ID. Removing a freeze with decoyBucket requires both data-nodes:write and node-control:write.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        freezeId: UUID.describe('Data freeze policy row UUID'),
      },
      annotations: DESTRUCTIVE,
    },
    ({ realmId, freezeId }) =>
      api.delete(
        `/realms/${encodeURIComponent(realmId)}/data/freezes/${encodeURIComponent(freezeId)}`,
        ctx,
      ),
  );

  // --- data node storage settings & S3 explorer -----------------------------

  const S3_TEXT_MAX_BYTES = 262_144;
  const S3_STREAM_HINT =
    'Use the Guardian streaming HTTP endpoint or the Console for objects larger than 256 KiB (262144 bytes) or binary payloads.';
  const S3_SESSION_ID = z
    .string()
    .regex(/^[A-Za-z0-9_-]{4,128}$/, 'must be a valid S3 session ID');
  const DATA_KEY = z
    .string()
    .min(1)
    .max(1024)
    .refine(
      (k) => Buffer.byteLength(k, 'utf8') <= 1024,
      'must be at most 1024 UTF-8 bytes',
    )
    .refine((k) => !k.startsWith('/'), 'must not start with "/"')
    .refine(
      // eslint-disable-next-line no-control-regex
      (k) => !/[\x00-\x1f\x7f]/.test(k),
      'must not contain control characters',
    )
    .refine(
      (k) => !k.split('/').includes('..'),
      'must not contain ".." path segments',
    );
  const DATA_MAX_SIZE = z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(
      /^[1-9]\d*\s*(?:|B|KB|MB|GB|TB|PB|KiB|MiB|GiB|TiB|PiB)$/i,
      'must be a positive integer with optional unit (B, KB, MB, GB, TB, PB, KiB, MiB, GiB, TiB, or PiB)',
    );
  const wrapUntrusted = (v: unknown) =>
    v === null || v === undefined ? v : { untrusted: v };
  const s3BasePath = (realmId: string, sessionId: string) =>
    `/realms/${encodeURIComponent(realmId)}/data/s3/sessions/${encodeURIComponent(sessionId)}`;

  register(
    'update_data_node_storage',
    ['nodes:write'],
    {
      title: 'Update Data Node Storage Settings',
      description:
        'Updates a data node’s optional storage zone label, S3 endpoint hint, and/or local storage quota hint (dataMaxSize). Pass null to clear a field.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Data node UUID'),
        dataZone: z.string().trim().max(64).nullable().optional(),
        dataS3Endpoint: z.string().trim().max(255).nullable().optional(),
        dataMaxSize: DATA_MAX_SIZE.nullable().optional(),
      },
      annotations: MUTATING,
    },
    ({ realmId, nodeId, dataZone, dataS3Endpoint, dataMaxSize }) => {
      const body: Record<string, unknown> = {};
      if (dataZone !== undefined) body.dataZone = dataZone;
      if (dataS3Endpoint !== undefined) body.dataS3Endpoint = dataS3Endpoint;
      if (dataMaxSize !== undefined) body.dataMaxSize = dataMaxSize;
      return api.patch(
        `/realms/${encodeURIComponent(realmId)}/nodes/${encodeURIComponent(nodeId)}`,
        ctx,
        body,
      );
    },
  );

  register(
    'open_data_s3_session',
    ['data-nodes:read'],
    {
      title: 'Open Data S3 Session',
      description:
        'Opens an on-demand userspace anchord S3 bridge session to a data node. Using saved credentials requires data-nodes:read; supplying accessKeyId, secretAccessKey, save: true, or taints requires data-nodes:write.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        nodeId: UUID.describe('Data node UUID'),
        accessKeyId: z.string().min(4).max(128).optional(),
        secretAccessKey: z.string().min(16).max(256).optional(),
        save: z.boolean().optional(),
        taints: z.array(z.string().min(1).max(64)).max(16).optional(),
      },
      annotations: MUTATING,
    },
    ({ realmId, nodeId, accessKeyId, secretAccessKey, save, taints }) => {
      const needsWrite =
        save === true ||
        accessKeyId !== undefined ||
        secretAccessKey !== undefined ||
        taints !== undefined;
      if (needsWrite && !hasPermission(caller.scopes, 'data-nodes:write')) {
        return Promise.reject(
          new Error(
            'Supplying ephemeral S3 credentials, save: true, or custom taints requires data-nodes:write permission.',
          ),
        );
      }
      return api.post(
        `/realms/${encodeURIComponent(realmId)}/data/s3/sessions`,
        ctx,
        {
          nodeId,
          ...(accessKeyId !== undefined ? { accessKeyId } : {}),
          ...(secretAccessKey !== undefined ? { secretAccessKey } : {}),
          ...(save !== undefined ? { save } : {}),
          ...(taints !== undefined ? { taints } : {}),
        },
      );
    },
  );

  register(
    'close_data_s3_session',
    ['data-nodes:read'],
    {
      title: 'Close Data S3 Session',
      description:
        'Closes an open S3 bridge session, zeroes its secret buffer, and tears down its loopback anchord forwarder.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        sessionId: S3_SESSION_ID.describe('Active S3 session ID'),
      },
      annotations: MUTATING,
    },
    ({ realmId, sessionId }) => api.delete(s3BasePath(realmId, sessionId), ctx),
  );

  register(
    'list_data_s3_buckets',
    ['data-nodes:read'],
    {
      title: 'List Data S3 Buckets',
      description:
        'Lists buckets on the target data node’s S3 gateway via an open bridge session. Bucket names are wrapped as untrusted data.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        sessionId: S3_SESSION_ID.describe('Active S3 session ID'),
      },
      annotations: READ_ONLY,
    },
    async ({ realmId, sessionId }) => {
      const rows = await api.get<Array<Record<string, unknown>>>(
        `${s3BasePath(realmId, sessionId)}/buckets`,
        ctx,
      );
      return {
        notice: NOTICE,
        buckets: (Array.isArray(rows) ? rows : []).map((b) => ({
          name: wrapUntrusted(b.name),
          creationDate: wrapUntrusted(b.creationDate ?? null),
          registered: Boolean(b.registered),
          bucketId: typeof b.bucketId === 'string' ? b.bucketId : null,
        })),
      };
    },
  );

  register(
    'create_data_s3_bucket',
    ['data-nodes:write'],
    {
      title: 'Create Data S3 Bucket',
      description: 'Creates a bucket on the target data node’s S3 gateway.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        sessionId: S3_SESSION_ID.describe('Active S3 session ID'),
        name: DATA_BUCKET.describe('Bucket name'),
      },
      annotations: MUTATING,
    },
    ({ realmId, sessionId, name }) =>
      api.post(`${s3BasePath(realmId, sessionId)}/buckets`, ctx, { name }),
  );

  register(
    'delete_data_s3_bucket',
    ['data-nodes:write'],
    {
      title: 'Delete Data S3 Bucket',
      description:
        'Deletes an empty bucket on the target data node’s S3 gateway.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        sessionId: S3_SESSION_ID.describe('Active S3 session ID'),
        bucket: DATA_BUCKET.describe('Bucket name'),
      },
      annotations: DESTRUCTIVE,
    },
    ({ realmId, sessionId, bucket }) =>
      api.delete(
        `${s3BasePath(realmId, sessionId)}/buckets/${encodeURIComponent(bucket)}`,
        ctx,
      ),
  );

  register(
    'list_data_s3_objects',
    ['data-nodes:read'],
    {
      title: 'List Data S3 Objects',
      description:
        'Lists objects and common prefixes in a bucket via ListObjectsV2. Remote keys, ETags, and prefixes are wrapped as untrusted data.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        sessionId: S3_SESSION_ID.describe('Active S3 session ID'),
        bucket: DATA_BUCKET.describe('Bucket name'),
        prefix: z.string().max(1024).optional(),
        delimiter: z.string().max(16).optional(),
        maxKeys: z.number().int().min(1).max(1000).optional(),
        continuationToken: z.string().max(1024).optional(),
      },
      annotations: READ_ONLY,
    },
    async ({
      realmId,
      sessionId,
      bucket,
      prefix,
      delimiter,
      maxKeys,
      continuationToken,
    }) => {
      const res = await api.get<{
        name?: unknown;
        prefix?: unknown;
        delimiter?: unknown;
        keyCount?: number;
        maxKeys?: number;
        isTruncated?: boolean;
        nextContinuationToken?: unknown;
        commonPrefixes?: unknown[];
        contents?: Array<Record<string, unknown>>;
      }>(
        `${s3BasePath(realmId, sessionId)}/buckets/${encodeURIComponent(bucket)}/objects`,
        ctx,
        { prefix, delimiter, maxKeys, continuationToken },
      );
      return {
        notice: NOTICE,
        name: wrapUntrusted(res.name),
        prefix: wrapUntrusted(res.prefix),
        delimiter: wrapUntrusted(res.delimiter ?? null),
        keyCount: typeof res.keyCount === 'number' ? res.keyCount : 0,
        maxKeys: typeof res.maxKeys === 'number' ? res.maxKeys : 0,
        isTruncated: Boolean(res.isTruncated),
        nextContinuationToken: wrapUntrusted(res.nextContinuationToken ?? null),
        commonPrefixes: (res.commonPrefixes ?? []).map(wrapUntrusted),
        contents: (res.contents ?? []).map((obj) => ({
          key: wrapUntrusted(obj.key),
          etag: wrapUntrusted(obj.etag ?? null),
          lastModified: wrapUntrusted(obj.lastModified ?? null),
          size: typeof obj.size === 'number' ? obj.size : 0,
          storageClass: wrapUntrusted(obj.storageClass ?? null),
        })),
      };
    },
  );

  register(
    'head_data_s3_object',
    ['data-nodes:read'],
    {
      title: 'Head Data S3 Object',
      description:
        'Reads object metadata (size, content type, ETag, x-amz-meta-*). Remote strings are wrapped as untrusted data.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        sessionId: S3_SESSION_ID.describe('Active S3 session ID'),
        bucket: DATA_BUCKET.describe('Bucket name'),
        key: DATA_KEY.describe('Object key'),
      },
      annotations: READ_ONLY,
    },
    async ({ realmId, sessionId, bucket, key }) => {
      const res = await api.get<Record<string, unknown>>(
        `${s3BasePath(realmId, sessionId)}/buckets/${encodeURIComponent(bucket)}/object/head`,
        ctx,
        { key },
      );
      const rawMeta =
        res.userMeta && typeof res.userMeta === 'object'
          ? (res.userMeta as Record<string, unknown>)
          : {};
      return {
        notice: NOTICE,
        bucket: typeof res.bucket === 'string' ? res.bucket : bucket,
        key: wrapUntrusted(res.key),
        contentType: wrapUntrusted(res.contentType ?? null),
        contentLength:
          typeof res.contentLength === 'number' ? res.contentLength : 0,
        etag: wrapUntrusted(res.etag ?? null),
        lastModified: wrapUntrusted(res.lastModified ?? null),
        userMeta: Object.entries(rawMeta).map(([mk, mv]) => ({
          key: wrapUntrusted(mk),
          value: wrapUntrusted(mv),
        })),
      };
    },
  );

  register(
    'get_data_s3_object_text',
    ['data-nodes:read'],
    {
      title: 'Get Data S3 Object Text',
      description:
        'Reads a small UTF-8 text object (strictly capped at 256 KiB / 262144 bytes). Larger or binary objects are refused with instructions to use the streaming HTTP/Console endpoint.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        sessionId: S3_SESSION_ID.describe('Active S3 session ID'),
        bucket: DATA_BUCKET.describe('Bucket name'),
        key: DATA_KEY.describe('Object key'),
      },
      annotations: READ_ONLY,
    },
    async ({ realmId, sessionId, bucket, key }) => {
      const base = `${s3BasePath(realmId, sessionId)}/buckets/${encodeURIComponent(bucket)}/object`;
      const head = await api.get<{
        contentLength?: number;
        contentType?: string;
        etag?: string | null;
      }>(`${base}/head`, ctx, { key });
      if (
        typeof head.contentLength === 'number' &&
        head.contentLength > S3_TEXT_MAX_BYTES
      ) {
        throw new Error(
          `Object is ${head.contentLength} bytes, exceeding the ${S3_TEXT_MAX_BYTES}-byte (256 KiB) MCP limit. ${S3_STREAM_HINT}`,
        );
      }
      const data = await api.getText(base, ctx, {
        query: { key },
        maxBytes: S3_TEXT_MAX_BYTES,
      });
      return {
        notice: NOTICE,
        bucket,
        key: wrapUntrusted(key),
        etag: wrapUntrusted(head.etag ?? null),
        contentType: wrapUntrusted(data.contentType),
        bytes: data.bytes,
        content: wrapUntrusted(data.text),
      };
    },
  );

  register(
    'put_data_s3_object_text',
    ['data-nodes:write'],
    {
      title: 'Put Data S3 Object Text',
      description:
        'Uploads a small UTF-8 text object (strictly capped at 256 KiB / 262144 bytes). Larger or binary objects must use the streaming HTTP/Console endpoint.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        sessionId: S3_SESSION_ID.describe('Active S3 session ID'),
        bucket: DATA_BUCKET.describe('Bucket name'),
        key: DATA_KEY.describe('Object key'),
        content: z.string().describe('UTF-8 text content (<= 262144 bytes)'),
        contentType: z.string().trim().min(1).max(128).optional(),
      },
      annotations: MUTATING,
    },
    async ({ realmId, sessionId, bucket, key, content, contentType }) => {
      const byteLen = Buffer.byteLength(content, 'utf8');
      if (byteLen > S3_TEXT_MAX_BYTES) {
        throw new Error(
          `Content is ${byteLen} bytes, exceeding the ${S3_TEXT_MAX_BYTES}-byte (256 KiB) MCP limit. ${S3_STREAM_HINT}`,
        );
      }
      const res = await api.putText<Record<string, unknown>>(
        `${s3BasePath(realmId, sessionId)}/buckets/${encodeURIComponent(bucket)}/object`,
        ctx,
        content,
        {
          query: { key },
          contentType: contentType ?? 'text/plain; charset=utf-8',
          maxBytes: S3_TEXT_MAX_BYTES,
        },
      );
      return {
        notice: NOTICE,
        bucket,
        key: wrapUntrusted(res?.key ?? key),
        etag: wrapUntrusted(res?.etag ?? null),
      };
    },
  );

  register(
    'delete_data_s3_object',
    ['data-nodes:write'],
    {
      title: 'Delete Data S3 Object',
      description: 'Deletes an object from a bucket on the target data node.',
      inputSchema: {
        realmId: UUID.describe('Realm UUID'),
        sessionId: S3_SESSION_ID.describe('Active S3 session ID'),
        bucket: DATA_BUCKET.describe('Bucket name'),
        key: DATA_KEY.describe('Object key'),
      },
      annotations: DESTRUCTIVE,
    },
    ({ realmId, sessionId, bucket, key }) =>
      api.delete(
        `${s3BasePath(realmId, sessionId)}/buckets/${encodeURIComponent(bucket)}/object?key=${encodeURIComponent(key)}`,
        ctx,
      ),
  );

  registerHuntTools(register, api, ctx, caller);
  registerPlanTools(register, api, ctx, caller);

  return registered;
}
