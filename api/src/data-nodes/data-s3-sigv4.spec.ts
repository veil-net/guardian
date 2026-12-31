import { createHash, createHmac } from 'node:crypto';

import {
  buildCompleteMultipartUploadXml,
  encodeCanonicalQuery,
  encodeCanonicalUri,
  encodeRfc3986,
  escapeXml,
  MAX_S3_ERROR_XML_BYTES,
  parseCompleteMultipartUploadXml,
  parseInitiateMultipartUploadXml,
  parseListBucketsXml,
  parseListObjectsV2Xml,
  parseS3ErrorBody,
  parseS3ErrorXml,
  S3_DEFAULT_REGION,
  S3_SERVICE,
  signS3Request,
  unescapeXml,
  UNSIGNED_PAYLOAD,
} from './data-s3-sigv4';

describe('data-s3-sigv4', () => {
  const fixedDate = new Date('2026-12-29T18:00:00.000Z');
  const accessKeyId = 'AKIA_TEST_KEY';
  const secretAccessKey = 'secret-test-key-0123456789abcdef';

  it('encodes RFC 3986 URI segments and canonical query parameters deterministically', () => {
    expect(encodeRfc3986("a/b c~d-e_f.g!*'()")).toBe(
      'a%2Fb%20c~d-e_f.g%21%2A%27%28%29',
    );
    expect(encodeCanonicalUri('/my-bucket/dir/hello world+1.json')).toBe(
      '/my-bucket/dir/hello%20world%2B1.json',
    );
    expect(
      encodeCanonicalQuery({
        prefix: 'a/b c',
        'list-type': '2',
        delimiter: '/',
        'continuation-token': undefined,
        'max-keys': '100',
      }),
    ).toBe('delimiter=%2F&list-type=2&max-keys=100&prefix=a%2Fb%20c');
  });

  it('signs control/XML requests with AWS4-HMAC-SHA256 and exact SHA-256 payload hash', () => {
    const body = Buffer.from('<CreateBucketConfiguration/>', 'utf8');
    const expectedPayloadHash = createHash('sha256').update(body).digest('hex');

    const signed = signS3Request({
      method: 'PUT',
      host: '127.0.0.1:19000',
      path: '/backups',
      query: { 'list-type': '2', prefix: 'daily/2026' },
      headers: {
        'Content-Type': 'application/xml',
        'X-Amz-Meta-Owner': 'ops  team',
      },
      body,
      accessKeyId,
      secretAccessKey,
      date: fixedDate,
    });

    expect(signed.amzDate).toBe('20261229T180000Z');
    expect(signed.dateStamp).toBe('20261229');
    expect(signed.payloadHash).toBe(expectedPayloadHash);
    expect(signed.headers['x-amz-content-sha256']).toBe(expectedPayloadHash);
    expect(signed.headers['x-amz-date']).toBe('20261229T180000Z');
    expect(signed.headers.host).toBe('127.0.0.1:19000');

    const expectedCanonicalHeaders =
      'content-type:application/xml\n' +
      'host:127.0.0.1:19000\n' +
      `x-amz-content-sha256:${expectedPayloadHash}\n` +
      'x-amz-date:20261229T180000Z\n' +
      'x-amz-meta-owner:ops team\n';
    const expectedSignedHeaders =
      'content-type;host;x-amz-content-sha256;x-amz-date;x-amz-meta-owner';
    const expectedCanonicalRequest = [
      'PUT',
      '/backups',
      'list-type=2&prefix=daily%2F2026',
      expectedCanonicalHeaders,
      expectedSignedHeaders,
      expectedPayloadHash,
    ].join('\n');
    expect(signed.canonicalRequest).toBe(expectedCanonicalRequest);

    const scope = `20261229/${S3_DEFAULT_REGION}/${S3_SERVICE}/aws4_request`;
    const expectedStringToSign = [
      'AWS4-HMAC-SHA256',
      '20261229T180000Z',
      scope,
      createHash('sha256').update(expectedCanonicalRequest).digest('hex'),
    ].join('\n');
    expect(signed.stringToSign).toBe(expectedStringToSign);

    const hmac = (k: Buffer | string, d: string) =>
      createHmac('sha256', k).update(d, 'utf8').digest();
    const kDate = hmac(`AWS4${secretAccessKey}`, '20261229');
    const kRegion = hmac(kDate, S3_DEFAULT_REGION);
    const kService = hmac(kRegion, S3_SERVICE);
    const kSigning = hmac(kService, 'aws4_request');
    const expectedSig = createHmac('sha256', kSigning)
      .update(expectedStringToSign, 'utf8')
      .digest('hex');

    expect(signed.signature).toBe(expectedSig);
    expect(signed.authorization).toBe(
      `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${expectedSignedHeaders}, Signature=${expectedSig}`,
    );
    expect(signed.headers.authorization).toBe(signed.authorization);
  });

  it('signs streaming PUT requests with UNSIGNED-PAYLOAD and accepts secret Buffer', () => {
    const secretBuf = Buffer.from(secretAccessKey, 'utf8');
    const signed = signS3Request({
      method: 'PUT',
      host: '127.0.0.1:19000',
      path: '/backups/reports/q4 & summary.json',
      headers: {
        'Content-Type': 'application/json',
        'x-amz-storage-class': 'STANDARD',
      },
      payloadHash: UNSIGNED_PAYLOAD,
      accessKeyId,
      secretAccessKey: secretBuf,
      date: fixedDate,
    });

    expect(signed.payloadHash).toBe('UNSIGNED-PAYLOAD');
    expect(signed.headers['x-amz-content-sha256']).toBe('UNSIGNED-PAYLOAD');
    expect(signed.canonicalRequest).toContain(
      '/backups/reports/q4%20%26%20summary.json',
    );
    expect(signed.canonicalRequest).toContain(
      'content-type;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class',
    );
    // Secret buffer itself is not mutated by signing (caller zeroes on teardown).
    expect(secretBuf.toString('utf8')).toBe(secretAccessKey);
  });

  it('parses ListAllMyBucketsResult XML with entity unescaping', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ListAllMyBucketsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Owner><ID>owner-1</ID></Owner>
  <Buckets>
    <Bucket>
      <Name>backups</Name>
      <CreationDate>2026-12-01T00:00:00.000Z</CreationDate>
    </Bucket>
    <Bucket>
      <Name>logs-2026</Name>
      <CreationDate>2026-12-15T12:34:56.000Z</CreationDate>
    </Bucket>
  </Buckets>
</ListAllMyBucketsResult>`;
    expect(parseListBucketsXml(xml)).toEqual([
      { name: 'backups', creationDate: '2026-12-01T00:00:00.000Z' },
      { name: 'logs-2026', creationDate: '2026-12-15T12:34:56.000Z' },
    ]);
    expect(
      parseListBucketsXml('<ListAllMyBucketsResult></ListAllMyBucketsResult>'),
    ).toEqual([]);
    expect(() =>
      parseListBucketsXml(
        '<Error><Code>InternalError</Code><Message>disk offline</Message></Error>',
      ),
    ).toThrow(/InternalError: disk offline/);
    expect(() => parseListBucketsXml('')).toThrow(/wrapper element/);
    expect(() => parseListBucketsXml('<Empty/>')).toThrow(/wrapper element/);
    expect(() =>
      parseListBucketsXml('<Other><Bucket><Name>x</Name></Bucket></Other>'),
    ).toThrow(/wrapper element/);
  });

  it('parses ListBucketResult XML with CommonPrefixes, Contents, truncation, and XML entities without double-unescaping', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Name>backups</Name>
  <Prefix>a &amp; b/</Prefix>
  <Delimiter>/</Delimiter>
  <KeyCount>3</KeyCount>
  <MaxKeys>2</MaxKeys>
  <IsTruncated>true</IsTruncated>
  <NextContinuationToken>tok&amp;lt;1&gt;</NextContinuationToken>
  <CommonPrefixes>
    <Prefix>a &amp; b/daily/</Prefix>
  </CommonPrefixes>
  <CommonPrefixes>
    <Prefix>a &amp; b/weekly/</Prefix>
  </CommonPrefixes>
  <Contents>
    <Key>a &amp; b/notes &lt;1&gt; &quot;ok&quot; &apos;x&apos; &#65;&#x42;.txt</Key>
    <LastModified>2026-12-20T01:02:03.000Z</LastModified>
    <ETag>&quot;abc123&quot;</ETag>
    <Size>4096</Size>
    <StorageClass>STANDARD</StorageClass>
  </Contents>
</ListBucketResult>`;
    expect(parseListObjectsV2Xml(xml)).toEqual({
      name: 'backups',
      prefix: 'a & b/',
      delimiter: '/',
      keyCount: 3,
      maxKeys: 2,
      isTruncated: true,
      nextContinuationToken: 'tok&lt;1>',
      commonPrefixes: ['a & b/daily/', 'a & b/weekly/'],
      contents: [
        {
          key: 'a & b/notes <1> "ok" \'x\' AB.txt',
          lastModified: '2026-12-20T01:02:03.000Z',
          etag: '"abc123"',
          size: 4096,
          storageClass: 'STANDARD',
        },
      ],
    });
  });

  it('returns empty top-level prefix for <Prefix/> or missing <Prefix> when CommonPrefixes is present', () => {
    const selfClosing = `<ListBucketResult>
  <Name>backups</Name>
  <Prefix/>
  <Delimiter>/</Delimiter>
  <KeyCount>1</KeyCount>
  <MaxKeys>1000</MaxKeys>
  <IsTruncated>false</IsTruncated>
  <CommonPrefixes>
    <Prefix>sub/</Prefix>
  </CommonPrefixes>
</ListBucketResult>`;
    expect(parseListObjectsV2Xml(selfClosing).prefix).toBe('');
    expect(parseListObjectsV2Xml(selfClosing).commonPrefixes).toEqual(['sub/']);

    const omitted = `<ListBucketResult>
  <Name>backups</Name>
  <Delimiter>/</Delimiter>
  <KeyCount>1</KeyCount>
  <MaxKeys>1000</MaxKeys>
  <IsTruncated>false</IsTruncated>
  <CommonPrefixes>
    <Prefix>sub/</Prefix>
  </CommonPrefixes>
</ListBucketResult>`;
    expect(parseListObjectsV2Xml(omitted).prefix).toBe('');
    expect(parseListObjectsV2Xml(omitted).commonPrefixes).toEqual(['sub/']);
    expect(() =>
      parseListObjectsV2Xml(
        '<Error><Code>AccessDenied</Code><Message>denied</Message></Error>',
      ),
    ).toThrow(/AccessDenied: denied/);
    expect(() => parseListObjectsV2Xml('')).toThrow(/wrapper element/);
    expect(() => parseListObjectsV2Xml('<Empty/>')).toThrow(/wrapper element/);
    expect(() =>
      parseListObjectsV2Xml(
        '<Other><Contents><Key>x</Key><Size>1</Size></Contents></Other>',
      ),
    ).toThrow(/wrapper element/);
  });

  it('parses S3 Error XML responses', () => {
    const xml = `<Error>
  <Code>InsufficientStorage</Code>
  <Message>quota &amp; disk full</Message>
  <RequestId>req-42</RequestId>
</Error>`;
    expect(parseS3ErrorXml(xml)).toEqual({
      code: 'InsufficientStorage',
      message: 'quota & disk full',
      requestId: 'req-42',
    });
    expect(parseS3ErrorXml('not xml at all')).toEqual({
      code: null,
      message: null,
      requestId: null,
    });
  });

  it('bounds parseS3ErrorBody without decoding oversized or expanding buffers', () => {
    const empty = { code: null, message: null, requestId: null };
    expect(parseS3ErrorBody(Buffer.alloc(0))).toEqual(empty);
    const errPrefix = Buffer.from('<Error><Code>AccessDenied</Code></Error>');
    expect(parseS3ErrorBody(errPrefix)).toEqual({
      code: 'AccessDenied',
      message: null,
      requestId: null,
    });
    const oversizedBuf = Buffer.alloc(MAX_S3_ERROR_XML_BYTES + 1, 0x61);
    errPrefix.copy(oversizedBuf);
    const origToString = Object.getOwnPropertyDescriptor(
      Buffer.prototype,
      'toString',
    )!.value as Buffer['toString'];
    let oversizedDecodeCalls = 0;
    const toStringSpy = jest
      .spyOn(Buffer.prototype, 'toString')
      .mockImplementation(function (this: Buffer, ...args: unknown[]) {
        if (this.length > MAX_S3_ERROR_XML_BYTES) oversizedDecodeCalls += 1;
        return origToString.call(
          this,
          ...(args as [BufferEncoding?, number?, number?]),
        ) as string;
      });
    try {
      expect(parseS3ErrorBody(oversizedBuf)).toEqual(empty);
      expect(oversizedDecodeCalls).toBe(0);
    } finally {
      toStringSpy.mockRestore();
    }
    // Invalid UTF-8 bytes under 256 KiB expand up to 3x into U+FFFD and are still skipped by parseS3ErrorXml.
    const expandingBuf = Buffer.alloc(100 * 1024, 0xff);
    errPrefix.copy(expandingBuf);
    expect(parseS3ErrorBody(expandingBuf)).toEqual(empty);
  });

  it('handles XML scanner tag boundaries, ASCII whitespace, unclosed attribute tags, and rejects lone surrogates', () => {
    expect(
      parseS3ErrorXml(
        '<ErrorFoo>x</ErrorFoo><Error\tlang="en"><Code>Denied</Code></Error>',
      ),
    ).toEqual({ code: 'Denied', message: null, requestId: null });
    expect(parseS3ErrorXml('<Error attr="1"')).toEqual({
      code: null,
      message: null,
      requestId: null,
    });
    const list = parseListObjectsV2Xml(
      '<ListBucketResult><Name>b</Name><ContentsExtra><Key>bad</Key></ContentsExtra><Contents\n><Key>ok</Key></Contents></ListBucketResult>',
    );
    expect(list.contents.map((c) => c.key)).toEqual(['ok']);
    expect(unescapeXml('&#xD800;')).toBe('&#xD800;');
    expect(unescapeXml('&#xDFFF;')).toBe('&#xDFFF;');
  });

  it('scans repeated unclosed XML tags in linear time (no ReDoS backtracking)', () => {
    const t0 = Date.now();
    expect(parseS3ErrorXml('<Error>'.repeat(35_000))).toEqual({
      code: null,
      message: null,
      requestId: null,
    });
    const errParsed = parseListObjectsV2Xml(
      `<ListBucketResult>${'<Error>'.repeat(20_000)}</ListBucketResult>`,
    );
    expect(errParsed.contents).toEqual([]);
    const parsed = parseListObjectsV2Xml(
      `<ListBucketResult><Name>b</Name>${'<Contents>'.repeat(20_000)}</ListBucketResult>`,
    );
    expect(parsed.name).toBe('b');
    expect(parsed.contents).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(250);
  });

  it('escapes XML and round-trips multipart initiate and complete XML', () => {
    expect(escapeXml(`a & b <c> "d" 'e'`)).toBe(
      'a &amp; b &lt;c&gt; &quot;d&quot; &apos;e&apos;',
    );

    const initXml = `<?xml version="1.0" encoding="UTF-8"?>
<InitiateMultipartUploadResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Bucket>installers</Bucket>
  <Key>app &amp; setup.msi</Key>
  <UploadId>up-12345</UploadId>
</InitiateMultipartUploadResult>`;
    expect(parseInitiateMultipartUploadXml(initXml)).toEqual({
      bucket: 'installers',
      key: 'app & setup.msi',
      uploadId: 'up-12345',
    });
    expect(() =>
      parseInitiateMultipartUploadXml('<InitiateMultipartUploadResult/>'),
    ).toThrow(/wrapper element/);
    expect(() =>
      parseInitiateMultipartUploadXml(
        '<InitiateMultipartUploadResult><Bucket>x</Bucket></InitiateMultipartUploadResult>',
      ),
    ).toThrow(/UploadId/);
    expect(() =>
      parseInitiateMultipartUploadXml(
        '<Error><Code>AccessDenied</Code><Message>denied</Message></Error>',
      ),
    ).toThrow(/AccessDenied: denied/);
    expect(() => parseInitiateMultipartUploadXml('')).toThrow(
      /wrapper element/,
    );
    expect(() => parseInitiateMultipartUploadXml('<Empty/>')).toThrow(
      /wrapper element/,
    );
    expect(() =>
      parseInitiateMultipartUploadXml('<Other><UploadId>u1</UploadId></Other>'),
    ).toThrow(/wrapper element/);

    const completeReqXml = buildCompleteMultipartUploadXml([
      { partNumber: 1, etag: '"etag-1"' },
      { partNumber: 2, etag: '"etag-2"' },
    ]);
    expect(completeReqXml).toBe(
      '<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload>' +
        '<Part><PartNumber>1</PartNumber><ETag>&quot;etag-1&quot;</ETag></Part>' +
        '<Part><PartNumber>2</PartNumber><ETag>&quot;etag-2&quot;</ETag></Part>' +
        '</CompleteMultipartUpload>',
    );

    const completeResXml = `<?xml version="1.0" encoding="UTF-8"?>
<CompleteMultipartUploadResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Location>/installers/app &amp; setup.msi</Location>
  <Bucket>installers</Bucket>
  <Key>app &amp; setup.msi</Key>
  <ETag>&quot;final-mp-etag&quot;</ETag>
</CompleteMultipartUploadResult>`;
    expect(parseCompleteMultipartUploadXml(completeResXml)).toEqual({
      location: '/installers/app & setup.msi',
      bucket: 'installers',
      key: 'app & setup.msi',
      etag: '"final-mp-etag"',
    });

    expect(() =>
      parseCompleteMultipartUploadXml(
        '<Error><Code>InternalError</Code><Message>boom</Message></Error>',
      ),
    ).toThrow(/InternalError: boom/);
    expect(() => parseCompleteMultipartUploadXml('')).toThrow(
      /wrapper element/,
    );
    expect(() => parseCompleteMultipartUploadXml('<Empty/>')).toThrow(
      /wrapper element/,
    );
    expect(() =>
      parseCompleteMultipartUploadXml('<CompleteMultipartUploadResult/>'),
    ).toThrow(/wrapper element/);
    expect(() =>
      parseCompleteMultipartUploadXml(
        '<CompleteMultipartUploadResult><Bucket>x</Bucket></CompleteMultipartUploadResult>',
      ),
    ).toThrow(/ETag/);
  });
});
