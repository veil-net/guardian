import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, gt, isNull, lt } from 'drizzle-orm';

import type { GuardianPrincipal, ServiceAccountScope } from '../auth/roles';
import type { Actor } from '../common/actor';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  agentAccounts,
  agentLinks,
  agentOauthCodes,
  serviceAccounts,
  type AgentLinkRow,
} from '../database/schema';
import { ServiceAccountsService } from '../service-accounts/service-accounts.service';
import { AgentAccountService } from './agent-account.service';
import type {
  ApproveDto,
  AuthorizeDto,
  RedeemDto,
  RefreshDto,
} from './agent.dto';

/** An authorization code lives a minute (RFC 6749 4.1.2: "a maximum ... of 10 minutes RECOMMENDED"). */
export const CODE_MS = 60_000;
/** A link unused this long is refused: its client signs in again. */
export const LINK_IDLE_DAYS = 90;
const DAY_MS = 86_400_000;
const PRUNE_MS = 60 * 60 * 1000;
/** RFC 7636 4.1: 43 to 128 unreserved characters. */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
/** S256 of a verifier: 43 base64url characters. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** What the owner is asked to approve. */
export interface LinkPreview {
  agent: {
    name: string;
    clientId: string;
    ownerName: string;
    scopes: ServiceAccountScope[];
    realmScope: string;
    realmIds: string[];
  };
  /** Claude, ChatGPT, a desktop client, or the return address's host. */
  client: string;
  redirectUri: string;
}

/**
 * A request the client got wrong after its return address checked out: the
 * page says so, then sends the person back with the error (RFC 6749 4.1.2.1).
 */
export interface LinkRefusal {
  error: 'invalid_request' | 'unsupported_response_type' | 'invalid_target';
  errorDescription: string;
  redirectTo: string;
}

export interface LinkView {
  id: string;
  client: string;
  redirectUri: string;
  createdAt: string;
  usedAt: string;
}

/** What `/oauth/token` hands the client beside the agent's access token. */
export interface IssuedRefresh {
  refreshToken: string;
  linkId: string;
}

const invalidGrant = (why: string) =>
  new BadRequestException({ error: 'invalid_grant', message: why });

const sha256 = (value: string) =>
  createHash('sha256').update(value, 'utf8').digest('hex');

const secret = () => randomBytes(32).toString('base64url');

/**
 * OAuth sign-in for a person's agent (entry 9b): an AI client such as Claude
 * or ChatGPT sends its owner to guardian's approval page, the owner approves,
 * and the client redeems the code for its own access token.
 *
 * Guardian is the authorization server only in name: the access token is the
 * agent's own Keycloak token, which the MCP server gets with the client id and
 * secret the client was given (client_credentials), so Keycloak and guardian's
 * roles decide everything the agent does, exactly as with Basic. What this adds
 * is the owner's approval (the agent's owner and no one else), the client's
 * return address (`agent_accounts.redirect_uris`), PKCE, and a refresh token
 * kept as a hash that the owner can end by unlinking.
 */
