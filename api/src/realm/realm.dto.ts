import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';

import type { RealmRow } from '../database/schema';

const NAME = /^[A-Za-z0-9 _-]+$/;
/**
 * IPv4 only: an anchor derives its IPv6 address from its identity, and the
 * address allocated here travels in the manifest's `ipv4`, which conflux
 * refuses for anything else.
 */
const CIDR_SHAPE = /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/;

const trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

/**
 * Minting a sub-realm.
 *
 * **No parent field.** There is one place a sub-realm can be delegated from —
 * the guardian's own realm — because delegating from a sub-realm needs a
 * `pathLen` of at least 2 and spends the budget an operator would want for the
 * sub-realms themselves. Accepting a parent would make the common tree
 * expressible in several shapes, most of which anchor would refuse to sign
 * past the budget the delegation above left.
 */
export class MintRealmDto {
  @IsString()
  @Length(1, 64)
  @Matches(NAME, {
    message:
      'name must contain only letters, numbers, spaces, hyphens and underscores',
  })
  @trim()
  name!: string;

  @IsOptional()
  @IsString()
  @Length(0, 256)
  description?: string;

  /**
   * The range this realm's operator-assigned addresses come out of.
   *
   * **It may overlap another realm's**, and nothing here refuses that. An
   * address is only ever resolved among anchors that may exchange data, and that
   * set is one realm — so the same 10.20.0.5 in two sub-realms is two addresses
   * that never meet.
   *
   * IPv4, a /30 or larger, and clear of what conflux refuses at import: no
   * address a host does not send from (0/8, loopback, link-local, multicast,
   * broadcast) and none in 198.18.0.0/15, where anchor answers the IPv4 peers
   * it translates for.
   */
  @IsString()
  @Matches(CIDR_SHAPE, {
    message: 'cidr must be an IPv4 network, e.g. 10.20.0.0/24',
  })
  @trim()
  cidr!: string;
}

/** Renaming. The range is deliberately absent: nodes already hold addresses from it. */
export class UpdateRealmDto {
  @IsOptional()
  @IsString()
  @Length(1, 64)
  @Matches(NAME)
  @trim()
  name?: string;

  @IsOptional()
  @IsString()
  @Length(0, 256)
  description?: string;
}

export class ListRealmsDto {
  @IsOptional()
  @IsIn(['active', 'archived'])
  status?: 'active' | 'archived';
}

/**
 * What a realm looks like from outside, built **field by field**.
 *
 * Derived by omission on purpose: `rootSeed` is sealed material and `chain` is
 * not something a browser has any use for, and the way to keep both out is to
 * never start from the row. A spread with deletions leaks the next sealed column
 * somebody adds, silently, and the test that would have caught it is one nobody
 * writes.
 */
export interface RealmView {
  id: string;
  parentRealmId: string | null;
  depth: number;
  name: string;
  description: string;
  realmId: string;
  rootPublicKey: string;
  notAfter: string;
  pathLen: number;
  cidr: string;
  status: string;
  createdBy: string;
  createdAt: string;
  archivedAt: string | null;
}

export function toRealmView(row: RealmRow): RealmView {
  return {
    id: row.id,
    parentRealmId: row.parentRealmId,
    depth: row.depth,
    name: row.name,
    description: row.description,
    realmId: row.realmId,
    rootPublicKey: row.rootPublicKey,
    notAfter: row.notAfter.toISOString(),
    pathLen: row.pathLen,
    cidr: row.cidr,
    status: row.status,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    archivedAt: row.archivedAt?.toISOString() ?? null,
  };
}
