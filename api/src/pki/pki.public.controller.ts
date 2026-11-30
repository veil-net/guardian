import { Controller, Get, Param, StreamableFile } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { Public } from '../auth/decorators';
import { attachment } from '../common/files';
import { addressTracker } from '../common/throttle';
import { PkiService } from './pki.service';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Where whoever relies on a certificate from here fetches what checks it: each
 * authority's revocation lists, and its CA certificates. The URL of the issuing
 * CA's list is written into every certificate it issues (its CRL distribution
 * point), so it is reachable without a session, through caddy, as the renewal
 * route is (`caddy/Caddyfile`, `@ca`).
 *
 * **Public, and nothing in it is a secret.** A CRL and a CA certificate are
 * published by design (RFC 5280): signed by the CA, readable by anyone, and of
 * use only to check what the CA signed. A list is served as RFC 5280 asks over
 * HTTP, one DER CRL (`application/pkix-crl`). Answered from the database, never
 * signed on request, so a caller can make this read and nothing else.
 *
 * Throttled, as the node renewal route an unauthenticated caller can reach is: a
 * relying party fetches a list once per its next update, and sixty a minute from
 * one address is far more than a site of them behind one NAT needs. By the
 * address alone, where that one counts each node apart: a bearer, which nothing
 * here reads, buys no count of its own.
 */
@Controller('ca/:slug')
@Public()
@Throttle({ default: { limit: 60, ttl: 60_000, getTracker: addressTracker } })
export class PkiPublicController {
  constructor(private readonly pki: PkiService) {}

  /** The issuing CA's list: the one every certificate here names. */
  @Get('ca.crl')
  async crl(@Param('slug') slug: string): Promise<StreamableFile> {
    return attachment(await this.pki.publicFile(slugOf(slug), 'crl'));
  }

  /** The root's list, of the issuing CA, with two tiers. */
  @Get('root.crl')
  async rootCrl(@Param('slug') slug: string): Promise<StreamableFile> {
    return attachment(await this.pki.publicFile(slugOf(slug), 'root-crl'));
  }

  @Get('chain.pem')
  async chain(@Param('slug') slug: string): Promise<StreamableFile> {
    return attachment(await this.pki.publicFile(slugOf(slug), 'chain'));
  }

  @Get('root.pem')
  async root(@Param('slug') slug: string): Promise<StreamableFile> {
    return attachment(await this.pki.publicFile(slugOf(slug), 'root'));
  }
}

/** A slug, or one that matches nothing. */
function slugOf(value: string): string {
  return SLUG.test(value) ? value : '-';
}
