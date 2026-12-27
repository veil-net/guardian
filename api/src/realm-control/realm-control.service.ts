import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';

import type { Subnets } from '../anchor/gen/anchor/v1/common';
import type {
  BlockedPeer,
  QuarantineEntry,
  SnapshotFlowEntry,
} from '../anchor/gen/anchor/v1/node';
import {
  controlManifest,
  encodeManifest,
} from '../conflux-node/conflux-node.manifest';
import {
  ConfluxNodeService,
  type NodeCompartments,
  type NodeRosterRow,
} from '../conflux-node/conflux-node.service';
import type { Actor } from '../common/actor';
import type { ControlAction, NodeRow } from '../database/schema';
import { GuardianRole, type PrincipalRole } from '../auth/roles';
import type { AdminNodeClient } from '../observability/admin-node.client';
import { AdminNodeService } from '../observability/admin-node.service';
import type { ControlPower } from '../realm/realm.chain';
import { RealmService } from '../realm/realm.service';
import {
  connectPeerBestEffort,
  controlError,
  withScrubbedMessage,
} from './control.errors';
import { ControlEventsService } from './control-events.service';
import type {
  BlockView,
  BlockedView,
  CompartmentsView,
  KillFlowsView,
  QuarantineView,
  QuarantinedView,
  RealmCompartmentsView,
  RekeyView,
  SnapshotFlowEntryView,
  SnapshotView,
  ControlCredentialView,
  SubnetsView,
} from './realm-control.dto';

/**
 * What an operator does to a node, through its realm's admin node.
 *
 * Every action takes the same road: find the node in its realm, give the
 * realm's admin node the one power the action needs for the length of it
 * (`AdminNodeService.withPower`), send the order or publish the entry, and
 * record what happened — refusals and failures included — before answering.
 */
@Injectable()
export class RealmControlService {
  constructor(
    private readonly realms: RealmService,
    private readonly nodes: ConfluxNodeService,
    private readonly adminNodes: AdminNodeService,
    private readonly events: ControlEventsService,
  ) {}

  /**
   * Blocks a node: every member of its realm treats it as an outsider until
   * `notAfter`, or until it is unblocked. A block is the realm's, not the
   * node's — every member holds it, whether the machine is running or not, and
   * a revoked node may be blocked: that is how its remaining window is closed.
   *
   * anchor takes one only from a member that has proved which realm the
   * machine is in, by meeting it. The admin node meets every running member
   * as it reads them and is asked to connect first here; a machine that is off
   * and that it has not met since it last started is refused in anchor's
   * words until it is seen.
   */
  async block(
    realmId: string,
    nodeId: string,
    options: { reason: string; notAfter: Date | null },
    actor: Actor,
  ): Promise<BlockedView> {
    const node = await this.node(realmId, nodeId);
    const details = {
      reason: options.reason,
      notAfter: options.notAfter?.toISOString() ?? null,
    };

    const { reached } = await this.act(
      { realmId, nodeId: node.id, action: 'blocked', details, actor },
      async () => {
        // Best effort, and before the power is lent: a connection is what
        // proves the machine's realm to anchor. A machine that is off answers
        // nothing, and the block then says why in anchor's words. Not with
        // console control off, where the power is refused anyway.
        await connectPeerBestEffort(this.adminNodes, realmId, node.anchorId);

        return this.adminNodes.withPower(realmId, 'block', (client) =>
          client.blockPeer(
            node.anchorId,
            {
              reason: options.reason,
              notAfterUnixNanos: options.notAfter
                ? BigInt(options.notAfter.getTime()) * 1_000_000n
                : 0n,
            },
            SPREAD_MS,
          ),
        );
      },
      (answer) => ({ reached: answer.reached }),
    );

    return {
      nodeId: node.id,
      anchorId: node.anchorId,
      reason: options.reason,
      until: details.notAfter,
      reached,
    };
  }

  /** Lifts a block, whoever issued it. The node is a member again as the unblock spreads. */
  async unblock(
    realmId: string,
    nodeId: string,
    actor: Actor,
  ): Promise<{ nodeId: string; reached: number }> {
    const node = await this.node(realmId, nodeId);

    const { reached } = await this.act(
      { realmId, nodeId: node.id, action: 'unblocked', details: {}, actor },
      () =>
        this.adminNodes.withPower(realmId, 'block', (client) =>
          client.unblockPeer(node.anchorId, SPREAD_MS),
        ),
      (answer) => ({ reached: answer.reached }),
    );

    return { nodeId: node.id, reached };
  }

