import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  BlockNodeDto,
  CollectSnapshotDto,
  IssueControlCredentialDto,
  KillFlowsDto,
  QuarantineNodeDto,
  RekeyNodeDto,
  SetSubnetsDto,
} from './realm-control.dto';

const VALID_ANCHOR = `anchor${'a'.repeat(51)}a`;

const problems = async (dto: object): Promise<string[]> =>
  (await validate(dto)).flatMap((e) => Object.values(e.constraints ?? {}));

describe('the control DTOs hold what anchor holds', () => {
  it('takes a subnet entry of 255 bytes and refuses one of 256, counted in UTF-8', async () => {
    const entries = (...subnets: string[]) =>
      problems(plainToInstance(SetSubnetsDto, { subnets }));

    expect(await entries('a'.repeat(255), `lan0@${'é'.repeat(125)}`)).toEqual(
      [],
    );
    expect(await entries('a'.repeat(256))).not.toEqual([]);
    // 128 two-byte characters: 128 characters, 256 bytes.
    expect(await entries(`lan0@${'é'.repeat(128)}`)).not.toEqual([]);
    expect(await entries('')).not.toEqual([]);
    expect(await entries('*')).toEqual([]);
  });

  it('takes a block reason of 256 bytes and refuses one past it or blank whitespace', async () => {
    const reason = (r: string) =>
      problems(plainToInstance(BlockNodeDto, { reason: r }));

    expect(await reason('a'.repeat(256))).toEqual([]);
    expect(await reason('é'.repeat(129))).not.toEqual([]);
    expect(await reason('   ')).not.toEqual([]);
    expect(await reason('\t\n')).not.toEqual([]);
  });

  it('accepts policy, data, and all five control powers and rejects invalid ones', async () => {
    const powersOf = (powers: string[]) =>
      problems(plainToInstance(IssueControlCredentialDto, { powers }));

    expect(await powersOf(['policy'])).toEqual([]);
    expect(await powersOf(['data'])).toEqual([]);
    expect(
      await powersOf(['block', 'taint', 'subnets', 'policy', 'data']),
    ).toEqual([]);
    expect(await powersOf([])).not.toEqual([]);
    expect(await powersOf(['policy', 'policy'])).not.toEqual([]);
    expect(await powersOf(['telemetry'])).not.toEqual([]);
    expect(await powersOf(['unknown'])).not.toEqual([]);
  });

  it('validates QuarantineNodeDto reason, allowPeers, allowPrefixes, allowTaints, and array caps', async () => {
    const q = (body: Record<string, unknown>) =>
      problems(plainToInstance(QuarantineNodeDto, body));

    expect(
      await q({
        reason: 'investigating alert',
        allowPeers: [VALID_ANCHOR],
        allowPrefixes: ['10.20.0.0/16', '2001:db8::/32', '0.0.0.0/0'],
        allowTaints: ['soc', 'remediation-1'],
        notAfter: '2030-01-01T00:00:00Z',
      }),
    ).toEqual([]);
    expect(await q({ reason: '' })).not.toEqual([]);
    expect(await q({ reason: '   ' })).not.toEqual([]);
    expect(await q({ reason: 'é'.repeat(129) })).not.toEqual([]);
    expect(await q({ reason: 'ok', allowPeers: ['not-an-id'] })).not.toEqual(
      [],
    );
    expect(
      await q({
        reason: 'ok',
        allowPeers: [`anchor${'a'.repeat(51)}b`],
      }),
    ).not.toEqual([]);
    expect(await q({ reason: 'ok', allowPrefixes: ['10.0.0.1'] })).not.toEqual(
      [],
    );
    expect(
      await q({ reason: 'ok', allowPrefixes: ['10.0.0.0/33'] }),
    ).not.toEqual([]);
    expect(
      await q({ reason: 'ok', allowPrefixes: ['10.0.0.0/08'] }),
    ).not.toEqual([]);
    expect(
      await q({ reason: 'ok', allowPrefixes: ['2001:db8::/129'] }),
    ).not.toEqual([]);
    expect(
      await q({ reason: 'ok', allowPrefixes: ['::ffff:192.0.2.1/128'] }),
    ).not.toEqual([]);
    expect(
      await q({
        reason: 'ok',
        allowPrefixes: ['0:0:0:0:0:ffff:c000:0201/128'],
      }),
    ).not.toEqual([]);
    expect(
      await q({ reason: 'ok', allowPrefixes: ['fe80::1%eth0/64'] }),
    ).not.toEqual([]);
    expect(await q({ reason: 'ok', allowPrefixes: [':::/64'] })).not.toEqual(
      [],
    );
    expect(
      await q({ reason: 'ok', allowPrefixes: ['1.2.3.4::/128'] }),
    ).not.toEqual([]);
    expect(
      await q({ reason: 'ok', allowPrefixes: ['not-an-ip/24'] }),
    ).not.toEqual([]);
    expect(
      await q({
        reason: 'ok',
        allowTaints: Array.from({ length: 65 }, (_, i) => `t${i}`),
      }),
    ).not.toEqual([]);
    expect(
      await q({
        reason: 'ok',
        allowPrefixes: Array.from({ length: 65 }, (_, i) => `10.0.${i}.0/24`),
      }),
    ).not.toEqual([]);
    expect(await q({ reason: 'ok', allowTaints: ['bad taint!'] })).not.toEqual(
      [],
    );
  });

  it('validates KillFlowsDto, RekeyNodeDto, and CollectSnapshotDto bounds', async () => {
    expect(
      await problems(
        plainToInstance(KillFlowsDto, {
          peer: VALID_ANCHOR,
          proto: 6,
          dstPort: 443,
          grantId: 'g'.repeat(64),
        }),
      ),
    ).toEqual([]);
    expect(
      await problems(plainToInstance(KillFlowsDto, { grantId: 'bad\nid' })),
    ).not.toEqual([]);
    expect(
      await problems(plainToInstance(KillFlowsDto, { proto: 256 })),
    ).not.toEqual([]);
    expect(
      await problems(plainToInstance(KillFlowsDto, { dstPort: 65536 })),
    ).not.toEqual([]);
    expect(
      await problems(
        plainToInstance(KillFlowsDto, { grantId: 'é'.repeat(33) }),
      ),
    ).not.toEqual([]);
    expect(
      await problems(plainToInstance(KillFlowsDto, { peer: 'bad' })),
    ).not.toEqual([]);
    expect(await problems(plainToInstance(KillFlowsDto, { peer: '' }))).toEqual(
      [],
    );

    expect(
      await problems(plainToInstance(RekeyNodeDto, { peer: VALID_ANCHOR })),
    ).toEqual([]);
    expect(await problems(plainToInstance(RekeyNodeDto, { peer: '' }))).toEqual(
      [],
    );
    expect(
      await problems(plainToInstance(RekeyNodeDto, { peer: 'bad' })),
    ).not.toEqual([]);

    expect(
      await problems(
        plainToInstance(CollectSnapshotDto, {
          includeCbom: true,
          maxEntries: 65535,
        }),
      ),
    ).toEqual([]);
    expect(
      await problems(
        plainToInstance(CollectSnapshotDto, { maxEntries: 65536 }),
      ),
    ).not.toEqual([]);
    expect(
      await problems(plainToInstance(CollectSnapshotDto, { maxEntries: -1 })),
    ).not.toEqual([]);
  });
});
