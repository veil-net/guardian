import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  dataOpRecord,
  exportLogs,
  observedFlow,
  observedProbe,
  refusedRecord,
} from '../testing/otlp';
import { OTLP_BODY_LIMIT } from './otlp.body';
import {
  MAX_ADDRESS_SAMPLE,
  MAX_OFFERED,
  MAX_PAYLOAD_SAMPLE,
  MAX_PORT_SAMPLE,
  MAX_PROBE_DETAIL,
  OFFERED_COUNT,
  OFFERED_LISTS,
  TCP_FLAGS,
} from './otlp.logs';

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
 * own strings cut further while it is past a length, down to one entry and
 * that entry cut short (on a UTF-8 boundary) while it still is, never
 * dropped, control characters stripped from every string and
 * each cut to 1 KB, and the batch's size.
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

/**
 * Every list a client offers: each is cut, and counted, in
 * `transform/records`. The API's own list, so the collector, this budget and
 * the store read one.
 */
const LISTS = OFFERED_LISTS;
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
/**
 * The `delete_index`es that cut a list further while its JSON is past a
 * length, in the order they run: each N, the length, and where it stands.
 */
const trimsOf = (key: string) =>
  [
    ...config.matchAll(
      new RegExp(
        `delete_index\\(${path(key)}, (\\d+), Len\\(${path(key)}\\)\\) where Len\\(${path(key)}\\) > \\1 and Len\\(String\\(${path(key)}\\)\\) > (\\d+)`,
        'g',
      ),
    ),
  ].map((m) => ({ n: Number(m[1]), guard: Number(m[2]), index: m.index }));
/**
 * The `set`s that cut a one-entry list's entry while its JSON is past a
 * length, in the order they run: each cut in bytes (on a UTF-8 boundary),
 * the length, and where it stands.
 */
const entryCutsOf = (key: string) => {
  const entry = escape(`attributes["${key}"][0]`);
  return [
    ...config.matchAll(
      new RegExp(
        `set\\(${entry}, Substring\\(${entry}, 0, (\\d+), true\\)\\) where Len\\(${path(key)}\\) == 1 and Len\\(${entry}\\) > \\1 and Len\\(String\\(${path(key)}\\)\\) > (\\d+)`,
        'g',
      ),
    ),
  ].map((m) => ({ n: Number(m[1]), guard: Number(m[2]), index: m.index }));
};
/** The `delete_key` backstop that drops a list still past a length of its JSON, and the length. */
const guardOf = (key: string) => {
  const statement = new RegExp(
    `delete_key\\(attributes, "${escape(key)}"\\) where Len\\(String\\(${path(key)}\\)\\) > (\\d+)`,
  );
  const match = statement.exec(config);
  return { n: Number(match?.[1]), index: match?.index ?? -1 };
};

/** Where the collector keeps how many entries a client offered of a list it cuts. */
const COUNT = OFFERED_COUNT;
/** The `set` that keeps a list's length before it is cut, its condition, and where it stands. */
const countOf = (key: string) => {
  const statement = new RegExp(
    `set\\(${escape(`attributes["${COUNT}${key}"]`)}, Len\\(${path(key)}\\)\\) where (.*)$`,
    'm',
  );
  const match = statement.exec(config);
  return { where: match?.[1], index: match?.index ?? -1 };
};
/**
 * The statement that deletes whatever a sender wrote under guardian's names,
 * found only as `transform/records`' first statement (the processor that
 * counts, in `logs/inventory`), and where it stands; -1 elsewhere.
 */
const SCRUB = (() => {
  const match =
    /transform\/records:\s*\n\s*error_mode: silent\s*\n\s*log_statements:\s*\n\s*- context: log\s*\n\s*statements:\s*\n\s*- (delete_matching_keys\(attributes, "\^guardian\\\\\.offered\\\\\."\))/.exec(
      config,
    );
  return match ? match.index + match[0].length - match[1].length : -1;
})();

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
 * Bytes of a list as OTTL's `String` writes it (goccy/go-json's `Marshal`,
 * with encoding/json's defaults), so what a guard measures: `JSON.stringify`'s,
 * but for `<`, `>`, `&`, U+2028 and U+2029, which it writes as `\u` escapes.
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

