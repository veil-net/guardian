import { randomBytes } from 'node:crypto';

import {
  adminNodes,
  certAuthorities,
  guardian,
  idpConnectors,
  nodes,
  realms,
  siemForwarders,
  signingKeys,
} from '../database/schema';
import { seal, sealedAt, toSealKey, unseal } from './seal';

/**
 * What matters about sealing is not that it round-trips — it is that the four
 * ways it can go wrong all fail loudly: a key of the wrong size, a value from
 * another key version, a value somebody edited, and a value moved to another
 * row or column.
 */

const key = toSealKey(randomBytes(32).toString('base64'), 1);
/** A node's compartments, which its every renewal carries. */
const at = sealedAt(nodes.taints, 'anchorabc');

describe('toSealKey', () => {
  it('refuses a key that is not 32 bytes', () => {
    // Checked at boot rather than at first use: a short key is a configuration
    // mistake, and finding it when the first realm is created — after the
    // operator has left believing the deployment healthy — is the worse moment.
    expect(() => toSealKey(randomBytes(16).toString('base64'), 1)).toThrow(
      /32 bytes, got 16/,
    );
  });

  it('accepts base64url, which is what setup.sh generates', () => {
    const urlSafe = randomBytes(32)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    expect(toSealKey(urlSafe, 1).key).toHaveLength(32);
  });
});

describe('seal / unseal', () => {
  it('round-trips a realm secret', () => {
    const secret = randomBytes(32);

    expect(unseal(seal(secret, key, at), key, at)).toEqual(secret);
  });

  it('never repeats an IV, so the same value seals differently each time', () => {
    // GCM loses both confidentiality and authenticity if an IV repeats under
    // one key, which is why it is generated rather than derived.
    const secret = randomBytes(32);
    const ivs = new Set(
      Array.from({ length: 50 }, () => seal(secret, key, at).iv),
    );

    expect(ivs.size).toBe(50);
  });

  it('refuses a value sealed under another key version', () => {
    const sealed = seal(randomBytes(32), key, at);
    const rotated = toSealKey(key.key.toString('base64'), 2);

    // Rotation is not implemented. What the version buys today is that the
    // failure names the reason rather than reading as corruption.
    expect(() => unseal(sealed, rotated, at)).toThrow(/key version 1/);
  });

  it('refuses a value that was edited', () => {
    const sealed = seal(randomBytes(32), key, at);
    const tampered = { ...sealed, ct: randomBytes(32).toString('base64') };

    // The GCM tag is what makes this a refusal rather than plausible garbage.
    expect(() => unseal(tampered, key, at)).toThrow();
  });

  it('refuses a value whose tag was cut short', () => {
    const sealed = seal(randomBytes(32), key, at);
    const truncated = {
      ...sealed,
      tag: Buffer.from(sealed.tag, 'base64').subarray(0, 4).toString('base64'),
    };

    expect(() => unseal(truncated, key, at)).toThrow();
  });

  it('refuses a value from a different key entirely', () => {
    const sealed = seal(randomBytes(32), key, at);
    const other = toSealKey(randomBytes(32).toString('base64'), 1);

    expect(() => unseal(sealed, other, at)).toThrow();
  });

  // Sealed with no place, a node's compartments copied onto another node's row
  // opened there, and moved it into them at its next renewal.
  it('refuses a value moved to another row or another column', () => {
    const secret = randomBytes(32);
    const sealed = seal(secret, key, at);

    expect(unseal(sealed, key, at)).toEqual(secret);
    expect(() =>
      unseal(sealed, key, sealedAt(nodes.taints, 'anchorxyz')),
    ).toThrow();
    expect(() =>
      unseal(sealed, key, sealedAt(nodes.taintGrant, 'anchorabc')),
    ).toThrow();
  });
});

describe('sealedAt', () => {
  // Every value a deployment holds was sealed for these words: a change to
  // them leaves each one unopenable. They are the column's table and name in
  // SQL, so a property renamed in schema.ts changes none.
  it('names each sealed column by its table and its name in SQL, then the row', () => {
    expect([
      sealedAt(guardian.renewalToken, 'guardian'),
      sealedAt(guardian.telemetrySecret, 'guardian'),
      sealedAt(realms.rootSeed, 'realmabc'),
      sealedAt(nodes.identitySeed, 'anchorabc'),
      sealedAt(nodes.renewalSecret, 'anchorabc'),
      sealedAt(nodes.collectorSecret, 'anchorabc'),
      sealedAt(nodes.dataS3SecretSealed, 'anchorabc'),
      sealedAt(nodes.taints, 'anchorabc'),
      sealedAt(nodes.taintGrant, 'anchorabc'),
      sealedAt(adminNodes.identitySeed, 'anchorabc'),
      sealedAt(certAuthorities.passphrase, 'issuing'),
      sealedAt(signingKeys.privateKey, 'ab12'),
      sealedAt(idpConnectors.sealedClientSecret, 'idp-1'),
      sealedAt(idpConnectors.sealedWebhookSecret, 'idp-1'),
      sealedAt(idpConnectors.sealedScimToken, 'idp-1'),
      sealedAt(siemForwarders.sealedAuthToken, 'siem-1'),
    ]).toEqual([
      'guardian.renewal_token/guardian',
      'guardian.telemetry_secret/guardian',
      'realms.root_seed/realmabc',
      'nodes.identity_seed/anchorabc',
      'nodes.renewal_secret/anchorabc',
      'nodes.collector_secret/anchorabc',
      'nodes.data_s3_secret_sealed/anchorabc',
      'nodes.taints/anchorabc',
      'nodes.taint_grant/anchorabc',
      'admin_nodes.identity_seed/anchorabc',
      'cert_authorities.passphrase/issuing',
      'signing_keys.private_key/ab12',
      'idp_connectors.sealed_client_secret/idp-1',
      'idp_connectors.sealed_webhook_secret/idp-1',
      'idp_connectors.sealed_scim_token/idp-1',
      'siem_forwarders.sealed_auth_token/siem-1',
    ]);
  });
});