@Injectable()
export class AgentLinksService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AgentLinksService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly agents: AgentAccountService,
    private readonly accounts: ServiceAccountsService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    void this.prune();
    this.timer = setInterval(() => void this.prune(), PRUNE_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** The authorization server's identifier: the address people sign in at (RFC 8414, RFC 9207). */
  get issuer(): string {
    return (
      this.config.get<string>('guardian.apiUrl') ?? 'https://localhost'
    ).replace(/\/+$/, '');
  }

  /** The protected resource: the MCP address, exactly (RFC 9728 `resource`). */
  get resource(): string {
    return `${this.issuer}/mcp`;
  }

  /** What the approval page shows, or why the client's request is refused. */
  async preview(
    who: GuardianPrincipal,
    dto: AuthorizeDto,
  ): Promise<LinkPreview | LinkRefusal> {
    const { agent, account, redirectUri } = await this.check(who, dto);
    const refused = this.refusal(dto);
    if (refused) return refused;
    return {
      agent: {
        name: account.name,
        clientId: account.clientId,
        ownerName: agent.ownerName,
        scopes: account.scopes,
        realmScope: account.realmScope,
        realmIds: account.realmIds,
      },
      client: clientOf(redirectUri),
      redirectUri,
    };
  }

  /** The owner's answer: a one-use code, or `access_denied`, sent back to the client. */
  async approve(
    who: GuardianPrincipal,
    dto: ApproveDto,
  ): Promise<{ redirectTo: string }> {
    const { agent, account, redirectUri } = await this.check(who, dto);
    const refused = this.refusal(dto);
    if (refused) return { redirectTo: refused.redirectTo };
    if (!dto.approve) {
      return {
        redirectTo: this.back(redirectUri, dto.state, {
          error: 'access_denied',
          error_description: `${agent.ownerName} did not link the agent.`,
        }),
      };
    }
    const code = secret();
    await this.db.insert(agentOauthCodes).values({
      codeHash: sha256(code),
      ownerSubject: agent.ownerSubject,
      serviceAccountId: account.id,
      redirectUri,
      codeChallenge: dto.code_challenge!,
      resource: dto.resource ?? null,
      expiresAt: new Date(Date.now() + CODE_MS),
    });
    return { redirectTo: this.back(redirectUri, dto.state, { code }) };
  }

  /**
   * The agent's own account redeeming a code its owner's approval made: the
   * code once, within its minute, with the verifier its challenge was made
   * from and the same return address. A second redemption ends the link the
   * first made (RFC 6749 4.1.2).
   */
  async redeem(
    who: GuardianPrincipal,
    dto: RedeemDto,
    sourceAddr: string | null,
  ): Promise<IssuedRefresh> {
    const serviceAccountId = agentAccountOf(who);
    this.checkResource(dto.resource);
    const hash = sha256(dto.code);
    const [code] = await this.db
      .update(agentOauthCodes)
      .set({ usedAt: new Date() })
      .where(
        and(eq(agentOauthCodes.codeHash, hash), isNull(agentOauthCodes.usedAt)),
      )
      .returning();
    if (!code) {
      const [spent] = await this.db
        .select({ linkId: agentOauthCodes.linkId })
        .from(agentOauthCodes)
        .where(eq(agentOauthCodes.codeHash, hash))
        .limit(1);
      if (spent?.linkId) {
        await this.end(spent.linkId, 'a code redeemed twice');
      }
      throw invalidGrant('The code is unknown or was already used.');
    }
    if (code.expiresAt.getTime() <= Date.now()) {
      throw invalidGrant('The code has expired: approve the link again.');
    }
    if (code.serviceAccountId !== serviceAccountId) {
      throw invalidGrant('The code was not made for this client.');
    }
    if (code.redirectUri !== dto.redirect_uri) {
      throw invalidGrant(
        'redirect_uri is not the one the code was approved for.',
      );
    }
    if (dto.resource && code.resource && dto.resource !== code.resource) {
      throw invalidGrant('resource is not the one the code was approved for.');
    }
    if (!VERIFIER.test(dto.code_verifier)) {
      throw invalidGrant(
        'code_verifier is not 43 to 128 unreserved characters.',
      );
    }
    const derived = createHash('sha256')
      .update(dto.code_verifier, 'ascii')
      .digest('base64url');
    if (!same(derived, code.codeChallenge)) {
      throw invalidGrant('code_verifier does not match the code challenge.');
    }
    const agent = await this.agents.find(code.ownerSubject);
    if (agent?.account?.id !== serviceAccountId) {
      throw invalidGrant('The agent no longer links this account.');
    }
    const refreshToken = secret();
    const client = clientOf(code.redirectUri);
    const [link] = await this.db
      .insert(agentLinks)
      .values({
        ownerSubject: code.ownerSubject,
        serviceAccountId,
        redirectUri: code.redirectUri,
        client,
        refreshHash: sha256(refreshToken),
      })
      .returning();
    await this.db
      .update(agentOauthCodes)
      .set({ linkId: link.id })
      .where(eq(agentOauthCodes.codeHash, hash));
    await this.accounts.note(
      serviceAccountId,
      'linked',
      { subject: agent.ownerSubject, username: agent.ownerName, sourceAddr },
      { client, linkId: link.id, redirectUri: code.redirectUri },
    );
    return { refreshToken, linkId: link.id };
  }

  /** A refresh: the link still live and its own, rotated at each use. */
  async refresh(
    who: GuardianPrincipal,
    dto: RefreshDto,
  ): Promise<IssuedRefresh> {
    const serviceAccountId = agentAccountOf(who);
    this.checkResource(dto.resource);
    const refreshToken = secret();
    const [link] = await this.db
      .update(agentLinks)
      .set({ refreshHash: sha256(refreshToken), usedAt: new Date() })
      .where(
        and(
          eq(agentLinks.refreshHash, sha256(dto.refresh_token)),
          eq(agentLinks.serviceAccountId, serviceAccountId),
          isNull(agentLinks.revokedAt),
          gt(agentLinks.usedAt, new Date(Date.now() - LINK_IDLE_DAYS * DAY_MS)),
        ),
      )
      .returning();
    if (!link) {
      throw invalidGrant(
        'The refresh token is unknown, used, unlinked or idle too long: link the agent again.',
      );
    }
    const agent = await this.agents.find(link.ownerSubject);
    if (agent?.account?.id !== serviceAccountId) {
      await this.end(link.id, 'the agent no longer links this account');
      throw invalidGrant('The agent no longer links this account.');
    }
    return { refreshToken, linkId: link.id };
  }

  /** The clients linked to the person's own agent, newest first. */
  async links(who: GuardianPrincipal): Promise<LinkView[]> {
    const rows = await this.db
      .select()
      .from(agentLinks)
      .where(
        and(
          eq(agentLinks.ownerSubject, who.subject),
          isNull(agentLinks.revokedAt),
        ),
      )
      .orderBy(desc(agentLinks.createdAt));
    return rows.map(toLinkView);
  }

  /** Ends a link of the person's own agent: its next refresh is refused. */
  async unlink(
    id: string,
    who: GuardianPrincipal,
    actor: Actor,
  ): Promise<void> {
    const [link] = await this.db
      .update(agentLinks)
      .set({ revokedAt: new Date(), revokedBy: who.subject })
      .where(
        and(
          eq(agentLinks.id, id),
          eq(agentLinks.ownerSubject, who.subject),
          isNull(agentLinks.revokedAt),
        ),
      )
      .returning();
    if (!link) throw new NotFoundException('No such link of your agent.');
    await this.accounts.note(link.serviceAccountId, 'unlinked', actor, {
      client: link.client,
      linkId: link.id,
    });
  }

  /** Deletes codes a day past their minute. */
  async prune(): Promise<number> {
    try {
      const { rowCount } = await this.db
        .delete(agentOauthCodes)
        .where(lt(agentOauthCodes.expiresAt, new Date(Date.now() - DAY_MS)));
      return rowCount ?? 0;
    } catch (error) {
      this.logger.error(
        `Could not prune the agents' sign-in codes: ${(error as Error).message}`,
      );
      return 0;
    }
  }

  /**
   * The client and its return address, checked before anything is sent back
   * to it (RFC 6749 4.1.2.1: never redirect to an address not registered), and
   * the caller is the agent's owner.
   */
  private async check(who: GuardianPrincipal, dto: AuthorizeDto) {
    const [row] = await this.db
      .select({
        id: serviceAccounts.id,
        ownerSubject: agentAccounts.ownerSubject,
      })
      .from(serviceAccounts)
      .innerJoin(
        agentAccounts,
        eq(agentAccounts.serviceAccountId, serviceAccounts.id),
      )
      .where(eq(serviceAccounts.clientId, dto.client_id))
      .limit(1);
    const agent = row ? await this.agents.find(row.ownerSubject) : null;
    const account = agent?.account;
    if (!agent || !account || account.id !== row?.id) {
      throw new BadRequestException({
        error: 'invalid_client',
        message: `${dto.client_id} is not a linked agent's client id: copy it from your Agent page.`,
      });
    }
    if (!account.enabled || account.expired) {
      throw new BadRequestException({
        error: 'invalid_client',
        message: `${account.name} is disabled or expired.`,
      });
    }
    const redirectUri = registered(agent.redirectUris, dto.redirect_uri);
    if (!redirectUri) {
      throw new BadRequestException({
        error: 'invalid_redirect_uri',
        message: `${dto.redirect_uri} is not a return address of this agent: add it on your Agent page.`,
      });
    }
    if (agent.ownerSubject !== who.subject) {
      throw new ForbiddenException(
        `This agent is ${agent.ownerName}'s: only they can link it.`,
      );
    }
    return { agent, account, redirectUri };
  }

  private refusal(dto: AuthorizeDto): LinkRefusal | null {
    const refuse = (
      error: LinkRefusal['error'],
      errorDescription: string,
    ): LinkRefusal => ({
      error,
      errorDescription,
      redirectTo: this.back(dto.redirect_uri, dto.state, {
        error,
        error_description: errorDescription,
      }),
    });
    if (dto.response_type !== 'code') {
      return refuse(
        'unsupported_response_type',
        'Only response_type=code is supported.',
      );
    }
    if (dto.code_challenge_method !== 'S256') {
      return refuse(
        'invalid_request',
        'PKCE is required, with code_challenge_method=S256.',
      );
    }
    if (!dto.code_challenge || !CHALLENGE.test(dto.code_challenge)) {
      return refuse(
        'invalid_request',
        'code_challenge must be the 43-character S256 of a verifier.',
      );
    }
    if (dto.resource !== undefined && dto.resource !== this.resource) {
      return refuse('invalid_target', `resource must be ${this.resource}.`);
    }
    return null;
  }

  private checkResource(resource?: string) {
    if (resource !== undefined && resource !== this.resource) {
      throw new BadRequestException({
        error: 'invalid_target',
        message: `resource must be ${this.resource}.`,
      });
    }
  }

  /** The client's return address with the answer, the state and the issuer (RFC 9207). */
  private back(
    redirectUri: string,
    state: string | undefined,
    answer: Record<string, string>,
  ): string {
    const url = new URL(redirectUri);
    for (const [k, v] of Object.entries(answer)) url.searchParams.set(k, v);
    if (state !== undefined) url.searchParams.set('state', state);
    url.searchParams.set('iss', this.issuer);
    return url.toString();
  }

  private async end(linkId: string, why: string) {
    await this.db
      .update(agentLinks)
      .set({ revokedAt: new Date(), revokedBy: `guardian: ${why}` })
      .where(and(eq(agentLinks.id, linkId), isNull(agentLinks.revokedAt)));
  }
}

