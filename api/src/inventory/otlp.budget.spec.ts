import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { exportLogs, observedFlow } from '../testing/otlp';
import { OTLP_BODY_LIMIT } from './otlp.body';
import { MAX_OFFERED } from './otlp.logs';

/**
 * The collector's `logs/inventory` pipeline against the API's body limit:
 * read from collector/config.yaml itself, so neither side can move alone.
 *
 * **The worst record is built from what anchor can write**, not guessed at
 * (anchor's `otelbridge/records.go`, `internal/inspect/tls.go` and `ssh.go`).
 * Whoever talks to an observed host, or answers it, chooses the TLS server
 * name, which anchor writes into two attributes, and every list a ClientHello
 * carries (up to `maxHandshake`, 16 KiB); an SSH peer chooses its software
 * line, its KEXINIT's names and the methods agreed from them (up to `maxSSH`,
 * 16 KiB). A local user chooses a process's name and a cgroup's path. Nothing
 * in anchor bounds a list's length or checks a string's bytes, so the bound is
 * the collector's: each list cut to its first entries, a list of the client's
 * own strings dropped past a length, control characters stripped from every
 * string and each cut to 1 KB, and the batch's size.
 */
const config = readFileSync(
  join(__dirname, '..', '..', '..', 'collector', 'config.yaml'),
  'utf8',
);
const P = 'anchor.observed_flow.';
const at = (pattern: RegExp) => Number(pattern.exec(config)?.[1]);

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The most records one request to the API holds. */
const BATCH = at(/batch\/inventory:[\s\S]*?send_batch_max_size: (\d+)/);
const BATCH_SIZE = at(/batch\/inventory:[\s\S]*?send_batch_size: (\d+)/);

/** Every list a client offers: each is cut, in `transform/records`. */
const LISTS = [
  'tls.client.supported_ciphers',
  `${P}tls.supported_groups`,
  `${P}tls.key_share_groups`,
  `${P}tls.signature_schemes`,
  `${P}tls.alpn`,
  `${P}ssh.client_kex`,
] as const;
/** Those whose entries are the client's own strings, not anchor's names for a code point. */
const RAW_LISTS = [`${P}tls.alpn`, `${P}ssh.client_kex`] as const;

const path = (key: string) => escape(`attributes["${key}"]`);
/** The `delete_index` that keeps a list's first N, and N. */
const cutOf = (key: string) => {
  const statement = new RegExp(
    `delete_index\\(${path(key)}, (\\d+), Len\\(${path(key)}\\)\\) where Len\\(${path(key)}\\) > \\1`,
  );
  const match = statement.exec(config);
  return { n: Number(match?.[1]), index: match?.index ?? -1 };
};
/** The `delete_key` that drops a list past a length of its JSON, and the length. */
const guardOf = (key: string) => {
  const statement = new RegExp(
    `delete_key\\(attributes, "${escape(key)}"\\) where Len\\(String\\(${path(key)}\\)\\) > (\\d+)`,
  );
  const match = statement.exec(config);
  return { n: Number(match?.[1]), index: match?.index ?? -1 };
};

/** What `transform/inventory` cuts every string attribute to, in bytes, once its control characters are stripped. */
const CUT = at(
  /transform\/inventory:[\s\S]*?- replace_all_patterns\(attributes, "value", "\[\[:cntrl:\]\]", ""\)\s*\n\s*- truncate_all\(attributes, (\d+)\)/,
);

/** The longest name anchor gives a suite (inspect/suites.go, IANA's), 45 characters. */
const LONGEST_SUITE = 'TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256';
/** The longest name anchor gives a group (inspect/registry.go, `tlsGroups`), 31; one it does not know is `0x%04x`. */
const LONGEST_GROUP = 'arbitrary_explicit_prime_curves';
/**
 * The longest name anchor gives a signature scheme: crypto/tls's, 22 (its own
 * post-quantum ones are 17 at most, one it does not know `0x%04x`).
 */
const LONGEST_SCHEME = 'ECDSAWithP521AndSHA512';

/**
 * A string at the cut, of the character that costs the most JSON once
 * control characters are gone: `"`, written `\"`. Each byte is two.
 */
const QUOTED = (cut: number) => '"'.repeat(cut);

