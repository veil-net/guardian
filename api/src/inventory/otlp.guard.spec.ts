import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import { bearerMatches, OtlpTokenGuard } from './otlp.guard';

const TOKEN = 'x'.repeat(43);

describe('bearerMatches', () => {
  it('takes the token as a bearer, the scheme in any case', () => {
    expect(bearerMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`  BEARER   ${TOKEN} `, TOKEN)).toBe(true);
  });

  it('refuses anything else, a token of another length included', () => {
    for (const header of [
      undefined,
      '',
      TOKEN,
      `Basic ${TOKEN}`,
      `Bearer ${TOKEN}x`,
      `Bearer ${TOKEN.slice(1)}`,
      `Bearer ${'y'.repeat(43)}`,
      `Bearer ${TOKEN} ${TOKEN}`,
    ]) {
      expect(bearerMatches(header, TOKEN)).toBe(false);
    }
  });
});

describe('OtlpTokenGuard', () => {
  const guard = (token: string) =>
    new OtlpTokenGuard({
      getOrThrow: () => ({ token }),
    } as unknown as ConfigService);
  const context = (authorization?: string) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ headers: { authorization }, ip: '172.18.0.5' }),
      }),
    }) as unknown as ExecutionContext;

  it('lets the collector in with the token', () => {
    expect(guard(TOKEN).canActivate(context(`Bearer ${TOKEN}`))).toBe(true);
  });

  it('is a 401 for any other bearer, or none', () => {
    expect(() => guard(TOKEN).canActivate(context())).toThrow(
      UnauthorizedException,
    );
    expect(() =>
      guard(TOKEN).canActivate(context(`Bearer ${'z'.repeat(43)}`)),
    ).toThrow(UnauthorizedException);
  });
});
