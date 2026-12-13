import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { exportLogs, observedFlow } from '../testing/otlp';
import { OTLP_BODY_LIMIT } from './otlp.body';
import { MAX_OFFERED } from './otlp.logs';

/**
 * The collector's `logs/inventory` pipeline against the API's body limit:
 * read from collector/config.yaml itself, so neither side can move alone.
 */
const config = readFileSync(
  join(__dirname, '..', '..', '..', 'collector', 'config.yaml'),
  'utf8',
);
const OFFERED = 'attributes["tls.client.supported_ciphers"]';
const at = (pattern: RegExp) => Number(pattern.exec(config)?.[1]);

/** The most records one request to the API holds. */
const BATCH = at(/batch\/inventory:[\s\S]*?send_batch_max_size: (\d+)/);
/** The most offered suites a record keeps past the collector. */
const TRIM = at(
  new RegExp(
    `delete_index\\(${escape(OFFERED)}, (\\d+), Len\\(${escape(OFFERED)}\\)\\) where Len\\(${escape(OFFERED)}\\) > \\1`,
  ),
);
/** What `transform/inventory` cuts every string attribute to, in bytes. */
const CUT = at(/truncate_all\(attributes, (\d+)\)/);

/** The longest name IANA gives a suite, 45 characters (anchor's inspect/suites.go). */
const LONGEST_SUITE = 'TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256';

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

describe('the collector’s batches to the API', () => {
  it('cuts a long offered-suite list to its first suites, the number the API keeps, rather than dropping it', () => {
    expect(TRIM).toBe(MAX_OFFERED);
    expect(config).not.toMatch(
      /delete_key\(attributes, "tls\.client\.supported_ciphers"\)/,
    );
  });

  it('keeps a full batch of the longest records an outside client can make well inside the API’s body limit', () => {
    expect(BATCH).toBeGreaterThan(0);
    expect(CUT).toBe(1024);
    // A client chooses the server name anchor copies into two attributes, each
    // cut to CUT bytes, and the suites it offers, each named at its longest.
    const name = 'a'.repeat(CUT);
    const record = observedFlow({
      'server.address': name,
      'tls.client.server_name': name,
      'tls.client.supported_ciphers': Array.from(
        { length: TRIM },
        () => LONGEST_SUITE,
      ),
    });
    const batch = exportLogs(
      { id: '6f1c2a5e-0000-4000-8000-000000000001' },
      Array.from({ length: BATCH }, () => record),
    );
    const bytes = Buffer.byteLength(JSON.stringify(batch));
    // Three quarters at most: room for the lists this does not fill (groups,
    // signature schemes, ALPN), and for the exporter's own JSON.
    expect(bytes).toBeLessThan(OTLP_BODY_LIMIT * 0.75);
  });
});