/** The caller's service account id, when it is one: the agent itself. */
function agentAccountOf(who: GuardianPrincipal): string {
  if (who.kind !== 'service' || !who.serviceAccountId) {
    throw new ForbiddenException(
      "A code or refresh token is redeemed by the agent's own account.",
    );
  }
  return who.serviceAccountId;
}

/**
 * The registered address a requested one matches: the same string, or, for a
 * desktop client's loopback address, the same but for the port (RFC 8252 7.3).
 */
export function registered(
  allowed: readonly string[],
  requested: string,
): string | null {
  if (allowed.includes(requested)) return requested;
  let want: URL;
  try {
    want = new URL(requested);
  } catch {
    return null;
  }
  if (want.protocol !== 'http:' || !LOOPBACK.has(want.hostname)) return null;
  for (const uri of allowed) {
    let have: URL;
    try {
      have = new URL(uri);
    } catch {
      continue;
    }
    if (
      have.protocol === 'http:' &&
      have.hostname === want.hostname &&
      have.pathname === want.pathname &&
      have.search === want.search
    ) {
      return requested;
    }
  }
  return null;
}

/** The client, as its return address names it. */
export function clientOf(redirectUri: string): string {
  const { hostname, protocol } = new URL(redirectUri);
  if (hostname === 'claude.ai' || hostname === 'claude.com') return 'Claude';
  if (hostname === 'chatgpt.com') return 'ChatGPT';
  if (protocol === 'http:' && LOOPBACK.has(hostname)) {
    return 'A desktop client';
  }
  return hostname;
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function toLinkView(row: AgentLinkRow): LinkView {
  return {
    id: row.id,
    client: row.client,
    redirectUri: row.redirectUri,
    createdAt: row.createdAt.toISOString(),
    usedAt: row.usedAt.toISOString(),
  };
}