  /**
   * Every block in force in a realm, as the realm's admin node holds them,
   * matched to this guardian's nodes. Reading needs no power. A block of an
   * anchor this guardian did not commission — one issued with the CLI, of a
   * member nobody here knows — is listed with no node.
   */
  async blocks(realmId: string, ownerSubject?: string): Promise<BlockView[]> {
    const client = await this.adminClientFor(
      realmId,
      'its blocks cannot be read',
    );
    const [{ blocks }, rows] = await Promise.all([
      // A daemon that went down under it is a 503 like any other order's,
      // not a 500.
      client.listBlocks().catch((error: unknown) => {
        throw controlError(error);
      }),
      this.nodes.roster(realmId, undefined, ownerSubject),
    ]);
    const byAnchor = new Map(rows.map((row) => [row.anchorId, row]));
    const visible = ownerSubject
      ? blocks.filter((block) => byAnchor.has(block.peer))
      : blocks;

    return visible.map((block) => toBlockView(block, byAnchor.get(block.peer)));
  }

  /**
   * Soft-quarantines a node: overlay data traffic is cut off in both
   * directions except allowlisted remediation peers, prefixes, and
   * compartments, while `anchor/policy/1` and `anchor/order/1` stay alive.
   * Uses `CAPABILITY_POLICY`. Never writes raw `allowTaints` names to
   * `control_events.details`.
   */
  async quarantine(
    realmId: string,
    nodeId: string,
    options: {
      reason: string;
      allowPeers?: string[];
      allowPrefixes?: string[];
      allowTaints?: string[];
      notAfter: Date | null;
    },
    actor: Actor,
  ): Promise<QuarantinedView> {
    const node = await this.node(realmId, nodeId);
    const allowPeers = options.allowPeers ?? [];
    const allowPrefixes = options.allowPrefixes ?? [];
    const allowTaints = options.allowTaints ?? [];
    const notAfterIso = options.notAfter?.toISOString() ?? null;
    const details = {
      reason: options.reason,
      notAfter: notAfterIso,
      allowPeerCount: allowPeers.length,
      allowPrefixCount: allowPrefixes.length,
      // Never the names: compartments are sealed where they are kept.
      allowTaintCount: allowTaints.length,
    };

    const { reached } = await this.act(
      {
        realmId,
        nodeId: node.id,
        action: 'quarantined',
        details,
        actor,
        sensitive: allowTaints,
      },
      async () => {
        await connectPeerBestEffort(this.adminNodes, realmId, node.anchorId);

        return this.adminNodes.withPower(realmId, 'policy', (client) =>
          client.quarantinePeer(
            node.anchorId,
            {
              reason: options.reason,
              allowPeers,
              allowPrefixes,
              allowTaints,
              notAfterUnixNanos: options.notAfter
                ? BigInt(options.notAfter.getTime()) * 1_000_000n
                : 0n,
            },
            SPREAD_MS,
          ),
        );
      },
      (answer) => ({ reached: answer.reached }),
    );

    return {
      nodeId: node.id,
      anchorId: node.anchorId,
      reason: options.reason,
      until: notAfterIso,
      allowPeers,
      allowPrefixes,
      allowTaintCount: allowTaints.length,
      reached,
    };
  }

  /** Lifts a soft quarantine from a node using `CAPABILITY_POLICY`. */
  async unquarantine(
    realmId: string,
    nodeId: string,
    actor: Actor,
  ): Promise<{ nodeId: string; reached: number }> {
    const node = await this.node(realmId, nodeId);

    const { reached } = await this.act(
      {
        realmId,
        nodeId: node.id,
        action: 'unquarantined',
        details: {},
        actor,
      },
      () =>
        this.adminNodes.withPower(realmId, 'policy', (client) =>
          client.unquarantinePeer(node.anchorId, SPREAD_MS),
        ),
      (answer) => ({ reached: answer.reached }),
    );

    return { nodeId: node.id, reached };
  }

  /**
   * Every soft quarantine in force in a realm, matched to its nodes. Reading
   * needs no power. Raw `allowTaints` are returned only when `includeTaints`
   * is true (`node-control:write`), while `allowTaintCount` is always set.
   */
  async quarantines(
    realmId: string,
    ownerSubject?: string,
    includeTaints = false,
  ): Promise<QuarantineView[]> {
    const client = await this.adminClientFor(
      realmId,
      'its quarantines cannot be read',
    );
    const [{ quarantines }, rows] = await Promise.all([
      client.listQuarantines().catch((error: unknown) => {
        throw controlError(error);
      }),
      this.nodes.roster(realmId, undefined, ownerSubject),
    ]);
    const byAnchor = new Map(rows.map((row) => [row.anchorId, row]));
    const visible = ownerSubject
      ? quarantines.filter((entry) => byAnchor.has(entry.target))
      : quarantines;

    return visible.map((entry) =>
      toQuarantineView(entry, byAnchor.get(entry.target), includeTaints),
    );
  }