/** A string's first `bytes` of UTF-8, cut back to a character's start: OTTL's `Substring(…, true)`. */
function utf8Cut(s: string, bytes: number): string {
  const b = Buffer.from(s, 'utf8');
  if (b.length <= bytes) return s;
  let end = bytes;
  while (end > 0 && (b[end] & 0xc0) === 0x80) end--;
  return b.subarray(0, end).toString('utf8');
}

/**
 * What `transform/records` leaves of a list of the client's own strings, as
 * its statements run: its first entries, then fewer while its JSON is past
 * the guard, then its one entry cut while it still is; nothing only if the
 * backstop still finds it past the guard.
 */
function collectorKeeps(key: string, offered: string[]): string[] | undefined {
  let list = offered.slice(0, cutOf(key).n);
  for (const trim of trimsOf(key)) {
    if (list.length > trim.n && goJsonBytes(list) > trim.guard) {
      list = list.slice(0, trim.n);
    }
  }
  for (const cut of entryCutsOf(key)) {
    const [entry] = list;
    if (
      list.length === 1 &&
      Buffer.byteLength(entry) > cut.n &&
      goJsonBytes(list) > cut.guard
    ) {
      list = [utf8Cut(entry, cut.n)];
    }
  }
  return goJsonBytes(list) > guardOf(key).n ? undefined : list;
}

/** How many entries `transform/records` says a client offered of a list: only where it changes the list. */
function collectorCounts(key: string, offered: string[]): number | undefined {
  const kept = collectorKeeps(key, offered);
  return JSON.stringify(kept) === JSON.stringify(offered)
    ? undefined
    : offered.length;
}

/**
 * The most entries anchor can write of a list, so the widest count: a 16 KiB
 * handshake of one-byte ALPN entries or SSH commas.
 */
const MOST_OFFERED = 16_384;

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

/** An int64 at its widest as OTLP's JSON writes it: 20 characters. */
const INT64_MIN = -(2n ** 63n);
/** An anchor ID's text form (internal/id), 58 characters. */
const ANCHOR_ID = 'a'.repeat(58);
/** An IPv6 address at its widest as Go's netip writes it, with a zone at an interface name's longest. */
const IPV6 = `${'ffff:'.repeat(7)}ffff%${'x'.repeat(15)}`;

/**
 * Everything anchor adds to an overlay flow's record (otelbridge/records.go),
 * each at its widest: the peer and the route's relays (`proto.MaxRelayHops`,
 * 5), the IPv4 addresses the ends stand for, IPv6 ends, every number at
 * int64's full width, and the longest of anchor's names where it has a choice.
 */
const OVERLAY = {
  [`${P}id`]: INT64_MIN,
  [`${P}end_reason`]: 'evicted',
  [`${P}start_time_unix_nano`]: INT64_MIN,
  [`${P}end_time_unix_nano`]: INT64_MIN,
  [`${P}ip_protocol`]: 255,
  [`${P}source`]: 'overlay',
  [`${P}role`]: 'forwarded',
  [`${P}interface`]: INT64_MIN,
  'network.type': 'ipv6',
  'client.address': IPV6,
  'client.port': 65_535,
  'server.port': 65_535,
  [`${P}server.ip`]: IPV6,
  [`${P}to_server.packets`]: INT64_MIN,
  [`${P}to_server.bytes`]: INT64_MIN,
  [`${P}to_client.packets`]: INT64_MIN,
  [`${P}to_client.bytes`]: INT64_MIN,
  [`${P}key_exchange`]: 'classical',
  [`${P}standing`]: 'non-nist',
  [`${P}lagging`]: 'unknown',
  'network.protocol.name': 'memcached',
  'anchor.peer': ANCHOR_ID,
  [`${P}relays`]: repeat(5, ANCHOR_ID),
  [`${P}client.ipv4`]: '255.255.255.255',
  [`${P}server.ipv4`]: '255.255.255.255',
  'user.id': '4294967295',
  'process.pid': INT64_MIN,
  // How it went: the longest outcome, ICMP error name (observe/analyzer.go,
  // `unreachableName`) and every flag each way.
  [`${P}outcome`]: 'unanswered',
  [`${P}icmp_error`]: 'source-address-failed-policy',
  [`${P}tcp.flags_to_server`]: [...TCP_FLAGS],
  [`${P}tcp.flags_to_client`]: [...TCP_FLAGS],
};

