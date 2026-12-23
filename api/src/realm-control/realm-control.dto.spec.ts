import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  BlockNodeDto,
  IssueControlCredentialDto,
  SetSubnetsDto,
} from './realm-control.dto';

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

  it('takes a block reason of 256 bytes and refuses one past it', async () => {
    const reason = (r: string) =>
      problems(plainToInstance(BlockNodeDto, { reason: r }));

    expect(await reason('a'.repeat(256))).toEqual([]);
    expect(await reason('é'.repeat(129))).not.toEqual([]);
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
});