  /**
   * Sends a one-time `OrderKillFlows` incident-response order to a node using
   * `CAPABILITY_POLICY`.
   */
  async killFlows(
    realmId: string,
    nodeId: string,
    options: {
      peer?: string | null;
      proto?: number;
      dstPort?: number;
      grantId?: string;
    },
    actor: Actor,
  ): Promise<KillFlowsView> {
    const node = await this.node(realmId, nodeId);
    const peer = options.peer || undefined;
    const proto = options.proto ?? 0;
    const dstPort = options.dstPort ?? 0;
    const grantId = options.grantId ?? '';
    const details = {
      peer: peer ?? null,
      proto,
      dstPort,
      grantId: grantId || null,
    };

    const answer = await this.act(
      { realmId, nodeId: node.id, action: 'flows-killed', details, actor },
      () => {
        this.assertInService(node, 'sent a kill-flows order');
        return this.adminNodes.withPower(realmId, 'policy', (client) =>
          client.killFlows(
            node.anchorId,
            { peer, proto, dstPort, grantId },
            ORDER_MS,
          ),
        );
      },
      (res) => ({ flowsKilled: res.flowsKilled, rstsSent: res.rstsSent }),
    );

    return {
      nodeId: node.id,
      anchorId: node.anchorId,
      flowsKilled: answer.flowsKilled,
      rstsSent: answer.rstsSent,
    };
  }

  /**
   * Sends a one-time `OrderRekey` incident-response order to a node using
   * `CAPABILITY_POLICY`. Empty/absent `peer` rotates all active sessions and
   * the local KEM epoch.
   */
  async rekey(
    realmId: string,
    nodeId: string,
    options: { peer?: string | null },
    actor: Actor,
  ): Promise<RekeyView> {
    const node = await this.node(realmId, nodeId);
    const peer = options.peer || undefined;
    const details = { peer: peer ?? null };

    const answer = await this.act(
      { realmId, nodeId: node.id, action: 'rekeyed', details, actor },
      () => {
        this.assertInService(node, 'rekeyed');
        return this.adminNodes.withPower(realmId, 'policy', (client) =>
          client.rekeyPeer(node.anchorId, peer, ORDER_MS),
        );
      },
      (res) => ({
        sessionsRotated: res.sessionsRotated,
        certRotated: res.certRotated,
      }),
    );

    return {
      nodeId: node.id,
      anchorId: node.anchorId,
      sessionsRotated: answer.sessionsRotated,
      certRotated: answer.certRotated,
    };
  }

  /**
   * Collects an ephemeral forensic snapshot from a node using the admin node's
   * standing `CAPABILITY_TELEMETRY` — works even when `GUARDIAN_CONSOLE_CONTROL=off`.
   * Raw flow entries and CBOM payloads are returned to the caller and never
   * written into `control_events.details`.
   */
  async snapshot(
    realmId: string,
    nodeId: string,
    options: { includeCbom?: boolean; maxEntries?: number },
    actor: Actor,
  ): Promise<SnapshotView> {
    const node = await this.node(realmId, nodeId);
    const includeCbom = Boolean(options.includeCbom);
    const maxEntries = options.maxEntries ?? 0;
    const details = { includeCbom, maxEntries };

    const answer = await this.act(
      {
        realmId,
        nodeId: node.id,
        action: 'snapshot-collected',
        details,
        actor,
      },
      async () => {
        this.assertInService(node, 'queried for a forensic snapshot');
        const client = await this.adminClientFor(
          realmId,
          'forensic snapshots cannot be collected',
        );
        return client.collectSnapshot(
          node.anchorId,
          { includeCbom, maxEntries },
          ORDER_MS,
        );
      },
      (res) => ({
        observerRunning: res.observerRunning,
        truncated: res.truncated,
        activeFlows: res.activeFlows,
        activeSessions: res.activeSessions,
        entryCount: res.entries.length,
        cbomBytes: res.cbom.byteLength,
      }),
    );

    return {
      nodeId: node.id,
      anchorId: node.anchorId,
      observerRunning: answer.observerRunning,
      truncated: answer.truncated,
      activeFlows: answer.activeFlows,
      activeSessions: answer.activeSessions,
      entries: answer.entries.map(toSnapshotFlowEntryView),
      cbom: answer.cbom.byteLength > 0 ? answer.cbom.toString('utf8') : null,
    };
  }