/** The flag lists anchor writes of a TCP flow, a name each of TCP's six flags. */
const FLAG_LISTS = [`${P}tcp.flags_to_server`, `${P}tcp.flags_to_client`];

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
    [`${P}rule_id`]: quoted,
    [`${P}grant_id`]: quoted,
    [`${P}jit_elevated`]: true,
  };
  const tls = observedFlow({
    ...OVERLAY,
    ...local,
    [`${P}quic.version`]: INT64_MIN,
    'server.address': quoted,
    'tls.client.server_name': quoted,
    'tls.cipher': LONGEST_SUITE,
    'tls.curve': LONGEST_GROUP,
    // The group the server's hello named, which an outside party chooses.
    [`${P}group`]: LONGEST_GROUP,
    'tls.client.supported_ciphers': repeat(cutOf(LISTS[0]).n, LONGEST_SUITE),
    [`${P}tls.supported_groups`]: repeat(cutOf(LISTS[1]).n, LONGEST_GROUP),
    [`${P}tls.key_share_groups`]: repeat(cutOf(LISTS[2]).n, LONGEST_GROUP),
    [`${P}tls.signature_schemes`]: repeat(cutOf(LISTS[3]).n, LONGEST_SCHEME),
    [`${P}tls.alpn`]: worstRawList(
      cutOf(RAW_LISTS[0]).n,
      guardOf(RAW_LISTS[0]).n,
    ),
    ...Object.fromEntries(
      LISTS.filter((key) => key !== `${P}ssh.client_kex`).map((key) => [
        `${COUNT}${key}`,
        MOST_OFFERED,
      ]),
    ),
    [`${P}tls.certificate.public_key`]: 'ml-dsa-87',
    [`${P}tls.certificate.key_bits`]: 4096,
    [`${P}tls.certificate.signature`]: 'SHA512-RSAPSS',
  });
  const ssh = observedFlow({
    ...Object.fromEntries(TLS_ONLY.map((key) => [key, undefined])),
    ...OVERLAY,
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
    [`${COUNT}${P}ssh.client_kex`]: MOST_OFFERED,
    [`${P}ssh.client_kex`]: worstRawList(
      cutOf(RAW_LISTS[1]).n,
      guardOf(RAW_LISTS[1]).n,
    ),
  });
  // anchor's body names both ends as `AddrPort`s and the verdict
  // (records.go: "%s %s → %s: %s"), here at their widest.
  const end = `[${IPV6}]:65535`;
  const body = { stringValue: `tcp ${end} → ${end}: classical` };
  const withBody = (r: Record<string, unknown>): Record<string, unknown> => ({
    ...r,
    body,
  });
  return { tls: withBody(tls), ssh: withBody(ssh) };
}

const Q = 'anchor.observed_probe.';
const ADDRESS_SAMPLE = `${Q}targets.address_sample`;
const PORT_SAMPLE = `${Q}targets.port_sample`;

/**
 * The worst probe summary anchor can write (otelbridge/records.go,
 * `EmitObservedProbe`): outbound on the overlay, so it names the peer and an
 * owner, every number at int64's width, both samples full of the widest
 * address and port, and every string a local user chose at the cut.
 */