/**
 * Bytes of `value` as the collector's exporter writes it. pdata's JSON is
 * jsoniter's, HTML not escaped: a control character is `\u00XX` but for
 * `\t`, `\n` and `\r`, where `JSON.stringify` also writes `\b` and `\f` in two.
 */
function exporterBytes(value: unknown): number {
  const json = JSON.stringify(value).replace(
    /\\(["\\/bfnrtu])/g,
    (escaped, c: string) =>
      c === 'b' ? '\\u0008' : c === 'f' ? '\\u000c' : escaped,
  );
  return Buffer.byteLength(json);
}

/**
 * Bytes of a list as Go's encoding/json writes it, which is what OTTL's
 * `String` makes of a list (`json.Marshal`), so what a guard measures:
 * `JSON.stringify`'s, but for `<`, `>`, `&`, U+2028 and U+2029, which Go
 * writes as `\u` escapes.
 */
function goJsonBytes(list: string[]): number {
  const json = JSON.stringify(list).replace(
    /[<>&\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
  return Buffer.byteLength(json);
}

/**
 * The list of a client's own strings that costs the exporter the most JSON and
 * still passes the guard: as many entries as the cut keeps, each one more
 * `{"stringValue":""}` (19 bytes) for 3 bytes of the guard's JSON, then
 * backspaces, 6 bytes each (`\u0008`) for the guard's 2 (`\b`).
 */
function worstRawList(count: number, guard: number): string[] {
  const list = Array.from({ length: count }, () => '');
  for (let i = 0; goJsonBytes(list) + 2 <= guard; i++) list[i % count] += '\b';
  return list;
}

const repeat = (n: number, name: string) =>
  Array.from({ length: n }, () => name);

/** What a TLS record carries, which an SSH record does not. */
const TLS_ONLY = [
  'tls.protocol.name',
  'tls.client.supported_ciphers',
  `${P}tls.supported_groups`,
  `${P}tls.key_share_groups`,
  `${P}tls.signature_schemes`,
  `${P}tls.alpn`,
  `${P}tls.ech`,
  'tls.resumed',
  'tls.client.server_name',
  'tls.protocol.version',
  'tls.cipher',
  'tls.curve',
];

/**
 * The two worst records anchor can write, past the collector: a TLS flow's
 * and an SSH flow's (a stream is one or the other, inspect/stream.go `Facts`).
 * Every string someone other than anchor chose is at the cut and all `"`.
 */
function worstRecords() {
  const quoted = QUOTED(CUT);
  const local = {
    'user.name': quoted,
    'process.executable.name': quoted,
    [`${P}unit`]: quoted,
  };
  const tls = observedFlow({
    ...local,
    'server.address': quoted,
    'tls.client.server_name': quoted,
    'tls.cipher': LONGEST_SUITE,
    'tls.curve': LONGEST_GROUP,
    'tls.client.supported_ciphers': repeat(cutOf(LISTS[0]).n, LONGEST_SUITE),
    [`${P}tls.supported_groups`]: repeat(cutOf(LISTS[1]).n, LONGEST_GROUP),
    [`${P}tls.key_share_groups`]: repeat(cutOf(LISTS[2]).n, LONGEST_GROUP),
    [`${P}tls.signature_schemes`]: repeat(cutOf(LISTS[3]).n, LONGEST_SCHEME),
    [`${P}tls.alpn`]: worstRawList(
      cutOf(RAW_LISTS[0]).n,
      guardOf(RAW_LISTS[0]).n,
    ),
    [`${P}tls.certificate.public_key`]: 'ml-dsa-87',
    [`${P}tls.certificate.key_bits`]: 4096,
    [`${P}tls.certificate.signature`]: 'SHA512-RSAPSS',
  });
  const ssh = observedFlow({
    ...Object.fromEntries(TLS_ONLY.map((key) => [key, undefined])),
    ...local,
    'server.address': quoted,
    [`${P}protocol`]: 'ssh',
    // The method agreed is the kex's name, written twice.
    [`${P}group`]: quoted,
    [`${P}ssh.kex`]: quoted,
    [`${P}ssh.host_key`]: quoted,
    [`${P}ssh.cipher`]: quoted,
    [`${P}ssh.client_software`]: quoted,
    [`${P}ssh.server_software`]: quoted,
    [`${P}ssh.client_kex`]: worstRawList(
      cutOf(RAW_LISTS[1]).n,
      guardOf(RAW_LISTS[1]).n,
    ),
  });
  return { tls, ssh };
}

/** A full batch of `record`, each from a node of its own: one resource each, the most framing. */
function fullBatch(record: Record<string, unknown>) {
  return {
    resourceLogs: Array.from({ length: BATCH }, (_, i) => {
      const id = `6f1c2a5e-0000-4000-8000-${i.toString().padStart(12, '0')}`;
      return (exportLogs({ id }, [record]).resourceLogs as unknown[])[0];
    }),
  };
}

describe('the collector’s batches to the API', () => {
  it('cuts every list a client offers to its first entries, the number the API keeps, rather than dropping it', () => {
    for (const key of LISTS) {
      expect({ key, n: cutOf(key).n }).toEqual({ key, n: MAX_OFFERED });
    }
    expect(config).not.toMatch(
      /delete_key\(attributes, "tls\.client\.supported_ciphers"\)/,
    );
  });

  it('drops a list of the client’s own strings only once it is cut, and only past a length', () => {
    for (const key of RAW_LISTS) {
      const guard = guardOf(key);
      expect({ key, guard: guard.n }).toEqual({ key, guard: 1024 });
      expect(guard.index).toBeGreaterThan(cutOf(key).index);
    }
    // A client's ordinary lists pass: a browser's ALPN, OpenSSH 10's kex.
    expect(goJsonBytes(['h2', 'http/1.1'])).toBeLessThan(1024);
    const openssh = [
      'mlkem768x25519-sha256',
      'sntrup761x25519-sha512',
      'sntrup761x25519-sha512@openssh.com',
      'curve25519-sha256',
      'curve25519-sha256@libssh.org',
      'ecdh-sha2-nistp256',
      'ecdh-sha2-nistp384',
      'ecdh-sha2-nistp521',
      'diffie-hellman-group-exchange-sha256',
      'diffie-hellman-group16-sha512',
      'diffie-hellman-group18-sha512',
      'diffie-hellman-group14-sha256',
    ];
    expect(goJsonBytes(openssh) * 2).toBeLessThan(1024);
  });

  it('strips control characters from every string before cutting it, and cuts before batching', () => {
    expect(CUT).toBe(1024);
    const pipeline =
      /logs\/inventory:\s*\n\s*receivers: \[otlp\]\s*\n\s*processors: \[([^\]]*)\]/.exec(
        config,
      )?.[1];
    expect(pipeline?.split(', ').slice(-3)).toEqual([
      'transform/records',
      'transform/inventory',
      'batch/inventory',
    ]);
    // The worst string is then 2 bytes of JSON a byte, where a control
    // character would have been 6.
    expect(exporterBytes(QUOTED(CUT))).toBe(2 * CUT + 2);
    expect(exporterBytes('\u0001'.repeat(CUT))).toBe(6 * CUT + 2);
  });

  it('keeps a full batch of the worst records anchor can write under half the API’s body limit', () => {
    expect(BATCH).toBeGreaterThan(0);
    expect(BATCH_SIZE).toBeLessThanOrEqual(BATCH);
    const { tls, ssh } = worstRecords();
    // Each raw list is the most the guard lets through.
    for (const [record, key] of [
      [tls, `${P}tls.alpn`],
      [ssh, `${P}ssh.client_kex`],
    ] as const) {
      const attributes = record.attributes as {
        key: string;
        value: { arrayValue: { values: { stringValue: string }[] } };
      }[];
      const list = attributes
        .find((a) => a.key === key)!
        .value.arrayValue.values.map((v) => v.stringValue);
      expect(list).toHaveLength(MAX_OFFERED);
      expect(goJsonBytes(list)).toBeLessThanOrEqual(guardOf(key).n);
      expect(goJsonBytes(list) + 2).toBeGreaterThan(guardOf(key).n);
    }
    for (const record of [tls, ssh]) {
      const bytes = exporterBytes(fullBatch(record));
      // Half at most: pdata's own marshaller writes these batches to the byte
      // as `exporterBytes` counts them (checked against contrib v0.166.0), so
      // the other half is room for anchor to come to write more: a longer
      // name for a group or a scheme, a string or a list more.
      expect(bytes).toBeLessThan(OTLP_BODY_LIMIT / 2);
    }
  });
});
