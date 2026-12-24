import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createVerify } from 'node:crypto';
import { eq } from 'drizzle-orm';
import jwksRsa from 'jwks-rsa';

import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { DRIZZLE, type Database } from '../database/database.module';
import { idpRealmSettings, realms } from '../database/schema';
import { IdpService } from './idp.service';
import { validateHttpsEndpointUrl } from './idp.url';

const ALLOWED_JWT_ALGS = new Set(['RS256', 'RS384', 'ES256', 'ES384']);

function b64urlDecode(s: string): Buffer {
  const normalized = s.replace(/-/g, '+').replace(/_/g, '/');
  const pad = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(pad), 'base64');
}

function nodeDigestForAlg(alg: string): string {
  switch (alg) {
    case 'RS256':
    case 'ES256':
      return 'SHA256';
    case 'RS384':
    case 'ES384':
      return 'SHA384';
    default:
      throw new UnauthorizedException(`Unsupported JWT algorithm: ${alg}`);
  }
}

/**
 * Optional OIDC Workload Identity JWT exchange allowing Azure Managed
 * Identity, AWS IAM, or Kubernetes service accounts to commission or renew a
 * node within a pre-authorized sub-realm and taint allowlist. Disabled unless
 * both `GUARDIAN_IDP_CONNECTORS=on` and the realm explicitly enables
 * `workloadIdentityEnabled`.
 */
@Injectable()
export class WorkloadIdentityService {
  private readonly jwksClients = new Map<string, jwksRsa.JwksClient>();

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly idp: IdpService,
    private readonly nodes: ConfluxNodeService,
  ) {}

  private jwksClient(jwksUrl: string): jwksRsa.JwksClient {
    let client = this.jwksClients.get(jwksUrl);
    if (!client) {
      const err = validateHttpsEndpointUrl(jwksUrl, 'workloadJwksUrl');
      if (err) throw new BadRequestException(err);
      client = jwksRsa({
        jwksUri: jwksUrl,
        cache: true,
        cacheMaxEntries: 10,
        cacheMaxAge: 600_000,
        rateLimit: true,
        jwksRequestsPerMinute: 10,
        timeout: 10_000,
      });
      this.jwksClients.set(jwksUrl, client);
    }
    return client;
  }

  private async verifyWorkloadJwt(
    authHeader: string | undefined,
    realmId: string,
  ): Promise<{
    sub: string;
    realm: typeof realms.$inferSelect;
    settings: typeof idpRealmSettings.$inferSelect;
  }> {
    this.idp.assertEnabled();
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Bearer workload JWT is required.');
    }
    const token = authHeader.slice('Bearer '.length).trim();
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new UnauthorizedException('Malformed workload JWT.');
    }

    const [realm] = await this.db
      .select()
      .from(realms)
      .where(eq(realms.id, realmId))
      .limit(1);
    if (!realm || realm.status !== 'active') {
      throw new NotFoundException('Active realm not found.');
    }
    const [settings] = await this.db
      .select()
      .from(idpRealmSettings)
      .where(eq(idpRealmSettings.realmId, realmId))
      .limit(1);
    if (
      !settings ||
      !settings.workloadIdentityEnabled ||
      !settings.workloadIssuerUrl ||
      !settings.workloadAudience ||
      !settings.workloadJwksUrl
    ) {
      throw new ForbiddenException(
        'Workload identity federation is not enabled for this realm.',
      );
    }

    let header: { alg?: string; kid?: string };
    let payload: Record<string, unknown>;
    try {
      header = JSON.parse(b64urlDecode(parts[0]).toString('utf8')) as {
        alg?: string;
        kid?: string;
      };
      payload = JSON.parse(b64urlDecode(parts[1]).toString('utf8')) as Record<
        string,
        unknown
      >;
    } catch {
      throw new UnauthorizedException('Invalid workload JWT encoding.');
    }
    if (!header.alg || !ALLOWED_JWT_ALGS.has(header.alg) || !header.kid) {
      throw new UnauthorizedException('Unsupported workload JWT header.');
    }

    const key = await this.jwksClient(settings.workloadJwksUrl).getSigningKey(
      header.kid,
    );
    const pem = key.getPublicKey();
    const verifier = createVerify(nodeDigestForAlg(header.alg));
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    const sig = b64urlDecode(parts[2]);
    const valid = header.alg.startsWith('ES')
      ? verifier.verify({ key: pem, dsaEncoding: 'ieee-p1363' }, sig)
      : verifier.verify(pem, sig);
    if (!valid) {
      throw new UnauthorizedException(
        'Workload JWT signature verification failed.',
      );
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.iss !== settings.workloadIssuerUrl) {
      throw new UnauthorizedException('Workload JWT issuer mismatch.');
    }
    const aud = payload.aud;
    const audMatches =
      aud === settings.workloadAudience ||
      (Array.isArray(aud) && aud.includes(settings.workloadAudience));
    if (!audMatches) {
      throw new UnauthorizedException('Workload JWT audience mismatch.');
    }
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
      throw new UnauthorizedException('Workload JWT has expired.');
    }
    if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 60) {
      throw new UnauthorizedException('Workload JWT is not yet valid.');
    }
    if (typeof payload.sub !== 'string' || !payload.sub.trim()) {
      throw new UnauthorizedException('Workload JWT is missing sub claim.');
    }
    return { sub: payload.sub.trim(), realm, settings };
  }

  async commission(
    authHeader: string | undefined,
    body: {
      realmId: string;
      name: string;
      description?: string;
      taints?: string[];
    },
  ) {
    const { sub, realm, settings } = await this.verifyWorkloadJwt(
      authHeader,
      body.realmId,
    );
    if (realm.parentRealmId === null) {
      throw new ForbiddenException(
        'Workload identity commissioning is restricted to sub-realms.',
      );
    }
    const requestedTaints = [
      ...new Set((body.taints ?? []).map((t) => t.trim()).filter(Boolean)),
    ];
    const allowed = new Set(settings.workloadAllowedTaints ?? []);
    if (requestedTaints.some((t) => !allowed.has(t))) {
      throw new ForbiddenException(
        'Requested compartments exceed workloadAllowedTaints for this realm.',
      );
    }
    const taints = requestedTaints.length > 0 ? requestedTaints : [...allowed];
    const role = settings.workloadDefaultRole;
    return this.nodes.commission({
      realm,
      name: body.name.trim(),
      description: body.description?.trim() || `Workload identity (${sub})`,
      taints,
      gateway: role === 'gateway',
      observer: role === 'observer',
      issuedBy: { subject: `workload:${sub}`, username: sub },
    });
  }

  async renew(
    authHeader: string | undefined,
    body: {
      realmId: string;
      nodeId: string;
      secret: string;
      anchorId: string;
    },
    sourceAddr: string | null,
  ) {
    await this.verifyWorkloadJwt(authHeader, body.realmId);
    return this.nodes.renew(
      body.nodeId,
      body.secret,
      body.anchorId,
      sourceAddr,
    );
  }
}