  /**
   * Where a node sits: the compartments it was commissioned into, and where an
   * admin last moved it. From this guardian's record, so it needs no power and
   * no answer from the machine.
   */
  async compartments(
    realmId: string,
    nodeId: string,
  ): Promise<CompartmentsView> {
    const node = await this.node(realmId, nodeId);

    return toCompartmentsView(node.id, this.nodes.compartmentsOf(node));
  }

  /**
   * Where every active node in the realm sits, in one read: what
   * `compartments` answers for one node, for each of them, with its name. From
   * this guardian's record, so it needs no power and no machine to answer. A
   * row that will not unseal fails the read, as it fails that node's own.
   */
  async realmCompartments(realmId: string): Promise<RealmCompartmentsView[]> {
    const [, rows] = await Promise.all([
      this.realms.findOne(realmId),
      this.nodes.placements(realmId),
    ]);

    return rows.map((row) => ({
      ...toCompartmentsView(row.id, this.nodes.compartmentsOf(row)),
      name: row.name,
    }));
  }

  /**
   * Moves a node to other compartments: a Taints order from the realm's admin
   * node, holding taint for the length of it. The node writes the grant down,
   * moves to it and publishes it, so every member holds it to the new set —
   * and it exchanges data with those its new set allows from then on, across
   * restarts. Empty is the realm's default compartment.
   *
   * Its credential is untouched, and renewals go on carrying the set it was
   * commissioned with, which is the only one anchor will renew it with. The
   * move is the realm's, not the machine's: one rebuilt from its manifest claims
   * its credential's set at first, every member holding the taint record judges
   * it by the record, and it moves itself back when the record reaches it.
   */
  async moveTaints(
    realmId: string,
    nodeId: string,
    taints: string[],
    actor: Actor,
  ): Promise<CompartmentsView> {
    const node = await this.node(realmId, nodeId);

    const { gen } = await this.act(
      {
        realmId,
        nodeId: node.id,
        action: 'taints-moved',
        // Never the names: they are sealed where they are kept.
        details: { count: taints.length },
        actor,
        sensitive: taints,
      },
      () => {
        this.assertInService(node, 'moved');
        return this.adminNodes.withPower(realmId, 'taint', (client) =>
          client.setPeerTaints(node.anchorId, taints, ORDER_MS),
        );
      },
      (answer) => ({ gen: answer.gen.toString() }),
    );

    const row = await this.nodes.recordTaintMove(node, {
      gen,
      taints,
      by: actor.subject,
    });

    return toCompartmentsView(row.id, this.nodes.compartmentsOf(row));
  }

  /**
   * What a node serves to its realm, as the node says: a Subnets order that
   * reads, from the realm's admin node holding subnets for the length of it.
   * Asked of the machine every time, because the machine has the last word —
   * `conflux up --subnet` there replaces what was set here.
   */
  async subnets(realmId: string, nodeId: string): Promise<SubnetsView> {
    const node = await this.node(realmId, nodeId);
    this.assertInService(node, 'queried for its served networks');

    try {
      const { subnets } = await this.adminNodes.withPower(
        realmId,
        'subnets',
        (client) => client.readPeerSubnets(node.anchorId, ORDER_MS),
      );

      return this.toSubnetsView(realmId, node, subnets);
    } catch (error) {
      throw controlError(error);
    }
  }

  /**
   * Overwrites what a node serves to its realm, whole: a Subnets order. The
   * node writes the list down and serves it in place of its own from then on,
   * across restarts, and starts forwarding if it was not. anchor refuses an
   * entry the machine is not on, and the operator is told in its words.
   */
  async setSubnets(
    realmId: string,
    nodeId: string,
    subnets: string[],
    actor: Actor,
  ): Promise<SubnetsView> {
    const node = await this.node(realmId, nodeId);
    const sensitive = subnets.flatMap((entry) => {
      const at = entry.indexOf('@');
      return at < 0 ? [] : entry.slice(at + 1).split('+');
    });

    const answer = await this.act(
      {
        realmId,
        nodeId: node.id,
        action: 'subnets-set',
        details: { subnets: subnets.map(unbound) },
        actor,
        sensitive,
      },
      () => {
        this.assertInService(node, 'assigned networks to serve');
        return this.adminNodes.withPower(realmId, 'subnets', (client) =>
          client.setPeerSubnets(node.anchorId, subnets, ORDER_MS),
        );
      },
      (answer) => ({
        offered: (answer.subnets?.offered ?? []).map(unbound),
        withheld: (answer.subnets?.withheld ?? []).map(unbound),
      }),
    );

    return this.toSubnetsView(realmId, node, answer.subnets);
  }

