import { BadRequestException } from '@nestjs/common';

/**
 * Where an AI client may send a person back after they approve linking it to
 * their agent: the rules the owner's list (`AgentAccountService`) is held to,
 * and the match each authorization request (`AgentLinksService`) is held to,
 * which takes only an address on that list or, for a desktop client, one that
 * differs from one on it by its loopback port alone and keeps the same rules.
 */

/** A desktop client's own machine: the only place plain http may go. */
export const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * A place an AI client may send its owner back to: an https address, or http
 * on this machine's loopback (a desktop client's), whole, with no fragment and
 * no user name or password in it (RFC 6749 3.1.2, OAuth 2.1 2.3.1).
 */
export function checkRedirect(uri: string): string {
  const problem = redirectProblem(uri);
  if (problem) throw new BadRequestException(problem);
  return uri;
}

/** Why an address is not one a client may send its owner back to, or null. */
function redirectProblem(uri: string): string | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return `${uri} is not an address.`;
  }
  const secure =
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  if (!secure) return `${uri} must use https, or http only to localhost.`;
  if (url.hash || uri.includes('#') || url.username || url.password) {
    return `${uri} must carry no fragment and no user name or password.`;
  }
  return null;
}

/**
 * The registered address a requested one matches: the same string, or, for a
 * desktop client's loopback address, the same but for the port (RFC 8252 7.3),
 * held to the same rules as the list (no fragment, user name or password).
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
  if (
    want.protocol !== 'http:' ||
    !LOOPBACK.has(want.hostname) ||
    redirectProblem(requested)
  ) {
    return null;
  }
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