function worstProbe(): Record<string, unknown> {
  const quoted = QUOTED(CUT);
  const probe = observedProbe({
    [`${Q}id`]: INT64_MIN,
    [`${Q}end_reason`]: 'stopped',
    [`${Q}start_time_unix_nano`]: INT64_MIN,
    [`${Q}end_time_unix_nano`]: INT64_MIN,
    [`${Q}direction`]: 'outbound',
    [`${Q}source`]: 'overlay',
    [`${Q}interface`]: INT64_MIN,
    [`${Q}ip_protocol`]: 255,
    'network.transport': 'icmpv6',
    [`${Q}targets.addresses`]: INT64_MIN,
    [`${Q}targets.ports`]: INT64_MIN,
    [`${Q}flows`]: INT64_MIN,
    [`${Q}refused`]: INT64_MIN,
    [`${Q}unanswered`]: INT64_MIN,
    [`${Q}prober`]: IPV6,
    [ADDRESS_SAMPLE]: repeat(cutOf(ADDRESS_SAMPLE).n, IPV6),
    [PORT_SAMPLE]: Array.from({ length: cutOf(PORT_SAMPLE).n }, () => 65_535),
    'anchor.peer': ANCHOR_ID,
    'user.id': '4294967295',
    'process.pid': INT64_MIN,
    'user.name': quoted,
    'process.executable.name': quoted,
    [`${Q}unit`]: quoted,
  });
  // "%s %s %s: %d probes to %d addresses, %d ports", at their widest.
  const n = String(INT64_MIN);
  return {
    ...probe,
    body: {
      stringValue: `icmpv6 outbound ${IPV6}: ${n} probes to ${n} addresses, ${n} ports`,
    },
  };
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

  it('trims a list of the client’s own strings further while it is past a length, then cuts its one entry, never dropping it', () => {
    for (const key of RAW_LISTS) {
      const guard = guardOf(key);
      const trims = trimsOf(key);
      expect({ key, guard: guard.n }).toEqual({ key, guard: 1024 });
      expect({ key, trims: trims.map((t) => [t.n, t.guard]) }).toEqual({
        key,
        trims: [
          [16, guard.n],
          [4, guard.n],
          [1, guard.n],
        ],
      });
      // Its one entry cut on a UTF-8 boundary: first to what fits plain text
      // (1,020 bytes and the list's 4), then to what fits at 6 bytes of JSON
      // a byte, the most any byte costs (`\u0001`, `\u003c`, `\ufffd`).
      const cuts = entryCutsOf(key);
      expect({ key, cuts: cuts.map((c) => [c.n, c.guard]) }).toEqual({
        key,
        cuts: [
          [guard.n - 4, guard.n],
          [Math.floor((guard.n - 4) / 6), guard.n],
        ],
      });
      expect(4 + 6 * cuts[1].n).toBeLessThanOrEqual(guard.n);
      // Cut by count first, then trimmed in turn, then the entry, then the
      // backstop, which nothing then reaches.
      const order = [
        cutOf(key).index,
        ...trims.map((t) => t.index),
        ...cuts.map((c) => c.index),
        guard.index,
      ];
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(cutOf(key).index).toBeGreaterThanOrEqual(0);
    }
    const kex = `${P}ssh.client_kex`;
    // 30 methods of 33 characters, 1,081 bytes as JSON: its first 16.
    const thirty = Array.from(
      { length: 30 },
      (_, i) => `gss-group14-sha256-${String(i).padStart(14, '0')}`,
    );
    expect(goJsonBytes(thirty)).toBe(1_081);
    expect(collectorKeeps(kex, thirty)).toEqual(thirty.slice(0, 16));
    // 64 names of 250 bytes keep 4 (1,013 bytes); of 255, only the first.
    const long = (n: number) =>
      Array.from({ length: 64 }, (_, i) => `${i}`.padEnd(n, 'x'));
    expect(collectorKeeps(kex, long(250))).toEqual(long(250).slice(0, 4));
    expect(collectorKeeps(`${P}tls.alpn`, long(255))).toEqual(
      long(255).slice(0, 1),
    );
    // An entry past the guard alone is cut, never dropped: one name of 16,000
    // bytes keeps its first 1,020.
    expect(collectorKeeps(kex, ['a'.repeat(16_000)])).toEqual([
      'a'.repeat(1_020),
    ]);
    // 255 bytes of what JSON escapes six times (`<` is `\u003c` to `String`)
    // keep 170, and the second entry goes first.
    const alpn = `${P}tls.alpn`;
    expect(collectorKeeps(alpn, ['<'.repeat(255), 'h2'])).toEqual([
      '<'.repeat(170),
    ]);
    expect(collectorKeeps(alpn, ['\u0001'.repeat(300)])).toEqual([
      '\u0001'.repeat(170),
    ]);
    // Multi-byte text is cut between characters: 600 × é keep 510 and 300
    // emoji 255 (1,020 bytes each); mixed with escapes, 170 bytes or fewer.
    expect(collectorKeeps(kex, ['é'.repeat(600)])).toEqual(['é'.repeat(510)]);
    expect(collectorKeeps(kex, ['😀'.repeat(300)])).toEqual(['😀'.repeat(255)]);
    expect(collectorKeeps(alpn, ['é\u0001'.repeat(200)])).toEqual([
      utf8Cut('é\u0001'.repeat(200), 170),
    ]);
    // Whatever is kept is within the guard.
    for (const list of [
      ['a'.repeat(16_000)],
      ['<'.repeat(255), 'h2'],
      ['é\u0001'.repeat(200)],
      ['\u2028'.repeat(400)],
    ]) {
      expect(goJsonBytes(collectorKeeps(kex, list)!)).toBeLessThanOrEqual(
        guardOf(kex).n,
      );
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
    expect(collectorKeeps(kex, openssh)).toEqual(openssh);
  });

  it('keeps how many entries a client offered of each list it cuts, before cutting it, and of no list it keeps whole', () => {
    // A sender's own counts are deleted by the first statement of the
    // processor that counts, so none passes beside a list kept whole.
    expect(SCRUB).toBeGreaterThanOrEqual(0);
    // Every list the collector counts is one the API reads a count of: no
    // other count statement is in the file.
    const counted = [
      ...config.matchAll(
        new RegExp(`set\\(attributes\\["${escape(COUNT)}([^"]+)"\\]`, 'g'),
      ),
    ].map((m) => m[1]);
    expect(counted).toEqual([...LISTS]);
    for (const key of RAW_LISTS) expect(LISTS).toContain(key);
    for (const key of LISTS) {
      const count = countOf(key);
      const cut = cutOf(key);
      const expected = RAW_LISTS.includes(key as (typeof RAW_LISTS)[number])
        ? `Len(attributes["${key}"]) > ${cut.n} or Len(String(attributes["${key}"])) > ${guardOf(key).n}`
        : `Len(attributes["${key}"]) > ${cut.n}`;
      expect({ key, where: count.where }).toEqual({ key, where: expected });
      // A sender's own count is gone first; the length is read before the cut.
      expect(count.index).toBeGreaterThan(SCRUB);
      expect(count.index).toBeLessThan(cut.index);
    }
    const kex = `${P}ssh.client_kex`;
    const groups = `${P}tls.supported_groups`;
    expect(collectorCounts(groups, repeat(8_163, LONGEST_GROUP))).toBe(8_163);
    expect(collectorCounts(groups, repeat(64, LONGEST_GROUP))).toBeUndefined();
    const thirty = Array.from(
      { length: 30 },
      (_, i) => `gss-group14-sha256-${String(i).padStart(14, '0')}`,
    );
    expect(collectorCounts(kex, thirty)).toBe(30);
    expect(collectorCounts(kex, thirty.slice(0, 16))).toBeUndefined();
    // One entry cut, and counted: the count says the entry is not whole.
    expect(collectorCounts(kex, ['a'.repeat(16_000)])).toBe(1);
    // The condition the collector reads is exactly "the statements change it".
    for (const list of [
      thirty,
      thirty.slice(0, 16),
      ['a'.repeat(16_000)],
      ['<'.repeat(255), 'h2'],
    ]) {
      const where = list.length > 64 || goJsonBytes(list) > guardOf(kex).n;
      expect(collectorCounts(kex, list) !== undefined).toBe(where);
    }
  });

  it('cuts each TCP flag list to the six flags TCP has, and drops one a forged sender made long', () => {
    for (const key of FLAG_LISTS) {
      expect(cutOf(key).n).toBe(TCP_FLAGS.length);
      // Six names are 37 bytes of JSON: past 64, a list is not anchor's.
      expect(goJsonBytes([...TCP_FLAGS])).toBeLessThanOrEqual(guardOf(key).n);
      expect(guardOf(key).n).toBe(64);
      // Cut, then dropped if still past the length; both in the processor
      // that runs before the batch, after its scrub.
      expect(cutOf(key).index).toBeGreaterThan(SCRUB);
      expect(guardOf(key).index).toBeGreaterThan(cutOf(key).index);
    }
  });

  it('cuts a probe summary’s samples to anchor’s, and drops one a forged sender made long', () => {
    expect(cutOf(ADDRESS_SAMPLE).n).toBe(MAX_ADDRESS_SAMPLE);
    expect(cutOf(PORT_SAMPLE).n).toBe(MAX_PORT_SAMPLE);
    // anchor's own samples, at their widest, pass each guard.
    expect(goJsonBytes(repeat(MAX_ADDRESS_SAMPLE, IPV6))).toBeLessThanOrEqual(
      guardOf(ADDRESS_SAMPLE).n,
    );
    expect(
      Buffer.byteLength(
        JSON.stringify(Array.from({ length: MAX_PORT_SAMPLE }, () => 65_535)),
      ),
    ).toBeLessThanOrEqual(guardOf(PORT_SAMPLE).n);
    for (const key of [ADDRESS_SAMPLE, PORT_SAMPLE]) {
      expect(cutOf(key).index).toBeGreaterThan(SCRUB);
      expect(guardOf(key).index).toBeGreaterThan(cutOf(key).index);
    }
  });

  it('passes the API observed flows, probe summaries, refusals, and data_ops, and nothing else', () => {
    const filter =
      /filter\/inventory:\s*\n\s*error_mode: ignore\s*\n\s*logs:\s*\n\s*log_record:\s*\n\s*- '(.*)'/.exec(
        config,
      )?.[1];
    expect(filter).toBe(
      'attributes["anchor.observed_flow.id"] == nil and attributes["anchor.observed_probe.id"] == nil and attributes["anchor.refused.stage"] == nil and attributes["anchor.data.op"] == nil',
    );
    expect(config).not.toContain('signal_to_metrics/data');
  });

  it('keeps a full batch of the worst data_op records anchor can write under half the API’s body limit', () => {
    const quoted = QUOTED(CUT);
    const record = dataOpRecord({
      'anchor.data.op': quoted,
      'anchor.data.outcome': quoted,
      'anchor.data.bytes': INT64_MIN,
      'anchor.data.latency_ms': 123456789.5,
      'anchor.data.caller_anchor_id': quoted,
      'anchor.data.caller_realm_path': quoted,
      'anchor.data.bucket': quoted,
      'anchor.data.object_id': quoted,
      'anchor.data.manifest_version': quoted,
      'anchor.data.shard_index': 255,
      'anchor.data.rule_id': quoted,
      'anchor.data.grant_id': quoted,
      'anchor.data.pqc_suite': quoted,
    });
    expect(
      exporterBytes(
        fullBatch({
          ...record,
          body: { stringValue: quoted },
        }),
      ),
    ).toBeLessThan(OTLP_BODY_LIMIT / 2);
  });

  it('keeps a full batch of the worst refusal records anchor can write under half the API’s body limit', () => {
    // Every string at the cut and all `"`: the stage and reason are anchor's,
    // but an order's destination is what the order asked for.
    const quoted = QUOTED(CUT);
    const record = refusedRecord({
      'anchor.refused.stage': quoted,
      'anchor.refused.reason': quoted,
      'anchor.refused.count': INT64_MIN,
      'anchor.refused.start_time_unix_nano': INT64_MIN,
      'anchor.refused.end_time_unix_nano': INT64_MIN,
      'anchor.refused.source.address': IPV6,
      'anchor.peer': ANCHOR_ID,
      'anchor.refused.destination': quoted,
      'anchor.refused.rule_id': quoted,
      'anchor.refused.grant_id': quoted,
      'anchor.refused.probe_detail': QUOTED(MAX_PROBE_DETAIL),
      'anchor.refused.payload_sample': QUOTED(MAX_PAYLOAD_SAMPLE),
    });
    expect(
      exporterBytes(
        fullBatch({
          ...record,
          // "%s %s from %s: %d", at their widest.
          body: {
            stringValue: `${quoted} ${quoted} from ${IPV6}: ${INT64_MIN}`,
          },
        }),
      ),
    ).toBeLessThan(OTLP_BODY_LIMIT / 2);
  });

  it('keeps a full batch of the worst probe summaries anchor can write under half the API’s body limit', () => {
    expect(exporterBytes(fullBatch(worstProbe()))).toBeLessThan(
      OTLP_BODY_LIMIT / 2,
    );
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
      expect(collectorKeeps(key, list)).toEqual(list);
      expect(goJsonBytes(list) + 2).toBeGreaterThan(guardOf(key).n);
    }
    for (const record of [tls, ssh]) {
      const bytes = exporterBytes(fullBatch(record));
      // Half at most: pdata's own marshaller writes these batches to the byte
      // as `exporterBytes` counts them (checked against contrib v0.167.0), so
      // the other half is room for anchor to come to write more: a longer
      // name for a group or a scheme, a string or a list more.
      expect(bytes).toBeLessThan(OTLP_BODY_LIMIT / 2);
    }
  });
});
