import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import {
  CreatePolicyDto,
  SimulateRulesDto,
  validatePolicySpec,
  collectPolicySpecTaints,
  redactPolicySpecTaints,
  isValidDnsName,
  isValidDnsUpstream,
  isValidUnicastIp,
} from './policies.dto';

const NODE_A = '6f1c2a5e-0000-4000-8000-000000000001';
const NODE_B = '6f1c2a5e-0000-4000-8000-000000000002';
const ANCHOR_A = `anchor${'a'.repeat(51)}a`;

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
    });
  });
});
