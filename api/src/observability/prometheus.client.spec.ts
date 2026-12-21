import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import { PrometheusClient } from './prometheus.client';

/**
 * Every way the store can fail to answer is a 503, never a 500 or an empty
 * fleet: down, refusing, or sending a body that is not the answer.
 */
describe('PrometheusClient', () => {
  const client = new PrometheusClient({
    getOrThrow: () => 'http://prometheus:9090/',
  } as unknown as ConfigService);

  const answers = (response: Response | Error) =>
    jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() =>
        response instanceof Error
          ? Promise.reject(response)
          : Promise.resolve(response),
      );

  afterEach(() => jest.restoreAllMocks());

  it('reads a sample, and drops one that is not a finite number', async () => {
    const fetch = answers(
      Response.json({
        status: 'success',
        data: {
          result: [
            { metric: { node: 'a' }, value: [1, '3'] },
            { metric: { node: 'b' }, value: [1, 'NaN'] },
          ],
        },
      }),
    );

    await expect(client.instant('up')).resolves.toEqual([
      { labels: { node: 'a' }, value: 3 },
    ]);
    expect(fetch.mock.calls[0][0]).toBe('http://prometheus:9090/api/v1/query');
    expect(fetch.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'query=up',
    });
  });

  it.each([
    ['unreachable', new TypeError('fetch failed')],
    ['answering an error', new Response('down', { status: 502 })],
    ['refusing the query', Response.json({ status: 'error' })],
    ['sending HTML', new Response('<html>', { status: 200 })],
    ['sending null', Response.json(null)],
  ])('is a 503 when the store is %s', async (_, response) => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    answers(response);

    await expect(client.instant('up')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
