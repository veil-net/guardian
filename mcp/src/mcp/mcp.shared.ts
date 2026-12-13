import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { AuthenticatedCaller } from '../auth/mcp-auth.service';
import type { RequestContext } from '../guardian/guardian-api.client';

/**
 * What the tool modules share: the schemas, the annotations, how a tool is
 * registered and the context each call to the API carries.
 */

/** How `registerGuardianTools` registers a tool: only for an account holding one of its scopes (none: any account). */
export type Register = <T extends Record<string, z.ZodType>>(
  name: string,
  scopes: readonly string[],
  config: {
    title: string;
    description: string;
    inputSchema?: T;
    annotations: ToolAnnotations;
  },
  handler: (args: { [K in keyof T]: z.infer<T[K]> }) => Promise<unknown>,
) => void;

export const UUID = z.string().uuid();
export const TIME = z.string().datetime({ offset: true });
export const INVENTORY_WINDOW = z.enum(['24h', '7d', '30d', '90d']);

export const READ_ONLY: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
};
export const MUTATING: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
};

export function toRequestContext(caller: AuthenticatedCaller): RequestContext {
  return {
    accessToken: caller.accessToken,
    sourceAddr: caller.sourceAddr,
  };
}
