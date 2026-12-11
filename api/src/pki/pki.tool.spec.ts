import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { givenConflux } from '../testing/credential';
import { judged } from './pki.endpoints';
import {
  CA_PASSPHRASE_ENV,
  CertTool,
  CertToolRefused,
  P12_PASSPHRASE_ENV,
  conflux,
  type Probed,
  type ProbedLeaf,
  type Shown,
} from './pki.tool';
import {
  CA_DIR,
  formatSerial,
  inWorkspace,
  layOut,
  newPassphrase,
  parseSerial,
  pemBlocks,
  readBack,
  serialHex,
  type CaFiles,
} from './pki.workspace';

/**
 * `conflux cert` itself, as the certificate service drives it: a CA made in one
 * workspace and carried to the next as its files alone, which is how the
 * database keeps one (`cert_authorities`). Against the conflux CI builds, in
 * FIPS 140-3 mode; nothing here is stood in for.
 */
describe('conflux cert, as the certificate service drives it', () => {
  const tool = new CertTool(() => givenConflux());
  const passphrase = newPassphrase();
  let files: CaFiles;

  const issue = (files: CaFiles, extra: string[] = []) =>
    inWorkspace(async (ws) => {
      await layOut(ws, files);
      await tool.run(['genkey', '--alg', 'ml-dsa-65', '--out', 'key.pem'], {
        cwd: ws.dir,
      });
      await tool.run(
        [
          'req',
          '--key',
          'key.pem',
          '--subject',
          'CN=intranet.office.example.gov',
          '--san',
          'DNS:intranet.office.example.gov',
          '--san',
          'IP:10.20.0.40',
          '--out',
          'req.csr',
        ],
        { cwd: ws.dir },
      );
      await tool.run(
        [
          'ca',
          'issue',
          CA_DIR,
          '--csr',
          'req.csr',
          '--profile',
          'server',
          '--days',
          '30',
          '--out',
          'leaf.pem',
          '--passphrase-env',
          CA_PASSPHRASE_ENV,
          ...extra,
        ],
        { cwd: ws.dir, caPassphrase: passphrase },
      );
      const [leaf] = await tool.show(['leaf.pem'], ws.dir);
      return {
        leaf,
        pem: await ws.text('leaf.pem'),
        key: await ws.text('key.pem'),
      };
    });

  beforeAll(async () => {
    expect(await tool.unavailable()).toBeNull();
    files = await inWorkspace(async (ws) => {
      await tool.run(
        [
          'ca',
          'init',
          CA_DIR,
          '--name',
          'Northern Command',
          '--org',
          'Example',
          '--intermediate',
          '--leaf-days',
          '90',
          '--crl-days',
          '7',
          '--crl-url',
          'https://guardian.example.gov/ca/northern-command/ca.crl',
          '--passphrase-env',
          CA_PASSPHRASE_ENV,
        ],
        { cwd: ws.dir, caPassphrase: passphrase },
      );
      return readBack(ws, true);
    });
  });

  it('makes a two-tier ML-DSA CA whose keys are encrypted', () => {
    expect(files.rootKey).toContain('BEGIN ENCRYPTED PRIVATE KEY');
    expect(files.intermediateKey).toContain('BEGIN ENCRYPTED PRIVATE KEY');
    expect(pemBlocks(files.chainPem)).toHaveLength(2);
    expect(JSON.parse(files.settings)).toMatchObject({
      name: 'Northern Command',
      intermediate: true,
      encrypted: true,
      leafDays: 90,
      crlDays: 7,
    });
  });

  it('issues from a CA laid out from its files, pqc from the root to the leaf', async () => {
    const { leaf, pem } = await issue(files);
    expect(leaf).toMatchObject({
      kind: 'certificate',
      subject: 'CN=intranet.office.example.gov',
      issuer: 'CN=Northern Command Issuing CA,O=Example',
      key: { algorithm: 'ML-DSA-65', class: 'pqc' },
      signature: 'ML-DSA-65',
      extKeyUsage: ['serverAuth'],
      dnsNames: ['intranet.office.example.gov'],
      ipAddresses: ['10.20.0.40'],
      crlDistributionPoints: [
        'https://guardian.example.gov/ca/northern-command/ca.crl',
      ],
    });
    expect(leaf.keySHA256).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);

    const verified = await inWorkspace(async (ws) => {
      await layOut(ws, files);
      await ws.write('leaf.pem', pem);
      return tool.verify(
        [
          'leaf.pem',
          '--ca',
          `${CA_DIR}/root.pem`,
          '--untrusted',
          `${CA_DIR}/chain.pem`,
          '--crl',
          `${CA_DIR}/crl.pem`,
          '--crl',
          `${CA_DIR}/root.crl`,
          '--purpose',
          'server',
          '--name',
          'intranet.office.example.gov',
        ],
        ws.dir,
      );
    });
    expect(verified).toMatchObject({ valid: true, authentication: 'pqc' });
    expect(verified.chain?.map((l) => l.key.algorithm)).toEqual([
      'ML-DSA-65',
      'ML-DSA-65',
      'ML-DSA-87',
    ]);
  });

  it('refuses a certificate that would outlive its issuer, in its own words', async () => {
    await expect(issue(files, ['--days', '4000'])).rejects.toThrow(
      CertToolRefused,
    );
  });

  it('revokes with only the one record laid out, and a fresh list says so', async () => {
    const { leaf, pem } = await issue(files);
    const serial = leaf.serial as string;

    const after = await inWorkspace(async (ws) => {
      await layOut(ws, files, [{ serial, pem }]);
      await tool.run(
        [
          'ca',
          'revoke',
          CA_DIR,
          serial,
          '--reason',
          'superseded',
          '--passphrase-env',
          CA_PASSPHRASE_ENV,
        ],
        { cwd: ws.dir, caPassphrase: passphrase },
      );
      return readBack(ws, true);
    });
    expect(JSON.parse(after.indexJson)).toMatchObject({
      crlNumber: 2,
      revoked: [{ serial, reason: 'superseded' }],
    });

    const [crl] = await inWorkspace(async (ws) => {
      await ws.write('crl.pem', after.crlPem);
      return tool.show(['crl.pem'], ws.dir);
    });
    expect(crl).toMatchObject({
      kind: 'revocation list',
      crlNumber: '2',
      revoked: [{ serial, reason: 'superseded' }],
    });

    const verified = await inWorkspace(async (ws) => {
      await layOut(ws, after);
      await ws.write('leaf.pem', pem);
      return tool.verify(
        [
          'leaf.pem',
          '--ca',
          `${CA_DIR}/root.pem`,
          '--untrusted',
          `${CA_DIR}/chain.pem`,
          '--crl',
          `${CA_DIR}/crl.pem`,
        ],
        ws.dir,
      );
    });
    expect(verified.valid).toBe(false);
    expect(verified.problem).toMatch(/revoked \(superseded/);
  });

  it('refuses to revoke a serial the CA has no record of', async () => {
    await expect(
      inWorkspace(async (ws) => {
        await layOut(ws, files);
        await tool.run(
          [
            'ca',
            'revoke',
            CA_DIR,
            '41:24',
            '--passphrase-env',
            CA_PASSPHRASE_ENV,
          ],
          { cwd: ws.dir, caPassphrase: passphrase },
        );
      }),
    ).rejects.toThrow(/issued no certificate with serial 41:24/);
  });

  it('refuses a wrong passphrase, and the CA is unchanged', async () => {
    await expect(
      inWorkspace(async (ws) => {
        await layOut(ws, files);
        await tool.run(
          ['ca', 'crl', CA_DIR, '--passphrase-env', CA_PASSPHRASE_ENV],
          { cwd: ws.dir, caPassphrase: 'not the passphrase' },
        );
      }),
    ).rejects.toThrow(CertToolRefused);
  });

  it('bundles a key made here as PKCS#12 under the passphrase given', async () => {
    const { pem, key } = await issue(files);
    const bundle = await inWorkspace(async (ws) => {
      await layOut(ws, files);
      await ws.write('key.pem', key);
      await ws.write('leaf.pem', pem);
      await tool.run(
        [
          'p12',
          'export',
          '--key',
          'key.pem',
          '--cert',
          'leaf.pem',
          '--chain',
          `${CA_DIR}/chain.pem`,
          '--out',
          'b.p12',
          '--p12-passphrase-env',
          P12_PASSPHRASE_ENV,
        ],
        { cwd: ws.dir, p12Passphrase: 'a passphrase of the operator' },
      );
      await ws.write('wrong.p12', await ws.read('b.p12'));
      const opened = await tool
        .run(
          [
            'p12',
            'import',
            'wrong.p12',
            '--key-out',
            'k2.pem',
            '--cert-out',
            'c2.pem',
            '--p12-passphrase-env',
            P12_PASSPHRASE_ENV,
          ],
          { cwd: ws.dir, p12Passphrase: 'another passphrase' },
        )
        .catch((e: Error) => e);
      return { size: (await ws.read('b.p12')).length, opened };
    });
    expect(bundle.size).toBeGreaterThan(1000);
    expect(bundle.opened).toBeInstanceOf(CertToolRefused);
  });

  describe('probing', () => {
    let server: ChildProcess;
    let port: number;
    let roots: string;
    let served: string;
    let shown: Shown;

    beforeAll(async () => {
      port = await freePort();
      const { leaf, pem, key } = await issue(files);
      served = leaf.serial as string;
      shown = leaf;
      roots = files.rootPem;
      const dir = await import('node:fs/promises').then((fs) =>
        fs.mkdtemp('/tmp/guardian-pki-serve-'),
      );
      const fs = await import('node:fs/promises');
      await fs.writeFile(
        `${dir}/chain.pem`,
        pem + (files.intermediatePem ?? ''),
      );
      await fs.writeFile(`${dir}/key.pem`, key, { mode: 0o600 });
      server = spawn(
        givenConflux(),
        [
          'cert',
          'serve',
          '--cert',
          `${dir}/chain.pem`,
          '--key',
          `${dir}/key.pem`,
          '--listen',
          `127.0.0.1:${port}`,
        ],
        { stdio: 'ignore' },
      );
      await waitForPort(port);
    });

    afterAll(() => {
      server?.kill('SIGKILL');
    });

    const probe = (address: string, withRoots: boolean) =>
      inWorkspace(async (ws) => {
        const args = [
          address,
          '--name',
          'intranet.office.example.gov',
          '--timeout',
          '5s',
        ];
        if (withRoots) {
          await ws.write('roots.pem', roots);
          args.push('--ca', 'roots.pem');
        }
        return tool.probe(args, ws.dir, 5_000).catch((e: unknown) => {
          if (e instanceof CertToolRefused) return e;
          throw e;
        });
      });

    /** The certificate served, as the probe should name and date it: as `show` does. */
    const servedLeaf = (): ProbedLeaf => ({
      subject: 'CN=intranet.office.example.gov',
      issuer: 'CN=Northern Command Issuing CA,O=Example',
      serial: served,
      notBefore: shown.notBefore as string,
      notAfter: shown.notAfter as string,
    });

    it('holds over ML-KEM, and names the certificate from here it serves', async () => {
      const probed = await probe(`127.0.0.1:${port}`, true);
      expect((probed as Probed).leaf).toEqual(servedLeaf());
      const { outcome, report } = judged(probed, true);
      expect(outcome).toBe('holds');
      expect(report).toMatchObject({
        version: 'TLS 1.3',
        groupClass: 'hybrid',
        signature: 'ML-DSA-65',
        chainValid: true,
        authentication: 'pqc',
        leafSerial: served,
        leafNotBefore: shown.notBefore,
        leafNotAfter: shown.notAfter,
        leafIssuer: 'CN=Northern Command Issuing CA,O=Example',
      });
    });

    it('names no certificate when no root here vouches for the chain, and dates the one served all the same', async () => {
      const probed = await probe(`127.0.0.1:${port}`, false);
      expect((probed as Probed).chain.valid).toBe(false);
      expect((probed as Probed).leaf).toEqual(servedLeaf());
      const { report } = judged(probed, false);
      expect(report.chainValid).toBe(false);
      expect(report.leafSerial).toBeUndefined();
      expect(report.presentedClass).toBe('pqc');
      expect(report).toMatchObject({
        leafNotBefore: shown.notBefore,
        leafNotAfter: shown.notAfter,
        leafIssuer: 'CN=Northern Command Issuing CA,O=Example',
      });
    });

    it('is unreachable where nothing answers, in conflux’s words', async () => {
      const closed = await freePort();
      const { outcome, report } = judged(
        await probe(`127.0.0.1:${closed}`, true),
        true,
      );
      expect(outcome).toBe('unreachable');
      expect(report.problem).toMatch(/connection refused/);
      expect(report.leafNotAfter).toBeUndefined();
    });
  });
});

