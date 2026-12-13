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
    });
  });

  it('reads an instant only as RFC 3339 writes one', () => {
    for (const good of [
      '2026-12-13T10:00:00Z',
      '2026-12-13T10:00:00.123Z',
      '2026-12-13T10:00:00+01:00',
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
});
