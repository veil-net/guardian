import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';

import type { NodeRenewalRow, NodeRow } from '../database/schema';

const NAME = /^[A-Za-z0-9 _-]+$/;

const trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

/**
 * Commissioning one machine.
 *
 * **There is no `role` here, and that is the point.** What a node does follows
 * from the realm it is in — a node in the guardian's own realm is a genesis
 * node, a node in a sub-realm is a member — so accepting it would make the
 * combinations that do not exist askable for. A "genesis node" in a sub-realm is
 * a bootstrap address nothing beneath it can use; a "member node" in the
 * guardian realm is a machine in the tier that carries everyone's traffic and
 * can read none of it. Both would mint cleanly and fail as something else.
 *
 * There is no `address` either. The realm's range decides it, lowest free first,
 * inside the transaction that inserts the row.
 */
export class CommissionNodeDto {
  @IsString()
  @Length(1, 64)
  @Matches(NAME)
  @trim()
  name!: string;

  @IsOptional()
  @IsString()
  @Length(0, 256)
  description?: string;

  /**
   * `host:port`, as a client dials it. **Genesis nodes only**, and required
   * there.
   *
   * Refused on a member node rather than ignored. Both directions are errors
   * because both are somebody believing something untrue about their tree, and
   * a field that is silently dropped on one path and load-bearing on another is
   * the kind of difference an operator discovers by wondering why it will not
   * stick.
   */
  @IsOptional()
  @IsString()
  @Length(1, 255)
  @trim()
  publicAddr?: string;
}

export class ListNodesDto {
  @IsOptional()
  @IsIn(['active', 'revoked'])
  status?: 'active' | 'revoked';
}

/** What a machine presents to renew. Its bearer is in the header. */
export class RenewNodeDto {
  @IsString()
  @Matches(/^anchor[a-z0-9]+$/, { message: 'anchorId must be an AnchorID' })
  anchorId!: string;
}

/**
 * A node as an operator sees it, built **field by field**.
 *
 * Four sealed columns exist on this row — the identity seed, the renewal secret,
 * the collector secret — and the credential chain besides. None of them is
 * listed below, and the way that stays true is that this never starts from the
 * row. A spread with deletions would leak the next sealed column somebody adds,
 * silently, on every list request.
 */
export interface NodeView {
  id: string;
  realmId: string;
  name: string;
  description: string;
  anchorId: string;
  role: string;
  publicAddr: string | null;
  address: string | null;
  notAfter: string;
  exports: boolean;
  status: string;
  issuedBy: string;
  issuedAt: string;
  revokedBy: string | null;
  revokedAt: string | null;
  lastRenewedAt: string | null;
}

export function toNodeView(row: NodeRow): NodeView {
  return {
    id: row.id,
    realmId: row.realmId,
    name: row.name,
    description: row.description,
    anchorId: row.anchorId,
    role: row.role,
    publicAddr: row.publicAddr,
    address: row.address,
    notAfter: row.notAfter.toISOString(),
    exports: row.exports,
    status: row.status,
    issuedBy: row.issuedBy,
    issuedAt: row.issuedAt.toISOString(),
    revokedBy: row.revokedBy,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    lastRenewedAt: row.lastRenewedAt?.toISOString() ?? null,
  };
}

/**
 * What commissioning returns: the node, and the one file its operator installs.
 *
 * **It carries the identity seed and the renewal bearer**, so anyone holding it
 * *is* that anchor and can keep it current — the same statement conflux's own
 * security documentation makes about the file on the machine.
 *
 * Two routes return it and both are `manager`: this one, and
 * `GET /realms/:realmId/nodes/:id/manifest` for a machine being rebuilt. The
 * second is why the four columns behind it are sealed rather than hashed, and
 * why it is logged every time.
 *
 * `manager` rather than `user` because this is the tier that *hands credentials
 * out*; a user is who receives one. (This sentence said "both are `admin`" while
 * commissioning was in fact open to `user` — the kind of drift a tier model with
 * no hierarchy invites, and one reason there is one now.)
 */
export interface CommissionedNodeView {
  node: NodeView;
  /** base64. Install with `sudo conflux enrol --manifest FILE --api <this API>`. */
  manifest: string;
  /** Repeated back so the operator can see the URL that was written into it. */
  renewalUrl: string;
}

/**
 * One renewal attempt, as an operator reads it.
 *
 * Built field by field like everything else here, though there is nothing
 * sealed on this row — the habit is the protection, because the next column
 * somebody adds is the one that would have been leaked by a spread.
 */
export interface RenewalView {
  at: string;
  outcome: string;
  reason: string | null;
  sourceAddr: string | null;
  presentedAnchorId: string | null;
}

export function toRenewalView(row: NodeRenewalRow): RenewalView {
  return {
    at: row.at.toISOString(),
    outcome: row.outcome,
    reason: row.reason,
    sourceAddr: row.sourceAddr,
    presentedAnchorId: row.presentedAnchorId,
  };
}
