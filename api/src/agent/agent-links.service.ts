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
import { createHash, randomBytes } from 'node:crypto';
import {
  and,
  desc,
  eq,
  getTableColumns,
  gt,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
} from 'drizzle-orm';

import { secretMatches } from '../auth/machine.token';
import type { GuardianPrincipal, ServiceAccountScope } from '../auth/roles';
import type { Actor } from '../common/actor';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  agentAccounts,
  agentLinks,
  agentOauthCodes,
  serviceAccountEvents,
  serviceAccounts,
  type AgentLinkRow,
} from '../database/schema';
import { AgentAccountService, GUARDIAN_ACTOR } from './agent-account.service';
import type {
  ApproveDto,
  AuthorizeDto,
  RedeemDto,
  RefreshDto,
} from './agent.dto';
import { LOOPBACK, registered } from './redirects';
import { everyHour, type Hourly } from '../common/hourly';
import { serviceAccountOf } from '../auth/principal-kind';

/** An authorization code lives a minute (RFC 6749 4.1.2: "a maximum ... of 10 minutes RECOMMENDED"). */
export const CODE_MS = 60_000;
/** A link unused this long is refused (and pruned): its client signs in again. */
export const LINK_IDLE_DAYS = 90;
const DAY_MS = 86_400_000;
/** RFC 7636 4.1: 43 to 128 unreserved characters. */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
/** S256 of a verifier: 43 base64url characters. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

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

/**
 * A refresh's answer: the link, still live. The refresh token is not rotated,
 * so `/oauth/token` sends none back and the client keeps the one it holds
 * (RFC 6749 6).
 */
export interface Refreshed {
  linkId: string;
}

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type CodeRow = typeof agentOauthCodes.$inferSelect;

/** The service account a record of a link names. */
interface Named {
  id: string;
  clientId: string;
  name: string;
}

/** The live (unrevoked) service account an agent currently links, read in one SELECT. */
interface LiveHolder extends Named {
  ownerSubject: string;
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
 *
 * The refresh token is not rotated. The client is confidential: a refresh is
 * made with the agent's own Keycloak token, which only its client secret gets,
 * so the token alone is worth nothing (OAuth 2.1 asks rotation, or a sender
 * constraint, of a public client's). Rotating it would end the link whenever
 * two refreshes cross, and
 * Claude refreshes often: the agent's access token lives five minutes, all of
 * them inside Claude's five-minute proactive-refresh window.
 *
 * Every approval, refusal and unlink is recorded in the service account's
 * events as it happens, under the person who made it and from their address
 * (`linked`, its detail `approved` true or false); the link a redemption
 * makes, or why it refused the code, under the agent's own account that
 * redeemed it (`linked`, with the link's id); a link guardian ends itself
 * under `guardian`.
 */
@Injectable()
export class AgentLinksService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AgentLinksService.name);
  private hourly?: Hourly;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly agents: AgentAccountService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    this.hourly = everyHour(() => this.prune());
  }

  onApplicationShutdown(): void {
    this.hourly?.stop();
  }