  /**
   * A control credential for an operator, in CLI mode: a fixed-term conflux
   * manifest for an anchor minted here, in this realm — an order reaches its
   * own realm and no other — carrying only the powers asked for, for at most a
   * day. The operator installs it with `conflux enrol` on a machine of their
   * own and sends orders from it; with no renewal fields it lapses, and nothing
   * renews it.
   *
   * Only when console control is off: with it on, a power reaches an admin
   * node for one action and nothing else. Block, taint, policy and data are an
   * admin's, as they are in the console; subnets a manager's. It is issued in a
   * compartment of its own, so the anchor exchanges data with nothing — orders
   * pass regardless. Answered once and kept nowhere: the record names the
   * anchor, never its seed, the manifest or the chain.
   */
  async issueCredential(
    realmId: string,
    request: { powers: ControlPower[]; hours?: number },
    actor: Actor,
    roles: readonly PrincipalRole[],
  ): Promise<ControlCredentialView> {
    // Found outside the record, which names it; refused inside, as archived.
    const realm = await this.realms.findOne(realmId);
    const hours = request.hours ?? 1;
    const powers = [...request.powers];
    const details = { powers, hours };

    const issued = await this.act(
      { realmId, nodeId: null, action: 'credential-issued', details, actor },
      async () => {
        if (realm.status !== 'active') {
          throw new ConflictException('Realm is archived');
        }
        if (this.adminNodes.consoleActs) {
          throw new ConflictException(
            'Console control is enabled on this guardian; use the console instead. ' +
              'Control credentials are issued only when GUARDIAN_CONSOLE_CONTROL=off.',
          );
        }
        // CLI control manifests carry raw anchor capability bits: `policy`
        // and `data` authorize incident-response orders and data freezes as
        // well as rules, bypassing console-scoped RBAC, so both remain
        // admin-only here (only `subnets` is manager-grantable).
        const adminOnly = powers.filter((p) => p !== 'subnets');
        if (adminOnly.length && !roles.includes(GuardianRole.Admin)) {
          throw new ForbiddenException(
            `Only an admin can grant the ${joinList(adminOnly, 'and')} ${adminOnly.length > 1 ? 'powers' : 'power'}.`,
          );
        }
        const grants = await this.realms.grantsFor(realm);
        const withheld = powers.filter((p) => !grants[p]);
        if (withheld.length) {
          throw new ConflictException(
            `This guardian's delegation does not grant ${joinList(withheld, 'or')}.`,
          );
        }

        const taint = `guardian-cli-${randomBytes(16).toString('hex')}`;
        const [minted, peers] = await Promise.all([
          this.realms.mintControlAnchor(realm, {
            taint,
            powers,
            days: hours / 24,
          }),
          this.nodes.fleetPeers(),
        ]);
        const genesis = peers.genesis ?? (await this.realms.genesis());
        const { bootstrap, fallbackPeers } = peers;

        return {
          anchorId: minted.anchorId,
          taint,
          notAfter: minted.notAfter.toISOString(),
          manifest: encodeManifest(
            controlManifest({
              ...minted,
              realm,
              genesis,
              bootstrap,
              fallbackPeers,
              taint,
            }),
          ),
        };
      },
      (issued) => ({ anchorId: issued.anchorId, notAfter: issued.notAfter }),
    );

    return { realmId, powers, ...issued };
  }

  /**
   * The realm's running admin node client, ensuring a missing realm is 404 and
   * an archived realm is 409 rather than a misleading 503.
   */
  private async adminClientFor(
    realmId: string,
    consequence: string,
  ): Promise<AdminNodeClient> {
    const found = this.realms.findOne(realmId);
    const client = this.adminNodes.adminNodeFor(realmId);
    if (!client) {
      const realm = await found;
      if (realm.status !== 'active') {
        throw new ConflictException('Realm is archived');
      }
      const { reason } = this.adminNodes.stateOf(realm);
      throw new ServiceUnavailableException(
        `The admin node of this realm is not running${reason ? `: ${reason}` : ''}, ` +
          `so ${consequence}.`,
      );
    }
    await found;
    return client;
  }

  /**
   * The node, in its realm, whatever its status. One read: the node query is
   * scoped by the realm, so a node of another realm, or a realm that is not
   * there, is a 404 either way.
   */
  private node(realmId: string, nodeId: string): Promise<NodeRow> {
    return this.nodes.findOne(realmId, nodeId);
  }

