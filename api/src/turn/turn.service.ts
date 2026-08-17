import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import guardianConfig from '../config/guardian.config';

/**
 * ICE server configuration for conflux clients, with ephemeral TURN
 * credentials.
 *
 * VeilNet's data path is WebRTC, so a client needs a STUN server to learn its
 * own reflexive address and -- when both ends are behind a NAT that will not
 * cooperate -- a TURN server to relay through. Running both locally is what
 * makes a self-hosted VeilNet independent: nothing in the data path resolves to
 * a third party.
 *
 * **TURN credentials are minted, not configured.** coturn's `use-auth-secret`
 * mode has no user database: the deployment shares one secret with this API,
 * and a valid credential is any username of the form `<expiry>:<name>` paired
 * with its HMAC under that secret. So a credential can be handed out per
 * client, expires on its own, and needs no write anywhere -- coturn verifies it
 * arithmetically and has never heard of the client.
 *
 * The name in the username is the conflux credential's id, which puts a
 * relayed session in coturn's log next to the credential that authorised it.
 */

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface IceConfiguration {
  iceServers: IceServer[];
  /** When the TURN credential above stops working. Null when TURN is off. */
  expiresAt: string | null;
}

@Injectable()
export class TurnService {
  constructor(
    @Inject(guardianConfig.KEY)
    private readonly config: ConfigType<typeof guardianConfig>,
  ) {}

  /** Whether a public host is configured at all. */
  get available(): boolean {
    return this.config.turn.publicHost.length > 0;
  }

  /**
   * One ICE configuration, valid from now.
   *
   * STUN is listed unconditionally and unauthenticated -- a binding request
   * carries nothing worth protecting, and requiring credentials for it would
   * only add a failure mode. TURN appears only when a secret is mounted,
   * because a TURN URL without a working credential is worse than no TURN URL:
   * the client spends its ICE gathering timeout on it before failing over.
   */
  configuration(name: string): IceConfiguration {
    const { publicHost, port, tlsPort, authSecret, credentialTtlSeconds } =
      this.config.turn;

    if (!publicHost) return { iceServers: [], expiresAt: null };

    const iceServers: IceServer[] = [{ urls: [`stun:${publicHost}:${port}`] }];

    if (!authSecret) return { iceServers, expiresAt: null };

    const expiry = Math.floor(Date.now() / 1000) + credentialTtlSeconds;
    const username = `${expiry}:${name}`;

    iceServers.push({
      urls: [
        `turn:${publicHost}:${port}?transport=udp`,
        `turn:${publicHost}:${port}?transport=tcp`,
        `turns:${publicHost}:${tlsPort}?transport=tcp`,
      ],
      username,
      // HMAC-SHA1 is not a choice -- it is what coturn's REST credential scheme
      // specifies, and both ends must compute the same thing. It remains an
      // approved HMAC construction under SP 800-131A: the SHA-1 weaknesses that
      // retired it for signatures are collision attacks, which do not apply to
      // a keyed MAC. See docs/fips.md.
      credential: createHmac('sha1', authSecret)
        .update(username)
        .digest('base64'),
    });

    return {
      iceServers,
      expiresAt: new Date(expiry * 1000).toISOString(),
    };
  }
}
