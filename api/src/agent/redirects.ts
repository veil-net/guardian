import { BadRequestException } from '@nestjs/common';

/**
 * Where an AI client may send a person back after they approve linking it to
 * their agent: the rules both the owner's list (`AgentAccountService`) and
 * each authorization request (`AgentLinksService`) are held to.
 */

/** A desktop client's own machine: the only place plain http may go. */
export const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * A place an AI client may send its owner back to: an https address, or http
 * on this machine's loopback (a desktop client's), whole, with no fragment and
 * no user name or password in it (RFC 6749 3.1.2, OAuth 2.1 2.3.1).
 */
export function checkRedirect(uri: string): string {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    throw new BadRequestException(`${uri} is not an address.`);
  }
  const secure =
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  if (!secure) {
    throw new BadRequestException(
      `${uri} must use https, or http only to localhost.`,
    );
  }
  if (url.hash || uri.includes('#') || url.username || url.password) {
    throw new BadRequestException(
      `${uri} must carry no fragment and no user name or password.`,
    );
  }
  return uri;
}