  /**
   * A node still in service. A revoked one keeps its credential until its
   * window runs out, and the thing to do with it is block it, not rearrange it.
   * Asked inside the record, so the refusal is on it.
   */
  private assertInService(node: NodeRow, what: string): void {
    if (node.status === 'revoked') {
      throw new ConflictException(
        `${node.name} is revoked and cannot be ${what}. Block it to cut off its overlay access now.`,
      );
    }
  }

  private toSubnetsView(
    realmId: string,
    node: NodeRow,
    subnets: Subnets | undefined,
  ): SubnetsView {
    const by = subnets?.by || null;

    return {
      nodeId: node.id,
      entries: subnets?.entries ?? [],
      source: !by
        ? 'machine'
        : by === this.adminNodes.anchorIdOf(realmId)
          ? 'console'
          : 'cli',
      by,
      at: by && subnets?.atUnixNanos ? nanosToIso(subnets.atUnixNanos) : null,
      withheld: subnets?.withheld ?? [],
      offered: subnets?.offered ?? [],
    };
  }

  /**
   * Runs one action and records it: `done` with what anchor answered, or
   * `refused` (a rule held, 4xx) or `failed` (5xx) with anchor's own words —
   * and answers the operator in those words too. `summarise` is what the
   * record keeps of anchor's answer; the caller gets the answer whole.
   */
  private async act<A, R extends Record<string, unknown>>(
    entry: {
      realmId: string;
      /** The node acted on; null for a control credential, which names none. */
      nodeId: string | null;
      action: ControlAction;
      details: Record<string, unknown>;
      actor: Actor;
      /** Sealed terms (e.g. quarantine allowTaints) to scrub if echoed in an error message. */
      sensitive?: readonly string[];
    },
    run: () => Promise<A>,
    summarise: (answer: A) => R,
  ): Promise<A> {
    let answer: A;
    try {
      answer = await run();
    } catch (error) {
      const mapped = controlError(error);
      const refused =
        mapped instanceof HttpException && mapped.getStatus() < 500;
      // anchor's words, less any compartment a Subnets entry or taint error named.
      const message = scrubBindings(
        mapped instanceof Error ? mapped.message : String(mapped),
        entry.sensitive,
      );
      await this.events.record({
        actor: entry.actor,
        realmId: entry.realmId,
        nodeId: entry.nodeId,
        action: entry.action,
        outcome: refused ? 'refused' : 'failed',
        details: entry.details,
        message,
      });
      throw mapped instanceof HttpException
        ? withScrubbedMessage(mapped, message)
        : mapped;
    }

    await this.events.record({
      actor: entry.actor,
      realmId: entry.realmId,
      nodeId: entry.nodeId,
      action: entry.action,
      outcome: 'done',
      details: { ...entry.details, ...summarise(answer) },
    });

    return answer;
  }
}

/**
 * How long a policy spread (block, unblock, quarantine, unquarantine) is given.
 * anchor answers once the entry has gone down its spreading tree, a hop at most
 * per level, and hands it to any member it could not reach when next heard from.
 */
const SPREAD_MS = 60_000;

/**
 * How long a direct node order (Taints, Subnets, KillFlows, Rekey, Snapshot) is
 * given. It goes by the path there is to the machine and is answered once the
 * machine has done it or refused; a machine that is off is unreachable.
 */
const ORDER_MS = 30_000;

function toCompartmentsView(
  nodeId: string,
  { commissioned, moved }: NodeCompartments,
): CompartmentsView {
  return {
    nodeId,
    commissioned,
    moved: moved ? { ...moved, at: moved.at.toISOString() } : null,
  };
}

function toBlockView(
  block: BlockedPeer,
  node: Pick<NodeRosterRow, 'id' | 'name'> | undefined,
): BlockView {
  return {
    anchorId: block.peer,
    nodeId: node?.id ?? null,
    nodeName: node?.name ?? null,
    issuer: block.issuer,
    since: nanosToIso(block.sinceUnixNanos),
    until: block.notAfterUnixNanos ? nanosToIso(block.notAfterUnixNanos) : null,
    reason: block.reason,
  };
}