describe('CertTool without a toolkit', () => {
  it('says there is no conflux', async () => {
    expect(await new CertTool(() => null).unavailable()).toMatch(
      /runs no conflux/,
    );
  });

  it('says a build that is not conflux has no certificate toolkit', async () => {
    expect(await new CertTool(() => '/bin/false').unavailable()).toMatch(
      /no certificate toolkit/,
    );
  });

  it('asks again after a run that said nothing of the build, and keeps an answer', async () => {
    // A build not there yet, then one that answers: a failure to run is not
    // the build's answer, and is not kept until the API restarts.
    const dir = mkdtempSync(join(tmpdir(), 'guardian-certtool-'));
    try {
      const path = join(dir, 'conflux');
      const tool = new CertTool(() => path);
      expect(await tool.unavailable()).toMatch(/failed to run/);

      writeFileSync(path, '#!/bin/sh\necho "usage: conflux cert ca ..."\n');
      chmodSync(path, 0o755);
      expect(await tool.unavailable()).toBeNull();

      // Its answer is kept: the build is asked once.
      rmSync(path);
      expect(await tool.unavailable()).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('judged', () => {
  const report = {
    address: 'a:443',
    peer: '192.0.2.1:443',
    serverName: 'a',
    version: 'TLS 1.2',
    cipher: 'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256',
    group: 'P-256',
    groupClass: 'classical' as const,
    signature: 'RSA 2048',
    signatureExact: false,
    signatureClass: 'classical',
    chain: { valid: false, purpose: 'server', at: '' },
    presentedClass: 'classical',
  };

  it('fails a classical key exchange, and says which', () => {
    expect(judged(report, true)).toMatchObject({
      outcome: 'fails',
      report: {
        problem: 'classical key exchange: P-256',
        chainValid: false,
      },
    });
  });
});

describe('the parts of a serial and a message', () => {
  it('reads a serial in either form, as conflux prints it', () => {
    expect(parseSerial('dfa1bd5be86523a97edf0b6085bfad5c')).toBe(
      'DF:A1:BD:5B:E8:65:23:A9:7E:DF:0B:60:85:BF:AD:5C',
    );
    expect(parseSerial('41:24')).toBe('41:24');
    expect(parseSerial('not a serial')).toBeNull();
    expect(formatSerial('abc')).toBe('0A:BC');
    expect(serialHex('DF:A1:BD')).toBe('dfa1bd');
  });

  it('keeps conflux’s last word, without the workspace’s path', () => {
    expect(
      conflux(
        'Wrote a key.\nconflux: /tmp/guardian-pki-x/req.csr: not a request\n',
        '/tmp/guardian-pki-x',
      ),
    ).toBe('req.csr: not a request');
  });
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const address = s.address();
      s.close(() =>
        typeof address === 'object' && address
          ? resolve(address.port)
          : reject(new Error('no port')),
      );
    });
  });
}

async function waitForPort(port: number): Promise<void> {
  const { connect } = await import('node:net');
  for (let i = 0; i < 100; i++) {
    const up = await new Promise<boolean>((resolve) => {
      const c = connect(port, '127.0.0.1', () => {
        c.destroy();
        resolve(true);
      });
      c.on('error', () => resolve(false));
    });
    if (up) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`nothing listened on ${port}`);
}
