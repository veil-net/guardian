import {
  GuardianApiClient,
  GuardianApiError,
  readBoundedText,
} from './guardian-api.client';

describe('GuardianApiClient', () => {
  const originalFetch = global.fetch;

  const client = new GuardianApiClient({
    apiInternalUrl: 'http://api:3001',
    publicUrl: 'https://guardian.example.gov',
    keycloakTokenUrl:
      'https://keycloak:8443/auth/realms/guardian/protocol/openid-connect/token',
    requestTimeoutMs: 5_000,
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('refuses protocol-relative paths that escape the configured internal origin', async () => {
    const fetchSpy = jest.fn();
    global.fetch = fetchSpy;

    await expect(
      client.get('//evil.internal/steal', { accessToken: 'tok' }),
    ).rejects.toThrow(GuardianApiError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('forwards Bearer token, X-Forwarded-For, query params, and redirect: error', async () => {
    const fetchSpy = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    global.fetch = fetchSpy;

    const result = await client.get(
      '/realms',
      { accessToken: 'jwt-123', sourceAddr: '198.51.100.7' },
      { status: 'active', empty: '', omitted: undefined },
    );
    expect(result).toEqual({ ok: true });
    const [url, init] = fetchSpy.mock.calls[0] as [URL, RequestInit];
    expect(url.toString()).toBe('http://api:3001/realms?status=active');
    expect(init.redirect).toBe('error');
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer jwt-123',
      'X-Forwarded-For': '198.51.100.7',
    });
  });

  it('handles 204 No Content and extracts Nest string/array error messages', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: ['field a', 'field b'] }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response('plain failure', {
          status: 502,
          headers: { 'content-type': 'text/plain' },
        }),
      );

    await expect(
      client.delete('/realms/1', { accessToken: 'tok' }),
    ).resolves.toEqual({ ok: true });
    await expect(
      client.post('/realms', { accessToken: 'tok' }, {}),
    ).rejects.toThrow('field a; field b');
    await expect(client.get('/realms', { accessToken: 'tok' })).rejects.toThrow(
      'plain failure',
    );
  });

  it('maps fetch/timeout failures to 503 GuardianApiError and reports checkReady accurately', async () => {
    global.fetch = jest
      .fn()
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))
      .mockRejectedValueOnce(new Error('down'));

    await expect(
      client.get('/realms', { accessToken: 'tok' }),
    ).rejects.toMatchObject({
      status: 503,
    });
    await expect(client.checkReady()).resolves.toBe(true);
    await expect(client.checkReady()).resolves.toBe(false);
  });

  it('rejects oversized upstream responses before buffering into memory', async () => {
    const big = new Response('x'.repeat(200), {
      status: 200,
      headers: { 'content-length': '200' },
    });
    await expect(readBoundedText(big, 100)).rejects.toThrow(/exceeded 100/);
  });

  it('maps mid-body stream/timeout errors to 503 GuardianApiError', async () => {
    const brokenStream = new ReadableStream<Uint8Array>({
      pull() {
        return Promise.reject(new DOMException('timed out', 'TimeoutError'));
      },
    });
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(new Response(brokenStream, { status: 200 }));

    await expect(
      client.get('/realms', { accessToken: 'tok' }),
    ).rejects.toMatchObject({
      status: 503,
    });
  });

  it('captures Retry-After on upstream error responses in GuardianApiError', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Too many requests' }), {
          status: 429,
          headers: {
            'content-type': 'application/json',
            'retry-after': '45',
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Too many requests' }), {
          status: 429,
          headers: { 'content-type': 'application/json' },
        }),
      );

    await expect(
      client.post('/agent/oauth/refresh', { accessToken: 'tok' }, {}),
    ).rejects.toMatchObject({
      status: 429,
      message: 'Too many requests',
      retryAfter: '45',
    });

    await expect(
      client.post('/agent/oauth/refresh', { accessToken: 'tok' }, {}),
    ).rejects.toMatchObject({
      status: 429,
      retryAfter: undefined,
    });
  });
});
