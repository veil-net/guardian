import { kindProblems } from './flow-kinds';
import { addressOrNetwork, flowQueryProblems, rfc3339 } from './flow-query.dto';

/**
 * What a query's route takes, as a finding's saved query is held to it
 * (`flowQueryProblems`), and the two checks of its own the routes use.
 */
describe('flow query DTOs', () => {
  describe('flowQueryProblems', () => {
    it('takes a query as its tool’s route would', () => {
      expect(
        flowQueryProblems('search_flow_records', {
          process: ['python3'],
          from: '2026-12-13T10:00:00Z',
          to: '2026-12-13T11:00:00Z',
        }),
      ).toEqual([]);
      expect(
        flowQueryProblems('summarize_flow_records', {
          groupBy: ['process', 'time'],
          bucket: '5m',
        }),
      ).toEqual([]);
      expect(
        flowQueryProblems('compare_flow_windows', {
          baselineFrom: '2026-12-06T00:00:00Z',
          baselineTo: '2026-12-13T00:00:00Z',
          groupBy: ['process', 'serverName'],
        }),
      ).toEqual([]);
    });

    it('takes a kind with its own filters, groupings and sorts on search and summarize', () => {
      expect(
        flowQueryProblems('search_flow_records', {
          kind: 'probes',
          direction: 'inbound',
          prober: '203.0.113.0/24',
          overflow: false,
        }),
      ).toEqual([]);
      expect(
        flowQueryProblems('summarize_flow_records', {
          kind: 'refusals',
          stage: ['knock'],
          sourceAddress: '198.51.100.7',
          groupBy: ['reason', 'time'],
          bucket: '5m',
          sort: 'refusals',
        }),
      ).toEqual([]);
    });

    it('refuses a kind it does not know, and a kind on the comparison, which reads flows only', () => {
      expect(
        flowQueryProblems('search_flow_records', { kind: 'circuits' }),
      ).toEqual([expect.stringMatching(/^kind must be one of/)]);
      expect(
        flowQueryProblems('compare_flow_windows', {
          kind: 'probes',
          baselineFrom: '2026-12-06T00:00:00Z',
          baselineTo: '2026-12-13T00:00:00Z',
          groupBy: ['process'],
        }),
      ).toEqual(['property kind should not exist']);
    });

    it('names what the route would refuse: a realm, a field it does not know, a value it cannot take', () => {
      expect(
        flowQueryProblems('search_flow_records', {
          realmId: '0b6c1a5e-0000-4000-8000-0000000000aa',
        }),
      ).toEqual(['property realmId should not exist']);
      expect(
        flowQueryProblems('search_flow_records', { process: 'python3' }),
      ).toEqual(expect.arrayContaining(['process must be an array']));
      expect(
        flowQueryProblems('summarize_flow_records', { process: ['sshd'] }),
      ).toEqual(expect.arrayContaining([expect.stringMatching(/^groupBy/)]));
      expect(
        flowQueryProblems('compare_flow_windows', {
          baselineFrom: '2026-W49',
          baselineTo: '2026-12-13T00:00:00Z',
          groupBy: ['time'],
        }),
      ).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^baselineFrom must be a date and time/),
          expect.stringMatching(/^each value in groupBy/),
        ]),
      );
      // An outcome is no grouping a comparison takes: across an anchor that
      // starts sending outcomes, every group would come back new.
      expect(
        flowQueryProblems('compare_flow_windows', {
          baselineFrom: '2026-12-06T00:00:00Z',
          baselineTo: '2026-12-13T00:00:00Z',
          groupBy: ['outcome'],
        }),
      ).toEqual([expect.stringMatching(/^each value in groupBy/)]);
    });
  });

  it('refuses a filter set to null, which would match nothing, and a value no record has', () => {
    for (const [args, problem] of [
      [{ kind: 'probes', overflow: null }, /^overflow must be a boolean/],
      [{ kind: 'refusals', overflow: null }, /^overflow must be a boolean/],
      [{ joined: null }, /^joined must be a boolean/],
      [{ jitElevated: null }, /^jitElevated must be a boolean/],
      [{ minBytes: null }, /^minBytes must be an integer/],
      [{ kind: 'probes', direction: 'sideways' }, /^direction must be one of/],
      [{ kind: 'probes', prober: '10.0.0.0/33' }, /^prober /],
      [{ kind: 'refusals', sourceAddress: 'fe80::1%eth0' }, /^sourceAddress /],
      [{ outcome: ['maybe'] }, /^each value in outcome/],
    ] as const) {
      expect(flowQueryProblems('search_flow_records', args)).toEqual(
        expect.arrayContaining([expect.stringMatching(problem)]),
      );
    }
  });

  it('refuses a null limit on search, summarize, and compare', () => {
    expect(flowQueryProblems('search_flow_records', { limit: null })).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^limit must be an integer/),
      ]),
    );
    expect(
      flowQueryProblems('summarize_flow_records', {
        groupBy: ['process'],
        limit: null,
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^limit must be an integer/),
      ]),
    );
    expect(
      flowQueryProblems('compare_flow_windows', {
        baselineFrom: '2026-12-06T00:00:00Z',
        baselineTo: '2026-12-13T00:00:00Z',
        groupBy: ['process'],
        limit: null,
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^limit must be an integer/),
      ]),
    );
  });

  it('ignores explicit null on optional sort and cross-kind filters in kindProblems', () => {
    expect(kindProblems('probes', { sort: null } as never, 'search')).toEqual(
      [],
    );
    expect(
      kindProblems('flows', { direction: null } as never, 'search'),
    ).toEqual([]);
  });

  it('refuses a null bucket, which no default would replace', () => {
    for (const kind of ['flows', 'probes', 'refusals']) {
      expect(
        flowQueryProblems('summarize_flow_records', {
          kind,
          groupBy: ['time'],
          bucket: null,
        }),
      ).toEqual([expect.stringMatching(/^bucket must be one of/)]);
    }
  });

  it('reads an instant only as RFC 3339 writes one', () => {
    for (const good of [
      '2026-12-13T10:00:00Z',
      '2026-12-13T10:00:00.123Z',
      '2026-12-13T10:00:00+01:00',
      '2028-02-29T23:59:59-14:00',
    ]) {
      expect(rfc3339(good)).toBe(true);
    }
    for (const bad of [
      '2026-W50',
      '2026-W50-1',
      '2026-347',
      '20261213T100000Z',
      '2026-12-13T10Z',
      '2026-13-13T10:00:00Z',
      // A day its month does not have, which Date rolls into the next month.
      '2026-02-29T00:00:00Z',
      '2026-02-30T10:00:00Z',
      '2026-11-31T00:00:00Z',
      // RFC 3339's hour is 00 to 23, which Date reads as the next midnight.
      '2026-12-13T24:00:00Z',
      '2026-12-13T10:60:00Z',
      '2026-12-13T10:00:00+24:00',
      '2026-12-13',
      42,
    ]) {
      expect(rfc3339(bad)).toBe(false);
    }
  });

  it('takes an address or a network, but no IPv6 zone', () => {
    expect(addressOrNetwork('10.0.0.0/8')).toBe(true);
    expect(addressOrNetwork('fe80::1')).toBe(true);
    expect(addressOrNetwork('fe80::1%eth0')).toBe(false);
    expect(addressOrNetwork('fe80::%eth0/64')).toBe(false);
  });

  it('rejects duplicate outcome or fields entries', () => {
    expect(
      flowQueryProblems('search_flow_records', {
        outcome: ['answered', 'answered'],
      }).length,
    ).toBeGreaterThan(0);
    expect(
      flowQueryProblems('search_flow_records', {
        fields: ['protocol', 'protocol'],
      }).length,
    ).toBeGreaterThan(0);
    expect(
      flowQueryProblems('search_flow_records', {
        outcome: ['answered', 'refused'],
        fields: ['protocol', 'bytesToServer'],
      }),
    ).toEqual([]);
  });
});
