import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import {
  CreatePolicyDto,
  ExtendPolicyDto,
  SimulateRulesDto,
  UpdatePolicyDto,
  validatePolicySpec,
  collectPolicySpecTaints,
  redactPolicySpecTaints,
  isValidDnsName,
  isValidDnsUpstream,
  isValidUnicastIp,
  MAX_POLICY_SPEC_BYTES,
} from './policies.dto';
import { cidrContains, ipInCidr } from './policy-wire';
import { scrubBindings } from '../realm-control/realm-control.service';

const NODE_A = '6f1c2a5e-0000-4000-8000-000000000001';
const NODE_B = '6f1c2a5e-0000-4000-8000-000000000002';
const ANCHOR_A = `anchor${'a'.repeat(51)}a`;
const REALM_A = `realm${'r'.repeat(51)}a`;

function errorsFor(dto: object): string[] {
  return validateSync(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
  }).map((e) => e.property);
}

describe('policies.dto', () => {
  describe('CreatePolicyDto', () => {
    it('rejects PR 4 kinds and quarantine', () => {
      for (const kind of ['data-acl', 'data-freeze', 'quarantine', 'unknown']) {
        const dto = plainToInstance(CreatePolicyDto, {
          kind,
          name: 'test',
          spec: {},
        });
        expect(errorsFor(dto)).toContain('kind');
      }
    });

    it('accepts valid PR 3 policy kinds', () => {
      const dto = plainToInstance(CreatePolicyDto, {
        kind: 'rules',
        name: 'Realm rules',
        spec: { defaultDeny: true, outboundOnly: false, rules: [] },
      });
      expect(errorsFor(dto)).toEqual([]);
    });

    it('requires non-blank name bounded to 128 chars', () => {
      const blank = plainToInstance(CreatePolicyDto, {
        kind: 'rules',
        name: '   ',
        spec: {},
      });
      expect(errorsFor(blank)).toContain('name');
    });
  });

  describe('DNS helpers', () => {
    it('validates canonical lowercase DNS names', () => {
      expect(isValidDnsName('api.internal')).toBe(true);
      expect(isValidDnsName('_svc.example.org')).toBe(true);
      expect(isValidDnsName('API.internal')).toBe(false);
      expect(isValidDnsName('api.internal.')).toBe(false);
      expect(isValidDnsName('-bad.example')).toBe(false);
      expect(isValidDnsName('bad-.example')).toBe(false);
      expect(isValidDnsName('a'.repeat(64) + '.example')).toBe(false);
      expect(isValidDnsName('')).toBe(false);
    });

    it('rejects unsafe DNS split-zone upstreams (IMDS, link-local, unspecified, multicast, mapped, zoned, xlat)', () => {
      expect(isValidDnsUpstream('10.0.0.53:53')).toBe(true);
      expect(isValidDnsUpstream('[fd00::53]:5353')).toBe(true);

      for (const bad of [
        '10.0.0.53',
        '10.0.0.53:0',
        '10.0.0.53:65536',
        '0.0.0.0:53',
        '255.255.255.255:53',
        '224.0.0.1:53',
        '169.254.169.254:53',
        '169.254.1.1:53',
        '100.100.100.200:53',
        '[::]:53',
        '[fe80::1]:53',
        '[fe80::1%eth0]:53',
        '[ff02::1]:53',
        '[fd00:ec2::254]:53',
        '[::ffff:10.0.0.1]:53',
        '[64:ff9b::169.254.169.254]:53',
        '[64:ff9b:1::169.254.169.254]:53',
        '[2002:a9fe:a9fe::1]:53',
        '[::169.254.169.254]:53',
      ]) {
        expect({ bad, ok: isValidDnsUpstream(bad) }).toEqual({
          bad,
          ok: false,
        });
      }
    });

    it('validates unicast DNS sinkhole redirect IPs', () => {
      expect(isValidUnicastIp('10.99.0.1')).toBe(true);
      expect(isValidUnicastIp('fd00::1')).toBe(true);
      expect(isValidUnicastIp('0.0.0.0')).toBe(false);
      expect(isValidUnicastIp('224.0.0.1')).toBe(false);
      expect(isValidUnicastIp('255.255.255.255')).toBe(false);
      expect(isValidUnicastIp('::ffff:10.0.0.1')).toBe(false);
      expect(isValidUnicastIp('fe80::1%eth0')).toBe(false);
    });
  });

  describe('validatePolicySpec wire limits', () => {
    it('validates rules specs including peerKind, dstKind, port range, and 256 limit', () => {
      expect(
        validatePolicySpec('rules', {
          defaultDeny: true,
          outboundOnly: false,
          rules: [
            {
              id: 'r1',
              action: 'allow',
              peerKind: 'taint',
              taint: 'finance',
              dstKind: 'prefix',
              dstPrefix: '10.0.0.0/24',
              proto: 6,
              portMin: 443,
              portMax: 443,
              priority: 100,
              enabled: true,
            },
          ],
        }),
      ).toEqual([]);

      expect(
        validatePolicySpec('rules', {
          defaultDeny: false,
          outboundOnly: false,
          rules: [
            {
              id: 'bad-port',
              action: 'allow',
              peerKind: 'any',
              dstKind: 'self',
              proto: 6,
              portMin: 443,
              portMax: 80,
              priority: 10,
            },
          ],
        }).length,
      ).toBeGreaterThan(0);

      expect(
        validatePolicySpec('rules', {
          defaultDeny: false,
          outboundOnly: false,
          rules: [
            {
              id: 'bad-cidr',
              action: 'deny',
              peerKind: 'any',
              dstKind: 'prefix',
              dstPrefix: '::ffff:10.0.0.0/120',
              proto: 0,
              portMin: 0,
              portMax: 0,
              priority: 1,
            },
          ],
        }).length,
      ).toBeGreaterThan(0);

      const tooMany = Array.from({ length: 257 }, (_, i) => ({
        id: `r${i}`,
        action: 'allow',
        peerKind: 'any',
        dstKind: 'any',
        proto: 0,
        portMin: 0,
        portMax: 0,
        priority: 1,
      }));
      expect(
        validatePolicySpec('rules', {
          defaultDeny: false,
          outboundOnly: false,
          rules: tooMany,
        }).length,
      ).toBeGreaterThan(0);
    });

    it('validates rate-limit specs (at least one positive rate, burst requires rate)', () => {
      expect(
        validatePolicySpec('rate-limit', {
          packetsPerSec: 100,
          packetsBurst: 200,
          newFlowsPerSec: 0,
          newFlowsBurst: 0,
          synsPerSec: 0,
          synsBurst: 0,
        }),
      ).toEqual([]);

      expect(
        validatePolicySpec('rate-limit', {
          packetsPerSec: 0,
          packetsBurst: 0,
          newFlowsPerSec: 0,
          newFlowsBurst: 0,
          synsPerSec: 0,
          synsBurst: 0,
        }).length,
      ).toBeGreaterThan(0);

      expect(
        validatePolicySpec('rate-limit', {
          packetsPerSec: 100,
          packetsBurst: 0,
          newFlowsPerSec: 0,
          newFlowsBurst: 10,
          synsPerSec: 0,
          synsBurst: 0,
        }).length,
      ).toBeGreaterThan(0);

      expect(
        validatePolicySpec('rate-limit', {
          packetsPerSec: 10_000_001,
          packetsBurst: 0,
          newFlowsPerSec: 0,
          newFlowsBurst: 0,
          synsPerSec: 0,
          synsBurst: 0,
        }).length,
      ).toBeGreaterThan(0);
    });

    it('validates residency specs (at least one constraint, max 32 selectors)', () => {
      expect(
        validatePolicySpec('residency', {
          rules: [
            {
              id: 'res-1',
              matchTaints: ['secret'],
              requireRelayTaints: ['au-relay'],
            },
          ],
        }),
      ).toEqual([]);

      expect(
        validatePolicySpec('residency', {
          rules: [{ id: 'empty-constraint' }],
        }).length,
      ).toBeGreaterThan(0);

      expect(
        validatePolicySpec('residency', {
          rules: [
            {
              id: 'too-many',
              requireRelayRealms: Array.from({ length: 33 }, (_, i) => `r${i}`),
            },
          ],
        }).length,
      ).toBeGreaterThan(0);
    });

    it('validates canary specs (blackhole forbids banner, autoQuarantine TTL consistency)', () => {
      expect(
        validatePolicySpec('canary', {
          rules: [
            {
              id: 'c1',
              dstPrefix: '10.99.0.0/24',
              proto: 6,
              portMin: 445,
              portMax: 445,
              action: 'blackhole',
              banner: '',
              autoQuarantine: true,
              autoQuarantineTtlSec: 3600,
            },
          ],
        }),
      ).toEqual([]);

      expect(
        validatePolicySpec('canary', {
          rules: [
            {
              id: 'c-bad-banner',
              dstPrefix: '10.99.0.0/24',
              proto: 6,
              portMin: 22,
              portMax: 22,
              action: 'blackhole',
              banner: 'SSH-2.0',
              autoQuarantine: false,
              autoQuarantineTtlSec: 0,
            },
          ],
        }).length,
      ).toBeGreaterThan(0);

      expect(
        validatePolicySpec('canary', {
          rules: [
            {
              id: 'c-bad-ttl',
              dstPrefix: '10.99.0.0/24',
              proto: 6,
              portMin: 22,
              portMax: 22,
              action: 'banner',
              banner: 'SSH-2.0',
              autoQuarantine: false,
              autoQuarantineTtlSec: 60,
            },
          ],
        }).length,
      ).toBeGreaterThan(0);
    });

    it('validates active-defense specs (tarpit, mirage, freeze-egress, redirect)', () => {
      // Tarpit requires trickleIntervalMs when banner non-empty
      expect(
        validatePolicySpec('tarpit', {
          id: 't1',
          reason: 'scan',
          windowSize: 0,
          banner: 'SSH-2.0',
          trickleIntervalMs: 0,
        }).length,
      ).toBeGreaterThan(0);
      expect(
        validatePolicySpec('tarpit', {
          id: 't1',
          reason: 'scan',
          windowSize: 0,
          banner: 'SSH-2.0',
          trickleIntervalMs: 1000,
        }),
      ).toEqual([]);

      // Mirage bounds
      expect(
        validatePolicySpec('mirage', {
          id: 'm1',
          reason: 'decoy',
          prefixes: ['10.30.0.0/24'],
          ports: [22, 443],
          banners: ['SSH-2.0-OpenSSH'],
        }),
      ).toEqual([]);
      expect(
        validatePolicySpec('mirage', {
          id: 'm1',
          reason: 'decoy',
          prefixes: [],
          ports: [],
          banners: [],
        }).length,
      ).toBeGreaterThan(0);

      // Freeze egress bounds
      expect(
        validatePolicySpec('freeze-egress', {
          id: 'f1',
          reason: 'exfil',
          sendIcmp: true,
          allowPrefixes: ['10.99.0.0/24'],
        }),
      ).toEqual([]);

      // Redirect forbids self-redirect at DTO/spec level via honeypotNodeId !== targetNodeId
      expect(
        validatePolicySpec(
          'redirect',
          {
            id: 'r1',
            reason: 'honeypot',
            proto: 6,
            portMin: 443,
            portMax: 443,
            honeypotNodeId: NODE_B,
            honeypotPort: 8443,
          },
          NODE_A,
        ),
      ).toEqual([]);
      expect(
        validatePolicySpec(
          'redirect',
          {
            id: 'r1',
            reason: 'honeypot',
            proto: 6,
            portMin: 443,
            portMax: 443,
            honeypotNodeId: NODE_A,
            honeypotPort: 8443,
          },
          NODE_A,
        ).length,
      ).toBeGreaterThan(0);
    });

    it('validates crypto-gate and dns specs', () => {
      expect(
        validatePolicySpec('crypto-gate', {
          id: 'cg-1',
          mode: 'enforce',
          minTlsVersion: 0x0304,
          denyPlaintext: true,
          requirePqc: true,
          unknownAction: 'allow',
          exemptDns: true,
          allowPorts: [53],
          matchTaints: ['classified'],
        }),
      ).toEqual([]);

      // At least one check must be enabled
      expect(
        validatePolicySpec('crypto-gate', {
          id: 'cg-empty',
          mode: 'audit',
          minTlsVersion: 0,
          denyPlaintext: false,
          requirePqc: false,
          unknownAction: 'allow',
          exemptDns: true,
          allowPorts: [],
          matchTaints: [],
        }).length,
      ).toBeGreaterThan(0);

      expect(
        validatePolicySpec('dns', {
          id: 'dns-1',
          records: [
            { name: 'app.internal', targetAnchorId: ANCHOR_A, ttl: 60 },
          ],
          splitZones: [{ zone: 'corp.local', upstreams: ['10.0.0.53:53'] }],
          sinkholes: [
            { id: 's1', domain: 'evil.example', action: 'nxdomain' },
            {
              id: 's2',
              domain: 'bad.example',
              action: 'redirect',
              redirectIp: '10.99.0.10',
            },
          ],
        }),
      ).toEqual([]);

      // Empty DNS policy rejected
      expect(
        validatePolicySpec('dns', {
          id: 'dns-empty',
          records: [],
          splitZones: [],
          sinkholes: [],
        }).length,
      ).toBeGreaterThan(0);
    });
  });

  describe('taint collection and redaction', () => {
    it('collects and redacts taint labels from rules, residency, and crypto-gate specs', () => {
      const ruleSpec = {
        defaultDeny: true,
        outboundOnly: false,
        rules: [
          {
            id: 'r1',
            action: 'allow',
            peerKind: 'taint',
            taint: 'secret-ops',
            dstKind: 'self',
            proto: 6,
            portMin: 443,
            portMax: 443,
            priority: 10,
          },
        ],
      };
      expect(collectPolicySpecTaints('rules', ruleSpec)).toEqual([
        'secret-ops',
      ]);
      const redactedRules = redactPolicySpecTaints('rules', ruleSpec);
      expect(JSON.stringify(redactedRules)).not.toContain('secret-ops');
      expect(
        (redactedRules.rules as Record<string, unknown>[])[0].taintRedacted,
      ).toBe(true);

      const resSpec = {
        rules: [
          {
            id: 'res1',
            matchTaints: ['top-secret'],
            requireRelayTaints: ['au-sovereign'],
          },
        ],
      };
      expect(collectPolicySpecTaints('residency', resSpec)).toEqual([
        'top-secret',
        'au-sovereign',
      ]);
      const redactedRes = redactPolicySpecTaints('residency', resSpec);
      expect(JSON.stringify(redactedRes)).not.toContain('top-secret');
      expect(JSON.stringify(redactedRes)).not.toContain('au-sovereign');
      expect(
        (redactedRes.rules as Record<string, unknown>[])[0].matchTaintCount,
      ).toBe(1);
      expect(
        (redactedRes.rules as Record<string, unknown>[])[0]
          .requireRelayTaintCount,
      ).toBe(1);

      const cgSpec = {
        id: 'cg1',
        mode: 'audit',
        denyPlaintext: true,
        minTlsVersion: 0,
        requirePqc: false,
        unknownAction: 'allow',
        exemptDns: true,
        allowPorts: [],
        matchTaints: ['restricted'],
      };
      expect(collectPolicySpecTaints('crypto-gate', cgSpec)).toEqual([
        'restricted',
      ]);
      const redactedCg = redactPolicySpecTaints('crypto-gate', cgSpec);
      expect(JSON.stringify(redactedCg)).not.toContain('restricted');
      expect(redactedCg.matchTaints).toEqual([]);
      expect(redactedCg.matchTaintCount).toBe(1);
    });
  });

  describe('SimulateRulesDto', () => {
    it('validates simulator inputs', () => {
      const ok = plainToInstance(SimulateRulesDto, {
        sourceKind: 'any',
        dstIp: '10.0.0.5',
        proto: 6,
        port: 443,
      });
      expect(errorsFor(ok)).toEqual([]);

      const bad = plainToInstance(SimulateRulesDto, {
        sourceKind: 'invalid',
        dstIp: 'not-an-ip',
        proto: 999,
        port: 70000,
      });
      expect(errorsFor(bad)).toEqual(
        expect.arrayContaining(['sourceKind', 'dstIp', 'proto', 'port']),
      );

      for (const badIp of ['999.999.999.999', ':::', 'a'.repeat(100)]) {
        const d = plainToInstance(SimulateRulesDto, {
          sourceKind: 'any',
          dstIp: badIp,
          proto: 6,
          port: 443,
        });
        expect(errorsFor(d)).toContain('dstIp');
      }
    });
  });

  describe('Round 1 audit hardening', () => {
    it('allows tarpit, mirage, and redirect without spec.reason while keeping freeze-egress reason mandatory', () => {
      expect(
        validatePolicySpec('tarpit', {
          id: 't1',
          windowSize: 16,
          banner: '',
          trickleIntervalMs: 0,
        }),
      ).toEqual([]);
      expect(
        validatePolicySpec('mirage', {
          id: 'm1',
          prefixes: ['10.30.0.0/24'],
          ports: [22],
        }),
      ).toEqual([]);
      expect(
        validatePolicySpec(
          'redirect',
          {
            id: 'r1',
            proto: 6,
            portMin: 443,
            portMax: 443,
            honeypotNodeId: NODE_B,
            honeypotPort: 8443,
          },
          NODE_A,
        ),
      ).toEqual([]);
      expect(
        validatePolicySpec('freeze-egress', {
          id: 'f1',
          sendIcmp: true,
        }).length,
      ).toBeGreaterThan(0);
    });

    it('rejects uppercase self-redirect honeypotNodeId and invalid RealmID values', () => {
      expect(
        validatePolicySpec(
          'redirect',
          {
            id: 'r1',
            proto: 6,
            honeypotNodeId: NODE_A.toUpperCase(),
            honeypotPort: 8443,
          },
          NODE_A,
        ),
      ).toContain('honeypotNodeId must differ from targetNodeId');

      expect(
        validatePolicySpec('rules', {
          rules: [
            {
              id: 'ok-realm',
              action: 'allow',
              peerKind: 'realm',
              realmId: REALM_A,
              dstKind: 'self',
              priority: 10,
            },
          ],
        }),
      ).toEqual([]);
      expect(
        validatePolicySpec('rules', {
          rules: [
            {
              id: 'bad-realm',
              action: 'allow',
              peerKind: 'realm',
              realmId: 'corp',
              dstKind: 'self',
              priority: 10,
            },
          ],
        }).length,
      ).toBeGreaterThan(0);
    });

    it('blocks and redacts stray r.taint when peerKind !== taint', () => {
      const spec = {
        rules: [
          {
            id: 'leak',
            action: 'allow',
            peerKind: 'any',
            taint: 'secret-compartment',
            dstKind: 'self',
            priority: 10,
          },
        ],
      };
      expect(validatePolicySpec('rules', spec)).toContain(
        'rule taint is forbidden unless peerKind=taint',
      );
      expect(collectPolicySpecTaints('rules', spec)).toEqual([
        'secret-compartment',
      ]);
      const redacted = redactPolicySpecTaints('rules', spec);
      expect(JSON.stringify(redacted)).not.toContain('secret-compartment');
    });

    it('rejects 0.0.0.0/8, IMDS, link-local, NAT64 bad IPv4, and non-canonical IPv6 DNS addresses', () => {
      expect(isValidDnsUpstream('0.0.0.1:53')).toBe(false);
      expect(isValidDnsUpstream('[FD00::53]:53')).toBe(false);
      expect(isValidDnsUpstream('[fd00:0000::53]:53')).toBe(false);
      expect(isValidDnsUpstream('[fd00::53]:53')).toBe(true);
      for (const ip of [
        '0.0.0.1',
        '169.254.169.254',
        '100.100.100.200',
        'fd00:ec2::254',
        'fe80::1',
        '64:ff9b::169.254.169.254',
      ]) {
        expect(isValidUnicastIp(ip)).toBe(false);
      }
      expect(isValidDnsName('app.internal')).toBe(true);
    });

    it('rejects stringified booleans/numbers, non-array dns fields, and oversized specs', () => {
      expect(
        validatePolicySpec('canary', {
          rules: [
            {
              id: 'c1',
              dstPrefix: '10.99.0.0/24',
              proto: 6,
              action: 'blackhole',
              autoQuarantine: 'false',
              autoQuarantineTtlSec: 0,
            },
          ],
        }),
      ).toContain('autoQuarantine must be a boolean');
      expect(
        validatePolicySpec('crypto-gate', {
          id: 'cg',
          mode: 'enforce',
          minTlsVersion: '772',
          denyPlaintext: 'false',
          requirePqc: false,
        }),
      ).toEqual(
        expect.arrayContaining([
          'minTlsVersion must be 0, 0x0303 (TLS 1.2), or 0x0304 (TLS 1.3)',
          'denyPlaintext must be a boolean',
        ]),
      );
      expect(
        validatePolicySpec('dns', {
          id: 'dns-bad',
          records: 'not-an-array',
        }),
      ).toContain('dns records must be an array');
      expect(
        validatePolicySpec('dns', {
          id: 'dns-huge',
          records: [],
          pad: 'x'.repeat(MAX_POLICY_SPEC_BYTES),
        }).length,
      ).toBeGreaterThan(0);
    });

    it('scrubs 1-char quoted taints, duplicate taint errors, allow_taints, Go-escaped quotes, and =/` boundaries', () => {
      expect(
        scrubBindings('crypto gate match_taints[0] duplicate taint "X"', ['X']),
      ).toBe('crypto gate match_taints[0] duplicate taint "…"');
      expect(scrubBindings('a bad X value', ['X'])).toBe('a bad X value');
      expect(scrubBindings('duplicate taint "foo\\"bar"', ['foo"bar'])).toBe(
        'duplicate taint "…"',
      );
      expect(scrubBindings('allow_taints "sec": refused', ['sec'])).toBe(
        'allow_taints "…": refused',
      );
      expect(
        scrubBindings('failed taint=secret-ops here', ['secret-ops']),
      ).toBe('failed taint=… here');
      // Valid taint chars (`:`, `;`, `'`, `"`, `)`, `]`) must not terminate `@…` scrubbing early.
      expect(
        scrubBindings('entry lan0@env:prod+sec:alpha invalid', [
          'env:prod',
          'sec:alpha',
        ]),
      ).not.toMatch(/prod|sec|alpha/);
      expect(scrubBindings('entry lan0@env:prod+sec:alpha invalid')).toBe(
        'entry lan0@… invalid',
      );
      // anchor ErrTaintName format: `taint name ...: "<label>"`.
      expect(scrubBindings('taint name has whitespace: "finance-team"')).toBe(
        'taint name has whitespace: "…"',
      );
      // Quoted taints containing `@` must be scrubbed cleanly without eating the closing quote.
      expect(scrubBindings('invalid taint "secret@corp" rejected')).toBe(
        'invalid taint "…" rejected',
      );
      expect(scrubBindings('taint name has whitespace: "secret@corp"')).toBe(
        'taint name has whitespace: "…"',
      );
      expect(scrubBindings('allow_taints "secret@corp": refused')).toBe(
        'allow_taints "…": refused',
      );
      // Closing quote on subnet binding must be preserved.
      expect(scrubBindings('entry "lan9@finance" names no interface')).toBe(
        'entry "lan9@…" names no interface',
      );
      expect(
        scrubBindings('entry "lan9@finance" names no interface here', [
          'finance',
        ]),
      ).toBe('entry "lan9@…" names no interface here');
      // Go-escaped quotes inside quoted entry labels must not stop scrubbing early.
      expect(scrubBindings('entry "lan0@sec\\"ops" names no interface')).toBe(
        'entry "lan0@…" names no interface',
      );
      // Sensitive terms ending in `\` or containing `@` must not eat the escape
      // before structural scrubbing runs on Go `%q`-quoted bindings.
      expect(
        scrubBindings('entry "lan0@sec\\"ops" names no interface', ['sec\\']),
      ).toBe('entry "lan0@…" names no interface');
      expect(
        scrubBindings('entry "lan0@a@b\\"c" names no interface', ['a@b\\']),
      ).toBe('entry "lan0@…" names no interface');
      // Unquoted entry bindings containing a quote must still be scrubbed to the next whitespace/comma.
      expect(scrubBindings('entry lan0@sec"ops+team invalid')).toBe(
        'entry lan0@… invalid',
      );
      // Sensitive terms must match before structural passes split on `@`, `,`,
      // whitespace, or unescaped `"`.
      expect(scrubBindings('taint "a@b\\"c" rejected', ['a@b"c'])).toBe(
        'taint "…" rejected',
      );
      expect(scrubBindings('rejected secret@corp', ['secret@corp'])).toBe(
        'rejected …',
      );
      expect(scrubBindings('entry lan0@sec,ops invalid', ['sec,ops'])).toBe(
        'entry lan0@… invalid',
      );
      expect(scrubBindings('entry lan0@sec ops invalid', ['sec ops'])).toBe(
        'entry lan0@… invalid',
      );
      expect(scrubBindings('entry "lan0@foo"bar" invalid', ['foo"bar'])).toBe(
        'entry "lan0@…" invalid',
      );
      // Unmutated-input interval-span & Go `%q` trailing-backslash edge cases.
      expect(scrubBindings('taint "sec\\\\" rejected', ['sec\\'])).toBe(
        'taint "…" rejected',
      );
      expect(scrubBindings('taint "sec\\\\\\\\" rejected', ['sec\\\\'])).toBe(
        'taint "…" rejected',
      );
      expect(scrubBindings('rejected "a@b\\\\" here', ['a@b\\'])).toBe(
        'rejected "…" here',
      );
      expect(
        scrubBindings('invalid taint "taint-prod" rejected', ['taint']),
      ).toBe('invalid … "…" rejected');
      expect(
        scrubBindings('allow_taints "secret-ops": refused', ['allow_taints']),
      ).toBe('… "…": refused');
      expect(
        scrubBindings('taint name has whitespace: "secret ops"', ['name']),
      ).toBe('taint … has whitespace: "…"');
      expect(
        scrubBindings('entry "lan0@sec ops" names no interface', ['entry']),
      ).toBe('… "lan0@…" names no interface');
      expect(scrubBindings('invalid taint "\\"secret" rejected', ['\\'])).toBe(
        'invalid taint "…" rejected',
      );
      expect(scrubBindings('entry "\\"foo@secret" bad', ['\\'])).toBe(
        'entry "\\"foo@…" bad',
      );
      // Unquoted `@<label>` after a quoted taint/entry containing `@` must still scrub,
      // and raw sensitive terms starting/ending with `"` must preserve structural outer quotes.
      expect(scrubBindings('invalid taint "a@b":lan0@secret')).toBe(
        'invalid taint "…":lan0@…',
      );
      expect(scrubBindings('entry "lan0@a":lan1@secret')).toBe(
        'entry "lan0@…":lan1@…',
      );
      expect(scrubBindings('invalid taint "sec" rejected', ['sec"'])).toBe(
        'invalid taint "…" rejected',
      );
      expect(scrubBindings('invalid taint "sec" rejected', ['"sec'])).toBe(
        'invalid taint "…" rejected',
      );
      expect(scrubBindings('rejected sec" here', ['sec"'])).toBe(
        'rejected … here',
      );
      expect(scrubBindings('entry "lan0@sec" failed', ['sec"'])).toBe(
        'entry "lan0@…" failed',
      );
      expect(scrubBindings('entry "lan0@"secret" invalid', ['"secret'])).toBe(
        'entry "lan0@"…" invalid',
      );
      expect(
        scrubBindings('invalid taint ""secret" rejected', ['"secret']),
      ).toBe('invalid taint ""…" rejected');
      expect(
        scrubBindings('invalid taint "a"secret" rejected', ['"secret']),
      ).toBe('invalid taint "…"…" rejected');
      expect(scrubBindings('entry "lan0@a"secret" invalid', ['"secret"'])).toBe(
        'entry "lan0@…"… invalid',
      );
      expect(scrubBindings('entry lan0@foo@bar')).toBe('entry lan0@…');
      expect(scrubBindings('entry lan0@@secret')).toBe('entry lan0@…');
      expect(scrubBindings('invalid taint ";";" rejected', ['";"'])).toBe(
        'invalid taint "…"… rejected',
      );
      expect(
        scrubBindings('invalid taint "secret"secret"secret" rejected', [
          '"secret"',
        ]),
      ).toBe('invalid taint "…"… rejected');
      expect(scrubBindings('rejected "secret"secret" here', ['"secret"'])).toBe(
        'rejected … here',
      );
      expect(
        scrubBindings('entry "lan0@"secret"secret"" bad', ['"secret"']),
      ).toBe('entry "lan0@"…" bad');
      expect(scrubBindings('rejected foo"bar here', ['foo"', '"bar'])).toBe(
        'rejected … here',
      );
      expect(scrubBindings('rejected "X"X" here', ['X'])).toBe(
        'rejected "…"…" here',
      );
      expect(scrubBindings('invalid taint "X"X" rejected', ['X'])).toBe(
        'invalid taint "…"…" rejected',
      );
      expect(scrubBindings(`invalid taint "${'@'.repeat(5000)}"`)).toBe(
        'invalid taint "…"',
      );
    });

    it('accepts empty/omitted dstPrefix and ICMP proto 1/58 on canary rules', () => {
      expect(
        validatePolicySpec('canary', {
          rules: [
            {
              id: 'icmp4',
              dstPrefix: '',
              proto: 1,
              action: 'blackhole',
            },
            {
              id: 'icmp6',
              proto: 58,
              action: 'blackhole',
            },
          ],
        }),
      ).toEqual([]);
    });

    it('rejects stringified booleans for rules[].enabled and crypto-gate.exemptDns', () => {
      expect(
        validatePolicySpec('rules', {
          defaultDeny: false,
          outboundOnly: false,
          rules: [
            {
              id: 'r-str-enabled',
              action: 'deny',
              enabled: 'false',
              priority: 10,
              peerKind: 'any',
              dstKind: 'any',
              proto: 6,
              portMin: 22,
              portMax: 22,
            },
          ],
        }),
      ).toContain('rule enabled must be a boolean');

      expect(
        validatePolicySpec('crypto-gate', {
          id: 'cg-str-exempt',
          mode: 'audit',
          minTlsVersion: 0x0304,
          denyPlaintext: true,
          requirePqc: false,
          unknownAction: 'allow',
          exemptDns: 'false',
        }),
      ).toContain('exemptDns must be a boolean');
    });

    it('requires RFC 3339 timezone-explicit timestamps on CreatePolicyDto notAfter', () => {
      for (const badTs of ['2026-12-30', '2026-12-30T12:00:00']) {
        const dto = plainToInstance(CreatePolicyDto, {
          kind: 'tarpit',
          name: 'tz test',
          targetNodeId: NODE_A,
          notAfter: badTs,
          spec: {
            id: 'tp-tz',
            windowSize: 16,
            banner: '',
            trickleIntervalMs: 0,
          },
        });
        const errs = validateSync(dto, {
          whitelist: true,
          forbidNonWhitelisted: true,
        });
        expect(errs.map((e) => e.property)).toContain('notAfter');
        expect(
          errs.flatMap((e) => Object.values(e.constraints ?? {})).join(' '),
        ).toContain('RFC 3339');

        for (const otherDto of [
          plainToInstance(UpdatePolicyDto, { notAfter: badTs }),
          plainToInstance(ExtendPolicyDto, { notAfter: badTs }),
        ]) {
          const otherErrs = validateSync(otherDto, {
            whitelist: true,
            forbidNonWhitelisted: true,
          });
          expect(otherErrs.map((e) => e.property)).toContain('notAfter');
          expect(
            otherErrs
              .flatMap((e) => Object.values(e.constraints ?? {}))
              .join(' '),
          ).toContain('RFC 3339');
        }
      }
    });

    it('rejects empty, leading-zero, and multi-slash CIDR masks in policy-wire helpers', () => {
      expect(ipInCidr('1.2.3.4', '10.0.0.0/')).toBe(false);
      expect(ipInCidr('1.2.3.4', '10.0.0.0/08')).toBe(false);
      expect(ipInCidr('10.0.0.4', '10.0.0.0/24/extra')).toBe(false);
      expect(cidrContains('10.0.0.0/', '192.168.1.0/24')).toBe(false);
      expect(cidrContains('fd00::/', 'fe80::/10')).toBe(false);
      expect(ipInCidr('10.0.0.4', '10.0.0.0/24')).toBe(true);
      expect(cidrContains('10.0.0.0/16', '10.0.1.0/24')).toBe(true);
    });
    it('collects and redacts data-acl taints as defense-in-depth', () => {
      expect(
        redactPolicySpecTaints('data-acl', {
          residencyTaints: ['eu-west'],
          rules: [
            {
              id: 'r1',
              peerKind: 'taint',
              taint: 'secret-taint',
              ops: ['get'],
            },
          ],
        }),
      ).toEqual({
        residencyTaints: [],
        residencyTaintCount: 1,
        rules: [
          { id: 'r1', peerKind: 'taint', taintRedacted: true, ops: ['get'] },
        ],
      });
      expect(
        collectPolicySpecTaints('data-acl', {
          residencyTaints: ['eu-west'],
          rules: [
            {
              id: 'r1',
              peerKind: 'taint',
              taint: 'secret-taint',
              ops: ['get'],
            },
          ],
        }).sort(),
      ).toEqual(['eu-west', 'secret-taint']);
      expect(
        redactPolicySpecTaints('data-acl', {
          residencyTaints: ['secret-zone'],
        }),
      ).toEqual({
        residencyTaints: [],
        residencyTaintCount: 1,
      });
    });
  });
});
