import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidateIf,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

import type {
  JitGrantRow,
  JitGrantScopeKind,
  JitGrantStatus,
} from '../database/schema';
import { rfc3339 } from '../flow-records/flow-query.dto';
import { Utf8Bytes, ValidCidr } from '../realm-control/realm-control.dto';
import { MAX_REASON_BYTES } from './policies.dto';

@ValidatorConstraint({ name: 'rfc3339Instant', async: false })
class Rfc3339Instant implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return rfc3339(value);
  }
  defaultMessage(): string {
    return 'must be an RFC 3339 timestamp with timezone (e.g. 2026-12-30T12:00:00Z)';
  }
}

export const JIT_STATUSES = [
  'pending',
  'active',
  'denied',
  'revoked',
  'expired',
] as const;

export const JIT_PROTOS = ['any', 'tcp', 'udp', 'icmp', 'icmpv6'] as const;

const PROTO_MAP: Readonly<Record<string, number>> = {
  any: 0,
  tcp: 6,
  udp: 17,
  icmp: 1,
  icmpv6: 58,
};

/** Maps a stored/request protocol label (or numeric string) to IANA protocol number (0..255). */
export function parseJitProtoNumber(proto: string | null | undefined): number {
  if (!proto) return 0;
  const lower = proto.trim().toLowerCase();
  if (lower in PROTO_MAP) return PROTO_MAP[lower];
  if (/^\d+$/.test(lower)) {
    const n = Number(lower);
    if (Number.isInteger(n) && n >= 0 && n <= 255) return n;
  }
  return -1;
}

export const MAX_JIT_TICKET_BYTES = 128;

export class ListJitGrantsQueryDto {
  @IsOptional()
  @IsIn(JIT_STATUSES)
  status?: JitGrantStatus;
}

export class RequestJitGrantDto {
  @IsOptional()
  @IsIn(['network', 'data'])
  scopeKind?: JitGrantScopeKind;

  @IsUUID('4')
  targetNodeId!: string;

  @IsUUID('4')
  clientNodeId!: string;

  @ValidateIf((_o, v: unknown) => v !== undefined && v !== null && v !== '')
  @IsString()
  @Validate(ValidCidr)
  dstCidr?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  proto?: string | null;

  @ValidateIf((_o, v: unknown) => v !== undefined && v !== null)
  @IsInt()
  @Min(1)
  @Max(65_535)
  portStart?: number | null;

  @ValidateIf((_o, v: unknown) => v !== undefined && v !== null)
  @IsInt()
  @Min(1)
  @Max(65_535)
  portEnd?: number | null;

  @IsOptional()
  @IsString()
  @Validate(Rfc3339Instant)
  notBefore?: string | null;

  @IsString()
  @Validate(Rfc3339Instant)
  notAfter!: string;

  @IsString()
  @Validate(Utf8Bytes, [MAX_REASON_BYTES])
  reason!: string;

  @ValidateIf((_o, v: unknown) => v !== undefined && v !== null && v !== '')
  @IsString()
  @Validate(Utf8Bytes, [MAX_JIT_TICKET_BYTES])
  externalTicketId?: string | null;
}

export class DenyJitGrantDto {
  @IsOptional()
  @IsString()
  @Validate(Utf8Bytes, [MAX_REASON_BYTES])
  reason?: string;
}

export class ExtendJitGrantDto {
  @IsString()
  @Validate(Rfc3339Instant)
  notAfter!: string;
}

export class RevokeJitGrantDto {
  @IsOptional()
  @IsString()
  @Validate(Utf8Bytes, [MAX_REASON_BYTES])
  reason?: string;
}

export interface JitGrantView {
  id: string;
  realmId: string;
  grantId: string;
  scopeKind: JitGrantScopeKind;
  status: JitGrantStatus;
  requesterSubject: string;
  requesterUsername: string | null;
  approverSubject: string | null;
  approverUsername: string | null;
  approvedAt: string | null;
  externalTicketId: string | null;
  reason: string;
  targetNodeId: string | null;
  targetAnchorId: string;
  clientNodeId: string | null;
  clientAnchorId: string;
  dstCidr: string | null;
  proto: string | null;
  portStart: number | null;
  portEnd: number | null;
  notBefore: string;
  notAfter: string;
  reached: number | null;
  revokedBySubject: string | null;
  revokedByUsername: string | null;
  revokedAt: string | null;
  revokeReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RevokeJitGrantResult extends JitGrantView {
  flowsKilled: number;
  killFlowsError: string | null;
}

export function toJitGrantView(row: JitGrantRow): JitGrantView {
  return {
    id: row.id,
    realmId: row.realmId,
    grantId: row.grantId,
    scopeKind: row.scopeKind,
    status: row.status,
    requesterSubject: row.requesterSubject,
    requesterUsername: row.requesterUsername,
    approverSubject: row.approverSubject,
    approverUsername: row.approverUsername,
    approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
    externalTicketId: row.externalTicketId,
    reason: row.reason,
    targetNodeId: row.targetNodeId,
    targetAnchorId: row.targetAnchorId,
    clientNodeId: row.clientNodeId,
    clientAnchorId: row.clientAnchorId,
    dstCidr: row.dstCidr,
    proto: row.proto,
    portStart: row.portStart,
    portEnd: row.portEnd,
    notBefore: row.notBefore.toISOString(),
    notAfter: row.notAfter.toISOString(),
    reached: row.reached,
    revokedBySubject: row.revokedBySubject,
    revokedByUsername: row.revokedByUsername,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    revokeReason: row.revokeReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
