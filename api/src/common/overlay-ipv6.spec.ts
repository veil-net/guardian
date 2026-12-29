import { createHash, randomBytes } from 'node:crypto';

import {
  formatIpv6,
  genesisHexToRootBytes,
  overlayIpv6Deriver,
  overlayIpv6FromGenesisHex,
  overlayIpv6FromRealmAndAnchor,
} from './overlay-ipv6';

const ML_DSA_87_VECTOR = {
  realmId: 'realmu2bskwkpaxef6oynobry5rmivwmwoot6ow54p2kcftff46vnt6uq',
  anchorId: 'anchor2rrelghdwwodlgyonjvtwwlgcfl2n6wvieuklz6j77b7mtivyk4q',
  overlayIpv6: 'fd78:cee2:d50e:7201:7cad:bded:6f5d:7937',
};

const ML_DSA_65_VECTOR = {
  realmId: 'realmqiaqgek6qnnrdc6hwiq4xtzzntlls5atsgrp2vlmzjp2vfz6z5vq',
  anchorId: 'anchorh4bxosvr3y4v7ot5zbclh7qygvnriw6keqvrwhs2wemzp7mxcgga',
  overlayIpv6: 'fdc3:d1e4:6465:fe7b:55b8:e848:faf4:e90',
};

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

function encodeBase32NoPad(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32[(value << (5 - bits)) & 31];
  }
  return out;
}

describe('overlay-ipv6 derivation (frozen anchor KAT vectors)', () => {
  it('matches anchor Suite 1 (ML-DSA-87) KAT vector', () => {
    expect(
      overlayIpv6FromRealmAndAnchor(
        ML_DSA_87_VECTOR.realmId,
        ML_DSA_87_VECTOR.anchorId,
      ),
    ).toBe(ML_DSA_87_VECTOR.overlayIpv6);
  });

  it('matches anchor Suite 2 (ML-DSA-65) KAT vector', () => {
    expect(
      overlayIpv6FromRealmAndAnchor(
        ML_DSA_65_VECTOR.realmId,
        ML_DSA_65_VECTOR.anchorId,
      ),
    ).toBe(ML_DSA_65_VECTOR.overlayIpv6);
  });

  it('infers suite 0x01 (2592 B) and 0x02 (1952 B) from genesis public key hex', () => {
    for (const [suite, len] of [
      [0x01, 2592],
      [0x02, 1952],
    ] as const) {
      const pubKey = randomBytes(len);
      const expectedRoot = createHash('sha3-256')
        .update('veilnet/anchor/id/v1')
        .update(Buffer.from([0x00, suite]))
        .update(pubKey)
        .digest();
      const genesisHex = pubKey.toString('hex');
      expect(genesisHexToRootBytes(genesisHex)).toEqual(expectedRoot);

      const realmId = `realm${encodeBase32NoPad(expectedRoot)}`;
      expect(
        overlayIpv6FromGenesisHex(genesisHex, ML_DSA_87_VECTOR.anchorId),
      ).toBe(overlayIpv6FromRealmAndAnchor(realmId, ML_DSA_87_VECTOR.anchorId));
    }

    expect(genesisHexToRootBytes('deadbeef')).toBeNull();
    expect(genesisHexToRootBytes('not-hex')).toBeNull();
    expect(
      overlayIpv6FromGenesisHex('deadbeef', ML_DSA_87_VECTOR.anchorId),
    ).toBeNull();
  });

  it('rejects malformed or non-canonical realm/anchor identifiers', () => {
    expect(
      overlayIpv6FromRealmAndAnchor('bad', ML_DSA_87_VECTOR.anchorId),
    ).toBeNull();
    expect(
      overlayIpv6FromRealmAndAnchor(ML_DSA_87_VECTOR.realmId, 'bad'),
    ).toBeNull();
    // Flip a trailing padding bit on the last base32 char (non-canonical).
    const last = ML_DSA_87_VECTOR.anchorId.at(-1)!;
    const nonCanonical =
      ML_DSA_87_VECTOR.anchorId.slice(0, -1) + BASE32[BASE32.indexOf(last) ^ 1];
    expect(
      overlayIpv6FromRealmAndAnchor(ML_DSA_87_VECTOR.realmId, nonCanonical),
    ).toBeNull();
  });

  it('rejects non-ASCII Kelvin sign U+212A before lowercasing', () => {
    const kelvinAnchor = ML_DSA_87_VECTOR.anchorId.replace('k', '\u212a');
    expect(kelvinAnchor).not.toBe(ML_DSA_87_VECTOR.anchorId);
    expect(
      overlayIpv6FromRealmAndAnchor(ML_DSA_87_VECTOR.realmId, kelvinAnchor),
    ).toBeNull();

    const kelvinRealm = ML_DSA_87_VECTOR.realmId.replace('k', '\u212a');
    expect(kelvinRealm).not.toBe(ML_DSA_87_VECTOR.realmId);
    expect(
      overlayIpv6FromRealmAndAnchor(kelvinRealm, ML_DSA_87_VECTOR.anchorId),
    ).toBeNull();
  });

  it('overlayIpv6Deriver matches overlayIpv6FromGenesisHex and handles invalid/missing genesis', () => {
    const pubKey = randomBytes(2592);
    const genesisHex = pubKey.toString('hex');
    const derive = overlayIpv6Deriver(genesisHex);
    expect(derive(ML_DSA_87_VECTOR.anchorId)).toBe(
      overlayIpv6FromGenesisHex(genesisHex, ML_DSA_87_VECTOR.anchorId),
    );
    expect(derive(ML_DSA_65_VECTOR.anchorId)).toBe(
      overlayIpv6FromGenesisHex(genesisHex, ML_DSA_65_VECTOR.anchorId),
    );
    expect(derive('bad')).toBeNull();
    expect(overlayIpv6Deriver(null)(ML_DSA_87_VECTOR.anchorId)).toBeNull();
    expect(
      overlayIpv6Deriver('deadbeef')(ML_DSA_87_VECTOR.anchorId),
    ).toBeNull();
  });

  it('formats IPv6 addresses canonically per RFC 5952', () => {
    expect(
      formatIpv6(Buffer.from('fdc3d1e46465fe7b55b8e848faf40e90', 'hex')),
    ).toBe('fdc3:d1e4:6465:fe7b:55b8:e848:faf4:e90');
    expect(formatIpv6(Buffer.alloc(16, 0))).toBe('::');
    expect(
      formatIpv6(Buffer.from('fd000000000000000000000000000001', 'hex')),
    ).toBe('fd00::1');
  });
});
