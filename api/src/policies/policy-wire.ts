import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
  type Logger,
} from '@nestjs/common';
import { isIPv4, isIPv6 } from 'node:net';

import { anchorReason, isServiceError } from '../anchor/anchor.errors';
import { Reason } from '../anchor/gen/anchor/v1/common';
import type { Actor } from '../common/actor';
import type { ControlAction } from '../database/schema';
import type { ControlEventsService } from '../realm-control/control-events.service';
import { controlError } from '../realm-control/control.errors';
import { parseIpv4, parseIpv6Groups } from '../realm-control/realm-control.dto';
import { scrubBindings } from '../realm-control/realm-control.service';

export const CONNECT_MS = 10_000;

/**
 * Narrow check matching only `anchor`'s absence errors for policy deletion
 * (`no live ... policy for ...` / `no policy rules held for ...`).
 * Capability (`ErrPolicyCapability`) and wrong-realm target errors are NOT swallowed.
 */
export function isMissingWirePolicyError(error: unknown): boolean {
  if (
    !isServiceError(error) ||
    anchorReason(error) !== Reason.REASON_POLICY_REFUSED
  ) {
    return false;
  }
  return /\bno (?:live|policy rules held)\b/i.test(error.details ?? '');
}

/**
 * Narrow check matching only `anchor`'s absence error for JIT revocation
 * (`no active JIT grant "..." for ...`).
 * Capability (`ErrPolicyCapability`) and wrong-realm target errors are NOT swallowed.
 */
export function isMissingWireJitError(error: unknown): boolean {
  if (
    !isServiceError(error) ||
    anchorReason(error) !== Reason.REASON_POLICY_REFUSED
  ) {
    return false;
  }
  return /\bno active jit grant\b/i.test(error.details ?? '');
}

/** Rebuilds an `HttpException` with a scrubbed message while preserving its class, status, and cause. */
export function withScrubbedMessage(
  error: HttpException,
  message: string,
): HttpException {
  const opts = error.cause !== undefined ? { cause: error.cause } : undefined;
  if (error instanceof BadRequestException)
    return new BadRequestException(message, opts);
  if (error instanceof ForbiddenException)
    return new ForbiddenException(message, opts);
  if (error instanceof NotFoundException)
    return new NotFoundException(message, opts);
  if (error instanceof ConflictException)
    return new ConflictException(message, opts);
  if (error instanceof BadGatewayException)
    return new BadGatewayException(message, opts);
  if (error instanceof GatewayTimeoutException) {
    return new GatewayTimeoutException(message, opts);
  }
  if (error instanceof ServiceUnavailableException) {
    return new ServiceUnavailableException(message, opts);
  }
  if (error instanceof InternalServerErrorException) {
    return new InternalServerErrorException(message, opts);
  }
  return new HttpException(message, error.getStatus(), opts);
}

/**
 * Runs a policy or JIT wire action, recording scrubbed failure events to
 * `control_events`, preserving HTTP error classes/causes, and hiding raw
 * non-`HttpException` internal errors behind a generic 500 message.
 */
export async function runWireAction<T>(opts: {
  events: ControlEventsService;
  logger: Logger;
  realmId: string;
  nodeId: string | null;
  action: ControlAction;
  actor: Actor;
  details: Record<string, unknown>;
  sensitive?: readonly string[];
  fallbackMessage: string;
  fn: () => Promise<T>;
}): Promise<T> {
  try {
    return await opts.fn();
  } catch (error) {
    const mapped = controlError(error);
    if (mapped instanceof HttpException) {
      const status = mapped.getStatus();
      const safeMessage = scrubBindings(mapped.message, opts.sensitive);
      await opts.events.record({
        actor: opts.actor,
        realmId: opts.realmId,
        nodeId: opts.nodeId,
        action: opts.action,
        outcome: status < 500 ? 'refused' : 'failed',
        details: opts.details,
        message: safeMessage,
      });
      throw withScrubbedMessage(mapped, safeMessage);
    }
    const rawMessage =
      mapped instanceof Error ? mapped.message : String(mapped);
    const safeMessage = scrubBindings(rawMessage, opts.sensitive);
    opts.logger.error(`${opts.action} failed: ${safeMessage}`);
    await opts.events.record({
      actor: opts.actor,
      realmId: opts.realmId,
      nodeId: opts.nodeId,
      action: opts.action,
      outcome: 'failed',
      details: opts.details,
      message: safeMessage,
    });
    throw new InternalServerErrorException(opts.fallbackMessage);
  }
}

