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

  it('getText enforces streamed byte cap, rejects binary/invalid UTF-8, and points to streaming endpoint', async () => {
    const chunkedTooLarge = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(200_000).fill(0x61));
        controller.enqueue(new Uint8Array(100_000).fill(0x62));
        controller.close();
      },
    });
    const binaryBody = new Uint8Array([0x48, 0x00, 0x69]);
    const badUtf8 = new Uint8Array([0xff, 0xfe, 0xfd]);

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(chunkedTooLarge, {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(binaryBody, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(badUtf8, {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        }),
      )
      .mockResolvedValueOnce(
        new Response('hello utf8', {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        }),
      );

    await expect(
      client.getText('/x', { accessToken: 'tok' }, { maxBytes: 262_144 }),
    ).rejects.toThrow(/streaming HTTP endpoint/i);
    await expect(client.getText('/x', { accessToken: 'tok' })).rejects.toThrow(
      /binary.*streaming HTTP endpoint/i,
    );
    await expect(client.getText('/x', { accessToken: 'tok' })).rejects.toThrow(
      /UTF-8.*streaming HTTP endpoint/i,
    );
    await expect(client.getText('/x', { accessToken: 'tok' })).resolves.toEqual(
      {
        text: 'hello utf8',
        contentType: 'text/plain; charset=utf-8',
        bytes: 10,
      },
    );
  });

  it('putText enforces UTF-8 byte cap and sends raw body with Bearer header', async () => {
    const fetchSpy = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ etag: '"ok"' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    global.fetch = fetchSpy;

    await expect(
      client.putText(
        '/obj',
        { accessToken: 'tok' },
        'é'.repeat(131_073), // 262_146 UTF-8 bytes
      ),
    ).rejects.toThrow(/262144|256 KiB/);
    expect(fetchSpy).not.toHaveBeenCalled();

    const res = await client.putText(
      '/obj',
      { accessToken: 'tok', sourceAddr: '198.51.100.2' },
      'hello',
      { query: { key: 'a/b.txt' }, contentType: 'text/plain' },
    );
    expect(res).toEqual({ etag: '"ok"' });
    const [url, init] = fetchSpy.mock.calls[0] as [URL, RequestInit];
    expect(url.toString()).toBe('http://api:3001/obj?key=a%2Fb.txt');
    expect(init.method).toBe('PUT');
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer tok',
      'X-Forwarded-For': '198.51.100.2',
      'Content-Type': 'text/plain',
      'Content-Length': '5',
    });
  });
});