function toQuarantineView(
  entry: QuarantineEntry,
  node: Pick<NodeRosterRow, 'id' | 'name'> | undefined,
  includeTaints: boolean,
): QuarantineView {
  const spec = entry.quarantine;
  const allowTaints = spec?.allowTaints ?? [];
  return {
    anchorId: entry.target,
    nodeId: node?.id ?? null,
    nodeName: node?.name ?? null,
    issuer: entry.issuer,
    since: nanosToIso(entry.sinceUnixNanos),
    until: entry.notAfterUnixNanos ? nanosToIso(entry.notAfterUnixNanos) : null,
    reason: spec?.reason ?? '',
    allowPeers: spec?.allowPeers ?? [],
    allowPrefixes: spec?.allowPrefixes ?? [],
    allowTaints: includeTaints ? allowTaints : [],
    allowTaintCount: allowTaints.length,
  };
}

function toSnapshotFlowEntryView(
  entry: SnapshotFlowEntry,
): SnapshotFlowEntryView {
  return {
    source: entry.source,
    role: entry.role,
    ipProtocol: entry.ipProtocol,
    service: entry.service,
    port: entry.port,
    protocol: entry.protocol,
    application: entry.application,
    keyExchange: entry.keyExchange,
    group: entry.group,
    standing: entry.standing,
    tlsVersion: entry.tlsVersion,
    cipherSuite: entry.cipherSuite,
    process: entry.process,
    unit: entry.unit,
    user: entry.user,
    flows: Number(entry.flows),
    firstSeen: entry.firstUnixNanos ? nanosToIso(entry.firstUnixNanos) : null,
    lastSeen: entry.lastUnixNanos ? nanosToIso(entry.lastUnixNanos) : null,
  };
}

function nanosToIso(nanos: bigint): string {
  return new Date(Number(nanos / 1_000_000n)).toISOString();
}

/**
 * A Subnets entry as the record keeps it: the network, and how many
 * compartments it was bound to, never which. The record names no compartment
 * (schema.ts), and `lan0@finance+ops` would name two.
 */
function unbound(entry: string): string {
  const at = entry.indexOf('@');
  if (at < 0) return entry;
  const bound = entry.slice(at + 1).split('+').length;
  return `${entry.slice(0, at)} (${bound} compartment${bound === 1 ? '' : 's'})`;
}

/**
 * Scrubs compartment names from anchor error strings before logging or storing
 * by collecting `[start, end)` intervals from every matcher against the
 * unmutated original `message` and merging overlapping or touching spans:
 * submitted sensitive taint labels (skipping raw `\`-trailing terms before `"`
 * and non-`goQuoted` 1-char terms so Go `%q` quote-escape parsing stays
 * intact), Go `%q`-quoted taint validation errors, `allow_taints`, and
 * quoted `entry "...@..."` or uncovered `@…` subnet bindings.
 */
