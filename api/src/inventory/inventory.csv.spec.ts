import type { InventoryFlowRow } from '../database/schema';
import { field } from '../common/files';
import { csv, CSV_HEADER } from './inventory.csv';
import type { InventoryQuery } from './inventory.dto';
import type { Scope } from './inventory.view';

const NOW = Date.UTC(2026, 10, 2, 12);
const A = '6f1c2a5e-0000-4000-8000-000000000001';
const B = '6f1c2a5e-0000-4000-8000-000000000002';
const Q: InventoryQuery = {
  window: '7d',
  source: 'interfaces',
  policy: 'nist',
};

let ids = 0;
const row = (over: Partial<InventoryFlowRow> = {}): InventoryFlowRow => ({
  id: `row-${(ids += 1)}`,
  nodeId: A,
  source: 'interfaces',
  role: 'client',
  server: 'api.example.com',
  serverPort: 443,
  transport: 'tcp',
  protocol: 'tls',
  application: 'curl',
  keyExchange: 'classical',
  group: 'x25519',
  lagging: 'client',
  tlsVersion: 'TLS 1.3',
  cipher: 'TLS_AES_128_GCM_SHA256',
  flows: 1,
  bytesToServer: 1,
  bytesToClient: 1,
  packetsToServer: 1,
  packetsToClient: 1,
  clientOfferedPq: false,
  standing: null,
  authentication: 'unobservable',
  peer: null,
  unit: null,
  evidence: {},
  firstSeen: new Date(NOW - 7_200_000),
  lastSeen: new Date(NOW - 3_600_000),
  ...over,
});

const scope = (rows: InventoryFlowRow[]): Scope => ({
  nodes: [
    { id: A, name: 'alpha', realmId: 'r', flows: true },
    { id: B, name: 'bravo, the "second"', realmId: 'r', flows: true },
  ],
  rows,
  now: NOW,
  since: NOW - 7 * 86_400_000,
});

describe('field (RFC 4180)', () => {
  it('leaves a plain field alone, and writes nothing for null', () => {
    expect(field('api.example.com')).toBe('api.example.com');
    expect(field(443)).toBe('443');
    expect(field(null)).toBe('');
  });

  it('quotes a field with a comma, a quote, a CR or an LF, doubling its quotes', () => {
    expect(field('a,b')).toBe('"a,b"');
    expect(field('say "hi"')).toBe('"say ""hi"""');
    expect(field('one\ntwo')).toBe('"one\ntwo"');
    expect(field('one\r\ntwo')).toBe('"one\r\ntwo"');
  });

  it('never lets a field start a spreadsheet formula', () => {
    expect(field('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(field('+1')).toBe("'+1");
    expect(field('-2')).toBe("'-2");
    expect(field('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(field('\tx')).toBe("'\tx");
  });
});

describe('csv', () => {
  it('is a header and a line per service pair, CRLF-terminated', () => {
    const text = csv(
      scope([
        row({ nodeId: A }),
        row({ nodeId: B }),
        row({
          server: 'legacy.example.com',
          group: 'rsa',
          tlsVersion: 'TLS 1.2',
          cipher: 'TLS_RSA_WITH_AES_128_GCM_SHA256',
          lagging: 'unknown',
        }),
      ]),
      Q,
    );
    const lines = text.split('\r\n');

    expect(text.endsWith('\r\n')).toBe(true);
    expect(lines.pop()).toBe('');
    expect(lines[0]).toBe(CSV_HEADER.join(','));
    expect(lines.slice(1)).toEqual([
      'alpha,legacy.example.com,443,tls,TLS 1.2,curl,classical,rsa,Critical risk,' +
        '"RSA key transport, no forward secrecy",Undetermined,' +
        `${new Date(NOW - 7_200_000).toISOString()},${new Date(NOW - 3_600_000).toISOString()},`,
      // Every machine that saw it, in one field.
      '"alpha; bravo, the ""second""",api.example.com,443,tls,TLS 1.3,curl,classical,x25519,' +
        'High risk,"Classical key exchange: harvest now, decrypt later",Client,' +
        `${new Date(NOW - 7_200_000).toISOString()},${new Date(NOW - 3_600_000).toISOString()},`,
    ]);
  });

  it('says a WireGuard tunnel must be replaced', () => {
    const text = csv(
      scope([
        row({
          server: 'vpn.partner.example.net',
          serverPort: 51820,
          transport: 'udp',
          protocol: 'wireguard',
          application: 'wireguard-go',
          tlsVersion: null,
          cipher: null,
        }),
      ]),
      Q,
    );
    const [, line] = text.split('\r\n', 2);

    expect(line).toContain(
      ',wireguard,,wireguard-go,classical,x25519,High risk,',
    );
    expect(line).toContain('decrypt later",Replace,');
  });

  it('ends each line with the application protocol anchor named', () => {
    expect(CSV_HEADER.at(-1)).toBe('Application protocol');
    const text = csv(
      scope([
        row({
          server: 'sql.office.example.gov',
          serverPort: 1433,
          protocol: null,
          application: 'sqlcmd',
          keyExchange: 'unknown',
          group: null,
          lagging: null,
          tlsVersion: null,
          cipher: null,
          evidence: { 'network.protocol.name': 'mssql' },
        }),
      ]),
      Q,
    );
    const [, line] = text.split('\r\n', 2);

    expect(line).toContain(',Encryption the observer cannot read,,');
    expect(line.endsWith(',mssql')).toBe(true);
  });

  it('carries a hostile name as text, in one field', () => {
    const text = csv(
      scope([row({ server: '=cmd|"/c calc"!A1,\r\nx', application: null })]),
      Q,
    );
    const [, line] = text.split('\r\n', 2);

    expect(line.startsWith(`alpha,"'=cmd|""/c calc""!A1,`)).toBe(true);
  });

  it('is the header alone when nothing was seen', () => {
    expect(csv(scope([]), Q)).toBe(`${CSV_HEADER.join(',')}\r\n`);
  });
});
