import { Transform } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

import type { ControlEventRow } from '../database/schema';

export class ListControlEventsDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? Number(value) : value,
  )
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

/** One recorded action, as the console's control activity shows it. */
export interface ControlEventView {
  id: string;
  at: string;
  actor: string;
  nodeId: string | null;
  action: ControlEventRow['action'];
  outcome: ControlEventRow['outcome'];
  details: Record<string, unknown>;
  message: string | null;
  sourceAddr: string | null;
}

export function toControlEventView(row: ControlEventRow): ControlEventView {
  return {
    id: row.id,
    at: row.at.toISOString(),
    actor: row.actorUsername ?? row.actorSubject,
    nodeId: row.nodeId,
    action: row.action,
    outcome: row.outcome,
    details: row.details,
    message: row.message,
    sourceAddr: row.sourceAddr,
  };
}