export function scrubBindings(
  message: string,
  sensitive?: readonly string[],
): string {
  const spans: [number, number][] = [];
  const quotedDelimiters = new Set<number>();
  const handledAt = new Set<number>();
  const pushSpan = (start: number, end: number) => {
    if (start < end) spans.push([start, end]);
  };

  // Structural matcher 1: Go `%q`-quoted taint validation errors.
  for (const m of message.matchAll(
    /((?:(?:invalid|duplicate) taint(?: name)?|taint name[^:"]*:) ")((?:\\.|[^"\\])*)"/gi,
  )) {
    if (m.index !== undefined) {
      const start = m.index + m[1].length;
      const end = start + m[2].length;
      quotedDelimiters.add(start - 1);
      quotedDelimiters.add(end);
      pushSpan(start, end);
    }
  }

  // Structural matcher 2: `allow_taints "..."`.
  for (const m of message.matchAll(/(allow_taints ")((?:\\.|[^"\\])*)"/gi)) {
    if (m.index !== undefined) {
      const start = m.index + m[1].length;
      const end = start + m[2].length;
      quotedDelimiters.add(start - 1);
      quotedDelimiters.add(end);
      pushSpan(start, end);
    }
  }

  // Structural matcher 3a: quoted `entry "<iface>@<label>"`. Run before the
  // sensitive-term loop so its outer quotes and `@` position are recorded.
  for (const m of message.matchAll(
    /(\bentry "(?:\\.|[^"\\@])*@)((?:\\.|[^"\\])*)"/gi,
  )) {
    if (m.index !== undefined) {
      const start = m.index + m[1].length;
      const end = start + m[2].length;
      quotedDelimiters.add(m.index + m[1].indexOf('"'));
      quotedDelimiters.add(end);
      handledAt.add(start - 1);
      pushSpan(start, end);
    }
  }

  // Submitted sensitive taint labels (sorted longest first) against the
  // unmutated message so structural keywords redacted by a sensitive match
  // never hide a quoted label from the structural matchers.
  if (sensitive && sensitive.length > 0) {
    const ordered = [...new Set(sensitive)]
      .filter((t) => t.length >= 1)
      .sort((a, b) => b.length - a.length);
    for (const term of ordered) {
      const goQuoted = JSON.stringify(term).slice(1, -1);
      const variants =
        term.length === 1
          ? [goQuoted]
          : goQuoted !== term
            ? [goQuoted, term]
            : [term];
      for (const variant of variants) {
        const escaped = variant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (term.length === 1) {
          const quotedOnly = new RegExp(`"(${escaped})"`, 'g');
          let qm: RegExpExecArray | null;
          while ((qm = quotedOnly.exec(message)) !== null) {
            pushSpan(qm.index + 1, qm.index + 1 + qm[1].length);
            quotedOnly.lastIndex = qm.index + 1;
          }
        } else {
          const isRawUnescaped = variant === term && goQuoted !== term;
          // Exclude `"` from the trailing boundary only when a raw term ends
          // with `\` so it cannot eat the backslash escaping `"` inside a Go
          // `%q` string (goQuoted already doubles trailing backslashes).
          // When a raw unescaped term starts or ends with `"`, that quote is
          // itself a delimiter, so omit the corresponding outer boundary check
          // to catch overlapping quote-delimited occurrences.
          const after =
            isRawUnescaped && term.endsWith('"')
              ? ''
              : variant === term && term.endsWith('\\')
                ? '(?!")(?=$|[\\s,+@;:()\\[\\]{}"\'=`])'
                : '(?=$|[\\s,+@;:()\\[\\]{}"\'=`])';
          const before =
            isRawUnescaped && term.startsWith('"')
              ? ''
              : '(?<=^|[\\s,+@;:()\\[\\]{}"\'=`])';
          const token = new RegExp(`${before}${escaped}${after}`, 'g');
          let tm: RegExpExecArray | null;
          while ((tm = token.exec(message)) !== null) {
            const mStart = tm.index;
            const mEnd = mStart + tm[0].length;
            token.lastIndex = mStart + 1;
            // Preserve structural outer `"` quotes when a raw sensitive term
            // starts or ends with `"`, trimming only the delimiter quote(s) so
            // the remainder of the match is still redacted and terms with an
            // internal unescaped `"` (e.g. `foo"bar`) still cover past a split.
            let spanStart = mStart;
            let spanEnd = mEnd;
            if (isRawUnescaped) {
              if (quotedDelimiters.has(spanStart)) spanStart += 1;
              if (quotedDelimiters.has(spanEnd - 1)) spanEnd -= 1;
            }
            pushSpan(spanStart, spanEnd);
          }
        }
      }
    }
  }

  // Structural matcher 3b: unquoted `@<label>` fallback. Skip `@` only when
  // already handled by matcher 3a or covered by a quoted/sensitive span so
  // closing quotes stay intact while a later `@secret` still gets scrubbed.
  // Walk sorted spans monotonically with `/@/g` so unquoted multi-`@` tokens
  // scrub in O(n + m log m) without regex backtracking.
  const sortedSpans = [...spans].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let spanIdx = 0;
  const atRe = /@/g;
  let m: RegExpExecArray | null;
  while ((m = atRe.exec(message)) !== null) {
    const atIndex = m.index;
    while (spanIdx < sortedSpans.length && sortedSpans[spanIdx][1] <= atIndex) {
      spanIdx += 1;
    }
    if (
      spanIdx < sortedSpans.length &&
      sortedSpans[spanIdx][0] <= atIndex &&
      atIndex < sortedSpans[spanIdx][1]
    ) {
      atRe.lastIndex = sortedSpans[spanIdx][1];
      continue;
    }
    if (handledAt.has(atIndex)) continue;
    let end = atIndex + 1;
    while (end < message.length && !/[\s,]/.test(message[end])) {
      end += 1;
    }
    if (end > atIndex + 1) {
      pushSpan(atIndex + 1, end);
    }
    atRe.lastIndex = end;
  }

  if (spans.length === 0) return message;
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const [start, end] of spans) {
    const prev = merged.at(-1);
    if (prev && start <= prev[1]) {
      if (end > prev[1]) prev[1] = end;
    } else {
      merged.push([start, end]);
    }
  }

  let out = '';
  let cursor = 0;
  for (const [start, end] of merged) {
    out += message.slice(cursor, start) + '…';
    cursor = end;
  }
  return out + message.slice(cursor);
}

function joinList(items: readonly string[], conjunction: 'and' | 'or'): string {
  return items.length > 1
    ? `${items.slice(0, -1).join(', ')} ${conjunction} ${items.at(-1)}`
    : items[0];
}
