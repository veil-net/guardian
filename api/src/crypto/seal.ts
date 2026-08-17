import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM sealing, for the few secrets this deployment holds at rest.
 *
 * Today that is one thing: a realm's secret, which is handed to every conflux
 * node in the realm and used to encrypt message headers between them. It is
 * generated here, sealed into the database, and unsealed only when credentials
 * are issued — so a reader of the `realms` table has ciphertext rather than the
 * key that reads a realm's traffic.
 *
 * **This is not how tokens are stored.** A conflux node's token is *hashed*,
 * because nothing needs to reproduce it. A realm secret is sealed because
 * everything in the realm has to be given the same value, so it must survive
 * the round trip — which is exactly the distinction between the two.
 *
 * GCM rather than CBC: the tag authenticates the ciphertext, so a tampered row
 * fails to open rather than decrypting to something plausible. A fresh 96-bit
 * IV per seal, which is what GCM requires — reusing one under the same key
 * loses both confidentiality and authenticity, so it is generated and never
 * derived.
 *
 * AES-GCM runs inside the validated provider on the FIPS base, so this adds
 * nothing to the exception register — see docs/fips.md.
 */

/**
 * A sealed value, as stored.
 *
 * `v` is the key version, carried so that a value sealed under an older key is
 * recognisable rather than merely undecryptable. Rotation is not implemented —
 * what this buys today is that the failure names the reason.
 */
export interface Sealed {
  v: number;
  iv: string;
  tag: string;
  ct: string;
}

export interface SealKey {
  key: Buffer;
  version: number;
}

/**
 * Reads a base64 key and refuses anything that is not 32 bytes.
 *
 * Checked at boot rather than at first use: a short key is a configuration
 * mistake, and finding it when the first realm is created — after the operator
 * has left the deployment believing it healthy — is the worse moment.
 */
export function toSealKey(base64: string, version: number): SealKey {
  const key = Buffer.from(base64, 'base64');
  if (key.length !== 32) {
    throw new Error(
      `Realm secret key must decode to 32 bytes, got ${key.length}. Generate one with: openssl rand -base64 32`,
    );
  }

  return { key, version };
}

export function seal(plaintext: Buffer, { key, version }: SealKey): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);

  return {
    v: version,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
  };
}

export function unseal(sealed: Sealed, { key, version }: SealKey): Buffer {
  if (sealed.v !== version) {
    throw new Error(
      `Value was sealed with key version ${sealed.v}; this instance holds version ${version}`,
    );
  }

  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(sealed.iv, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));

  return Buffer.concat([
    decipher.update(Buffer.from(sealed.ct, 'base64')),
    decipher.final(),
  ]);
}