  /**
   * The authorization server's identifier: the address people sign in at
   * (RFC 8414, RFC 9207), as an origin in the form a client normalises it to
   * (`new URL`: the host lowered, a default port dropped). The MCP server
   * publishes the same (`mcp.config.ts`).
   */
  get issuer(): string {
    return new URL(this.config.getOrThrow<string>('guardian.apiUrl')).origin;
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

  /**
   * The owner's answer: a one-use code, or `access_denied`, sent back to the
   * client, and recorded either way under the owner, from their own address.
   */
  async approve(
    who: GuardianPrincipal,
    dto: ApproveDto,
    actor: Actor,
  ): Promise<{ redirectTo: string }> {
    const { agent, account, redirectUri } = await this.check(who, dto);
    const refused = this.refusal(dto);
    if (refused) return { redirectTo: refused.redirectTo };
    const client = clientOf(redirectUri);
    if (!dto.approve) {
      await this.record(this.db, account, 'linked', actor, {
        detail: { client, redirectUri, approved: false },
        refused: `${agent.ownerName} refused to link ${client}.`,
      });
      return {
        redirectTo: this.back(redirectUri, dto.state, {
          error: 'access_denied',
          error_description: `${agent.ownerName} did not link the agent.`,
        }),
      };
    }
    const code = secret();
    await this.db.transaction(async (tx) => {
      await this.record(tx, account, 'linked', actor, {
        detail: { client, redirectUri, approved: true },
      });
      await tx.insert(agentOauthCodes).values({
        codeHash: sha256(code),
        ownerSubject: agent.ownerSubject,
        serviceAccountId: account.id,
        redirectUri,
        codeChallenge: dto.code_challenge!,
        resource: dto.resource === undefined ? null : this.resource,
        expiresAt: new Date(Date.now() + CODE_MS),
      });
    });
    return { redirectTo: this.back(redirectUri, dto.state, { code }) };
  }

  /**
   * The agent's own account redeeming a code its owner's approval made: the
   * code once, within its minute, with the verifier its challenge was made
   * from and the same return address. A second redemption ends the link the
   * first made (RFC 6749 4.1.2).
   *
   * One transaction holds the code's row from the moment it is marked used
   * until the link it made is written on it, so a second redemption racing the
   * first waits, then finds the link to end. A refused code stays used. The
   * link, or the refusal, is recorded under the agent's account (`actor`).
   */
  async redeem(
    who: GuardianPrincipal,
    dto: RedeemDto,
    actor: Actor,
  ): Promise<IssuedRefresh> {
    const serviceAccountId = agentAccountOf(who);
    this.checkResource(dto.resource);
    // Asked before the code is held, so the transaction needs no second connection.
    const holder = await this.liveHolder(
      eq(agentAccounts.serviceAccountId, serviceAccountId),
    );
    const hash = sha256(dto.code);
    type Outcome = { refused: string } | { issued: IssuedRefresh } | null;
    const outcome = await this.db.transaction(async (tx): Promise<Outcome> => {
      const [code] = await tx
        .update(agentOauthCodes)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(agentOauthCodes.codeHash, hash),
            isNull(agentOauthCodes.usedAt),
          ),
        )
        .returning();
      if (!code) return null;
      const client = clientOf(code.redirectUri);
      const checked = refuseCode(
        code,
        dto,
        serviceAccountId,
        holder,
        this.resource,
      );
      if ('refused' in checked) {
        await this.record(
          tx,
          await named(tx, code.serviceAccountId),
          'linked',
          actor,
          {
            detail: { client, redirectUri: code.redirectUri },
            refused: checked.refused,
          },
        );
        return checked;
      }
      const refreshToken = secret();
      const [link] = await tx
        .insert(agentLinks)
        .values({
          ownerSubject: code.ownerSubject,
          serviceAccountId,
          redirectUri: code.redirectUri,
          client,
          refreshHash: sha256(refreshToken),
        })
        .returning();
      await tx
        .update(agentOauthCodes)
        .set({ linkId: link.id })
        .where(eq(agentOauthCodes.codeHash, hash));
      await this.record(tx, checked.account, 'linked', actor, {
        detail: { client, redirectUri: code.redirectUri, linkId: link.id },
      });
      return { issued: { refreshToken, linkId: link.id } };
    });
    if (!outcome) {
      const [spent] = await this.db
        .select({ linkId: agentOauthCodes.linkId })
        .from(agentOauthCodes)
        .where(eq(agentOauthCodes.codeHash, hash))
        .limit(1);
      if (spent?.linkId) {
        await this.end(
          spent.linkId,
          'its code was redeemed twice',
          actor.sourceAddr,
        );
      }
      throw invalidGrant('The code is unknown or was already used.');
    }
    if ('refused' in outcome) throw invalidGrant(outcome.refused);
    return outcome.issued;
  }

  /**
   * A refresh: the link still live, its own and not idle. The refresh token is
   * kept as it is (see the class comment), so two refreshes at once both
   * succeed and a lost answer loses nothing.
   */
  async refresh(who: GuardianPrincipal, dto: RefreshDto): Promise<Refreshed> {
    const serviceAccountId = agentAccountOf(who);
    this.checkResource(dto.resource);
    const [link] = await this.db
      .update(agentLinks)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(agentLinks.refreshHash, sha256(dto.refresh_token)),
          eq(agentLinks.serviceAccountId, serviceAccountId),
          isNull(agentLinks.revokedAt),
          gt(agentLinks.usedAt, idleSince()),
        ),
      )
      .returning();
    if (!link) {
      throw invalidGrant(
        'The refresh token is unknown, unlinked or idle too long: link the agent again.',
      );
    }
    const holder = await this.liveHolder(
      eq(agentAccounts.ownerSubject, link.ownerSubject),
    );
    if (holder?.id !== serviceAccountId) {
      await this.end(link.id, 'the agent no longer links this account', null);
      throw invalidGrant('The agent no longer links this account.');
    }
    return { linkId: link.id };
  }

  /**
   * The clients linked to the person's own agent, newest first: only those a
   * refresh would still take, so not one of an account the agent no longer
   * holds (revoked and replaced) nor one idle past the limit.
   */
  async links(who: GuardianPrincipal): Promise<LinkView[]> {
    const rows = await this.db
      .select(getTableColumns(agentLinks))
      .from(agentLinks)
      .innerJoin(
        agentAccounts,
        and(
          eq(agentAccounts.ownerSubject, agentLinks.ownerSubject),
          eq(agentAccounts.serviceAccountId, agentLinks.serviceAccountId),
        ),
      )
      .where(
        and(
          eq(agentLinks.ownerSubject, who.subject),
          isNull(agentLinks.revokedAt),
          gt(agentLinks.usedAt, idleSince()),
        ),
      )
      .orderBy(desc(agentLinks.createdAt));
    return rows.map(toLinkView);
  }

  /**
   * Ends a link of the person's own agent: its next refresh is refused. The
   * access token the client already holds lasts until it expires, at most the
   * five minutes Keycloak gives the agent's tokens.
   */
  async unlink(
    id: string,
    who: GuardianPrincipal,
    actor: Actor,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [link] = await tx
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
      await this.record(
        tx,
        await named(tx, link.serviceAccountId),
        'unlinked',
        actor,
        { detail: { client: link.client, linkId: link.id } },
      );
    });
  }

  /**
   * Deletes codes a day past their minute, and links no refresh will take
   * again: ended, or idle past the limit. Each one's record stays in the
   * service account's events.
   */
  async prune(): Promise<number> {
    try {
      const codes = await this.db
        .delete(agentOauthCodes)
        .where(lt(agentOauthCodes.expiresAt, new Date(Date.now() - DAY_MS)));
      const links = await this.db
        .delete(agentLinks)
        .where(
          or(
            isNotNull(agentLinks.revokedAt),
            lt(agentLinks.usedAt, idleSince()),
          ),
        );
      return (codes.rowCount ?? 0) + (links.rowCount ?? 0);
    } catch (error) {
      this.logger.error(
        `Could not prune the agents' sign-in codes and links: ${(error as Error).message}`,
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
    if (agent.ownerSubject !== who.subject) {
      throw new ForbiddenException(
        `This agent is ${agent.ownerName}'s: only they can link it.`,
      );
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
    if (dto.resource !== undefined && !this.targets(dto.resource)) {
      return refuse('invalid_target', `resource must be ${this.resource}.`);
    }
    return null;
  }

  /** Whether a client's `resource` (RFC 8707) names this MCP address, compared as URLs. */
  private targets(resource: string): boolean {
    try {
      return new URL(resource).href === new URL(this.resource).href;
    } catch {
      return false;
    }
  }

  private checkResource(resource?: string) {
    if (resource !== undefined && !this.targets(resource)) {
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

  /**
   * The live (unrevoked) service account currently linked to an agent, in one
   * joined SELECT (skipping `agent_tasks` and `service_account_realms`).
   */
  private async liveHolder(where: SQL): Promise<LiveHolder | null> {
    const [row] = await this.db
      .select({
        ownerSubject: agentAccounts.ownerSubject,
        id: serviceAccounts.id,
        clientId: serviceAccounts.clientId,
        name: serviceAccounts.name,
      })
      .from(agentAccounts)
      .innerJoin(
        serviceAccounts,
        eq(serviceAccounts.id, agentAccounts.serviceAccountId),
      )
      .where(and(where, isNull(serviceAccounts.revokedAt)))
      .limit(1);
    return row ?? null;
  }

  /** Guardian ending a link itself, and the record of it. */
  private async end(linkId: string, why: string, sourceAddr: string | null) {
    await this.db.transaction(async (tx) => {
      const [link] = await tx
        .update(agentLinks)
        .set({ revokedAt: new Date(), revokedBy: `guardian: ${why}` })
        .where(and(eq(agentLinks.id, linkId), isNull(agentLinks.revokedAt)))
        .returning();
      if (!link) return;
      await this.record(
        tx,
        await named(tx, link.serviceAccountId),
        'unlinked',
        { ...GUARDIAN_ACTOR, sourceAddr },
        { detail: { client: link.client, linkId: link.id, reason: why } },
      );
    });
  }

  /**
   * One line of the service account's events, written settled: a link made,
   * refused or ended has no outcome still to wait for. In the caller's
   * transaction, so the change and its record are written together.
   */
  private async record(
    db: Database | Tx,
    account: Named,
    action: 'linked' | 'unlinked',
    actor: Actor,
    what: { detail: Record<string, unknown>; refused?: string },
  ): Promise<void> {
    await db.insert(serviceAccountEvents).values({
      actorSubject: actor.subject,
      actorUsername: actor.username,
      sourceAddr: actor.sourceAddr,
      serviceAccountId: account.id,
      clientId: account.clientId,
      name: account.name,
      action,
      outcome: what.refused ? 'failed' : 'done',
      detail: what.detail,
      error: what.refused ?? null,
    });
  }
}

/** The name and client id a record of a link names its account by. */
async function named(db: Database | Tx, id: string): Promise<Named> {
  const [row] = await db
    .select({
      id: serviceAccounts.id,
      clientId: serviceAccounts.clientId,
      name: serviceAccounts.name,
    })
    .from(serviceAccounts)
    .where(eq(serviceAccounts.id, id))
    .limit(1);
  return row;
}

/**
 * Why a code just marked used is refused, or the account it links: the
 * agent's own (`holder`, the live account the redeeming agent links).
 */
function refuseCode(
  code: CodeRow,
  dto: RedeemDto,
  serviceAccountId: string,
  holder: LiveHolder | null,
  resource: string,
): { refused: string } | { account: Named } {
  const refused = (why: string) => ({ refused: why });
  if (code.expiresAt.getTime() <= Date.now()) {
    return refused('The code has expired: approve the link again.');
  }
  if (code.serviceAccountId !== serviceAccountId) {
    return refused('The code was not made for this client.');
  }
  if (code.redirectUri !== dto.redirect_uri) {
    return refused('redirect_uri is not the one the code was approved for.');
  }
  if ((dto.resource === undefined ? null : resource) !== code.resource) {
    return refused('resource is not the one the code was approved for.');
  }
  if (!VERIFIER.test(dto.code_verifier)) {
    return refused('code_verifier is not 43 to 128 unreserved characters.');
  }
  const derived = createHash('sha256')
    .update(dto.code_verifier, 'ascii')
    .digest('base64url');
  if (!secretMatches(code.codeChallenge, derived)) {
    return refused('code_verifier does not match the code challenge.');
  }
  if (
    !holder ||
    holder.ownerSubject !== code.ownerSubject ||
    holder.id !== serviceAccountId
  ) {
    return refused('The agent no longer links this account.');
  }
  return { account: holder };
}

/** The last use a link may have had and still be refreshed. */
const idleSince = () => new Date(Date.now() - LINK_IDLE_DAYS * DAY_MS);

/** The caller's service account id, when it is one: the agent itself. */
function agentAccountOf(who: GuardianPrincipal): string {
  return serviceAccountOf(
    who,
    "A code or refresh token is redeemed by the agent's own account.",
  );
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

function toLinkView(row: AgentLinkRow): LinkView {
  return {
    id: row.id,
    client: row.client,
    redirectUri: row.redirectUri,
    createdAt: row.createdAt.toISOString(),
    usedAt: row.usedAt.toISOString(),
  };
}