function parseIpv4Cidr(cidr: string): { net: number; bits: number } | null {
  const [ip, bitsStr] = cidr.split('/');
  if (!ip || bitsStr === undefined || !isIPv4(ip)) return null;
  const bits = Number(bitsStr);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return null;
  const octets = parseIpv4(ip);
  if (!octets) return null;
  const raw =
    ((octets[0] << 24) >>> 0) +
    (octets[1] << 16) +
    (octets[2] << 8) +
    octets[3];
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return { net: (raw & mask) >>> 0, bits };
}

function parseIpv6Cidr(
  cidr: string,
): { groups: number[]; bits: number } | null {
  const [ip, bitsStr] = cidr.split('/');
  if (!ip || bitsStr === undefined || !isIPv6(ip)) return null;
  const bits = Number(bitsStr);
  if (!Number.isInteger(bits) || bits < 0 || bits > 128) return null;
  const groups = parseIpv6Groups(ip);
  if (!groups) return null;
  return { groups: [...groups], bits };
}

/** Returns true when `ip` falls inside `cidr` (IPv4 or IPv6). */
export function ipInCidr(ip: string, cidr: string): boolean {
  if (isIPv4(ip)) {
    const c = parseIpv4Cidr(cidr);
    const a = parseIpv4(ip);
    if (!c || !a) return false;
    const ipNum = ((a[0] << 24) >>> 0) + (a[1] << 16) + (a[2] << 8) + a[3];
    if (c.bits === 0) return true;
    const mask = (0xffffffff << (32 - c.bits)) >>> 0;
    return (ipNum & mask) >>> 0 === c.net;
  }
  if (isIPv6(ip)) {
    const c = parseIpv6Cidr(cidr);
    const a = parseIpv6Groups(ip);
    if (!c || !a) return false;
    let remaining = c.bits;
    for (let i = 0; i < 8 && remaining > 0; i++) {
      const take = Math.min(16, remaining);
      const mask = (0xffff << (16 - take)) & 0xffff;
      if ((a[i] & mask) !== (c.groups[i] & mask)) return false;
      remaining -= take;
    }
    return true;
  }
  return false;
}

/** Returns true when CIDR `outer` completely contains CIDR `inner` (IPv4 or IPv6). */
export function cidrContains(outer: string, inner: string): boolean {
  const o4 = parseIpv4Cidr(outer);
  const i4 = parseIpv4Cidr(inner);
  if (o4 && i4) {
    if (o4.bits > i4.bits) return false;
    if (o4.bits === 0) return true;
    const mask = (0xffffffff << (32 - o4.bits)) >>> 0;
    return (i4.net & mask) >>> 0 === o4.net;
  }
  const o6 = parseIpv6Cidr(outer);
  const i6 = parseIpv6Cidr(inner);
  if (o6 && i6) {
    if (o6.bits > i6.bits) return false;
    let remaining = o6.bits;
    for (let i = 0; i < 8 && remaining > 0; i++) {
      const take = Math.min(16, remaining);
      const mask = (0xffff << (16 - take)) & 0xffff;
      if ((i6.groups[i] & mask) !== (o6.groups[i] & mask)) return false;
      remaining -= take;
    }
    return true;
  }
  return false;
}
