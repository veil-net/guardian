import { createHash, createHmac } from 'node:crypto';

export const S3_DEFAULT_REGION = 'veilnet';
export const S3_SERVICE = 's3';
export const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';

export interface S3BucketSummary {
  name: string;
  creationDate: string | null;
}

export interface S3ObjectSummary {
  key: string;
  lastModified: string | null;
  etag: string | null;
  size: number;
  storageClass: string | null;
}

export interface S3ListObjectsResult {
  name: string;
  prefix: string;
  delimiter: string | null;
  keyCount: number;
  maxKeys: number;
  isTruncated: boolean;
  nextContinuationToken: string | null;
  contents: S3ObjectSummary[];
  commonPrefixes: string[];
}

export interface S3ErrorDetails {
  code: string | null;
  message: string | null;
  requestId: string | null;
}

export interface S3InitiateMultipartResult {
  bucket: string;
  key: string;
  uploadId: string;
}

export interface S3CompleteMultipartPart {
  partNumber: number;
  etag: string;
}

export interface S3CompleteMultipartResult {
  location: string | null;
  bucket: string;
  key: string;
  etag: string | null;
}

export interface SignS3RequestInput {
  method: string;
  host: string;
  path: string;
  query?: Record<string, string | undefined>;
  headers?: Record<string, string | undefined>;
  payloadHash?: string;
  body?: Buffer | string;
  accessKeyId: string;
  secretAccessKey: Buffer | string;
  region?: string;
  service?: string;
  date?: Date;
}

export interface SignedS3Request {
  headers: Record<string, string>;
  amzDate: string;
  dateStamp: string;
  canonicalRequest: string;
  stringToSign: string;
  signature: string;
  authorization: string;
  payloadHash: string;
  pathWithQuery: string;
}

/** RFC 3986 percent-encoding (AWS SigV4 rules). */
export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Encodes each path segment per RFC 3986 while preserving `/` separators. */
export function encodeCanonicalUri(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return normalized
    .split('/')
    .map((segment) => encodeRfc3986(segment))
    .join('/');
}

/** Builds the sorted RFC 3986 canonical query string. */
export function encodeCanonicalQuery(
  params?: Record<string, string | undefined>,
): string {
  if (!params) return '';
  const pairs: [string, string][] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined) continue;
    pairs.push([encodeRfc3986(k), encodeRfc3986(v)]);
  }
  pairs.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    return 0;
  });
  return pairs.map(([k, v]) => `${k}=${v}`).join('&');
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  const dateStamp = iso.slice(0, 4) + iso.slice(5, 7) + iso.slice(8, 10);
  const timeStamp = iso.slice(11, 13) + iso.slice(14, 16) + iso.slice(17, 19);
  return {
    amzDate: `${dateStamp}T${timeStamp}Z`,
    dateStamp,
  };
}

function hmacSha256(key: Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function normalizeHeaderValue(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

/**
 * Signs an S3 HTTP request using FIPS-approved HMAC-SHA256 SigV4
 * (`AWS4-HMAC-SHA256`). Accepts `secretAccessKey` as a `Buffer` so callers
 * can keep secrets out of immutable JS strings and zero them on teardown.
 */
export function signS3Request(input: SignS3RequestInput): SignedS3Request {
  const method = input.method.toUpperCase();
  const region = input.region ?? S3_DEFAULT_REGION;
  const service = input.service ?? S3_SERVICE;
  const { amzDate, dateStamp } = formatAmzDate(input.date ?? new Date());
  const payloadHash = input.payloadHash ?? sha256Hex(input.body ?? '');

  const canonicalUri = encodeCanonicalUri(input.path);
  const canonicalQuery = encodeCanonicalQuery(input.query);
  const pathWithQuery = canonicalQuery
    ? `${canonicalUri}?${canonicalQuery}`
    : canonicalUri;

  const headerMap = new Map<string, string>();
  if (input.headers) {
    for (const [k, v] of Object.entries(input.headers)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (lower === 'authorization') continue;
      headerMap.set(lower, normalizeHeaderValue(v));
    }
  }
  headerMap.set('host', normalizeHeaderValue(input.host));
  headerMap.set('x-amz-date', amzDate);
  headerMap.set('x-amz-content-sha256', payloadHash);

  const sortedNames = [...headerMap.keys()].sort();
  const canonicalHeaders = sortedNames
    .map((name) => `${name}:${headerMap.get(name)!}\n`)
    .join('');
  const signedHeaders = sortedNames.join(';');

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const secretBytes = Buffer.isBuffer(input.secretAccessKey)
    ? input.secretAccessKey
    : Buffer.from(input.secretAccessKey, 'utf8');
  const kSecret = Buffer.concat([Buffer.from('AWS4', 'utf8'), secretBytes]);
  let kDate: Buffer | undefined;
  let kRegion: Buffer | undefined;
  let kService: Buffer | undefined;
  let kSigning: Buffer | undefined;
  let signature: string;
  try {
    kDate = hmacSha256(kSecret, dateStamp);
    kRegion = hmacSha256(kDate, region);
    kService = hmacSha256(kRegion, service);
    kSigning = hmacSha256(kService, 'aws4_request');
    signature = createHmac('sha256', kSigning)
      .update(stringToSign, 'utf8')
      .digest('hex');
  } finally {
    kSecret.fill(0);
    kDate?.fill(0);
    kRegion?.fill(0);
    kService?.fill(0);
    kSigning?.fill(0);
  }

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers: Record<string, string> = {};
  for (const [k, v] of headerMap.entries()) {
    headers[k] = v;
  }
  headers.authorization = authorization;

  return {
    headers,
    amzDate,
    dateStamp,
    canonicalRequest,
    stringToSign,
    signature,
    authorization,
    payloadHash,
    pathWithQuery,
  };
}

/** Escapes XML text content. */
export function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      case "'":
        return '&apos;';
      default:
        return ch;
    }
  });
}

/** Single-pass XML entity unescaping (never double-unescapes `&amp;lt;`). */
export function unescapeXml(value: string): string {
  return value.replace(
    /&(amp|lt|gt|quot|apos|#x[0-9a-fA-F]+|#[0-9]+);/g,
    (match, entity: string) => {
      switch (entity) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default: {
          const codePoint = entity.startsWith('#x')
            ? Number.parseInt(entity.slice(2), 16)
            : Number.parseInt(entity.slice(1), 10);
          if (
            !Number.isFinite(codePoint) ||
            codePoint < 0 ||
            codePoint > 0x10ffff ||
            (codePoint >= 0xd800 && codePoint <= 0xdfff)
          ) {
            return match;
          }
          return String.fromCodePoint(codePoint);
        }
      }
    },
  );
}

const MAX_XML_PARSE_BYTES = 16 * 1024 * 1024;
export const MAX_S3_ERROR_XML_BYTES = 256 * 1024;

function isAsciiXmlSpace(code: number): boolean {
  return (
    code === 0x20 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    code === 0x0c ||
    code === 0x0b
  );
}

/** Finds `<tag ...>` at or after `from`, returning `[start, contentStart]`, or `null`. */
function findOpenTag(
  xml: string,
  tag: string,
  from: number,
): [number, number] | null {
  const needle = `<${tag}`;
  let idx = from;
  while (idx < xml.length) {
    const start = xml.indexOf(needle, idx);
    if (start === -1) return null;
    const afterName = start + needle.length;
    if (afterName >= xml.length) return null;
    const next = xml.charCodeAt(afterName);
    if (next === 0x3e) {
      return [start, afterName + 1];
    }
    if (isAsciiXmlSpace(next)) {
      const end = xml.indexOf('>', afterName + 1);
      if (end === -1) return null;
      return [start, end + 1];
    }
    idx = afterName;
  }
  return null;
}

/** Finds the next `<tag ...>...</tag>` span at or after `from` in linear time. */
function findTagSpan(
  xml: string,
  tag: string,
  from: number,
): {
  start: number;
  contentStart: number;
  contentEnd: number;
  end: number;
} | null {
  const open = findOpenTag(xml, tag, from);
  if (!open) return null;
  const closeTag = `</${tag}>`;
  const closeIdx = xml.indexOf(closeTag, open[1]);
  if (closeIdx === -1) return null;
  return {
    start: open[0],
    contentStart: open[1],
    contentEnd: closeIdx,
    end: closeIdx + closeTag.length,
  };
}

function extractFirstBlock(xml: string, tag: string): string | undefined {
  const span = findTagSpan(xml, tag, 0);
  return span ? xml.slice(span.contentStart, span.contentEnd) : undefined;
}

function extractTagText(block: string, tag: string): string | null {
  const text = extractFirstBlock(block, tag);
  return text !== undefined ? unescapeXml(text) : null;
}

function extractAllBlocks(xml: string, tag: string): string[] {
  const out: string[] = [];
  let cursor = 0;
  while (cursor < xml.length) {
    const span = findTagSpan(xml, tag, cursor);
    if (!span) break;
    out.push(xml.slice(span.contentStart, span.contentEnd));
    cursor = span.end;
  }
  return out;
}

function stripAllBlocks(xml: string, tag: string): string {
  const parts: string[] = [];
  let cursor = 0;
  while (cursor < xml.length) {
    const span = findTagSpan(xml, tag, cursor);
    if (!span) {
      if (cursor === 0) return xml;
      parts.push(xml.slice(cursor));
      break;
    }
    parts.push(xml.slice(cursor, span.start));
    cursor = span.end;
  }
  return parts.join('');
}

function requireXmlWrapper(xml: string, tag: string): string {
  if (Buffer.byteLength(xml, 'utf8') > MAX_XML_PARSE_BYTES) {
    throw new Error('S3 XML response exceeds maximum allowed size.');
  }
  if (extractFirstBlock(xml, 'Error') !== undefined) {
    const err = parseS3ErrorXml(xml);
    const detail =
      [err.code, err.message].filter(Boolean).join(': ') ||
      `S3 ${tag} returned an Error XML body.`;
    throw new Error(detail);
  }
  const block = extractFirstBlock(xml, tag);
  if (block === undefined) {
    throw new Error(`${tag} XML is missing wrapper element.`);
  }
  return block;
}

export function parseListBucketsXml(xml: string): S3BucketSummary[] {
  const block = requireXmlWrapper(xml, 'ListAllMyBucketsResult');
  const buckets: S3BucketSummary[] = [];
  for (const b of extractAllBlocks(block, 'Bucket')) {
    const name = extractTagText(b, 'Name');
    if (!name) continue;
    buckets.push({
      name,
      creationDate: extractTagText(b, 'CreationDate'),
    });
  }
  return buckets;
}

export function parseListObjectsV2Xml(xml: string): S3ListObjectsResult {
  const body = requireXmlWrapper(xml, 'ListBucketResult');
  const contents: S3ObjectSummary[] = [];
  for (const block of extractAllBlocks(body, 'Contents')) {
    const key = extractTagText(block, 'Key');
    if (!key) continue;
    const sizeText = extractTagText(block, 'Size');
    const size = sizeText ? Number.parseInt(sizeText, 10) : 0;
    contents.push({
      key,
      lastModified: extractTagText(block, 'LastModified'),
      etag: extractTagText(block, 'ETag'),
      size: Number.isFinite(size) && size >= 0 ? size : 0,
      storageClass: extractTagText(block, 'StorageClass'),
    });
  }

  const commonPrefixes: string[] = [];
  for (const block of extractAllBlocks(body, 'CommonPrefixes')) {
    const prefix = extractTagText(block, 'Prefix');
    if (prefix !== null) commonPrefixes.push(prefix);
  }

  const topLevelXml = stripAllBlocks(
    stripAllBlocks(body, 'Contents'),
    'CommonPrefixes',
  );

  const keyCountText = extractTagText(topLevelXml, 'KeyCount');
  const maxKeysText = extractTagText(topLevelXml, 'MaxKeys');
  const isTruncatedText = extractTagText(topLevelXml, 'IsTruncated');

  return {
    name: extractTagText(topLevelXml, 'Name') ?? '',
    prefix: extractTagText(topLevelXml, 'Prefix') ?? '',
    delimiter: extractTagText(topLevelXml, 'Delimiter'),
    keyCount: keyCountText
      ? Number.parseInt(keyCountText, 10) || 0
      : contents.length,
    maxKeys: maxKeysText ? Number.parseInt(maxKeysText, 10) || 0 : 0,
    isTruncated: isTruncatedText?.trim().toLowerCase() === 'true',
    nextContinuationToken: extractTagText(topLevelXml, 'NextContinuationToken'),
    contents,
    commonPrefixes,
  };
}

export function parseS3ErrorXml(xml: string): S3ErrorDetails {
  if (!xml || Buffer.byteLength(xml, 'utf8') > MAX_S3_ERROR_XML_BYTES) {
    return { code: null, message: null, requestId: null };
  }
  const errorBlock = extractFirstBlock(xml, 'Error');
  if (errorBlock === undefined) {
    return { code: null, message: null, requestId: null };
  }
  return {
    code: extractTagText(errorBlock, 'Code'),
    message: extractTagText(errorBlock, 'Message'),
    requestId: extractTagText(errorBlock, 'RequestId'),
  };
}

/** Parses S3 `<Error>` XML from a response buffer without decoding bodies larger than `MAX_S3_ERROR_XML_BYTES`. */
export function parseS3ErrorBody(body: Buffer): S3ErrorDetails {
  if (body.length === 0 || body.length > MAX_S3_ERROR_XML_BYTES) {
    return { code: null, message: null, requestId: null };
  }
  return parseS3ErrorXml(body.toString('utf8'));
}

export function parseInitiateMultipartUploadXml(
  xml: string,
): S3InitiateMultipartResult {
  const block = requireXmlWrapper(xml, 'InitiateMultipartUploadResult');
  const uploadId = extractTagText(block, 'UploadId')?.trim() ?? '';
  if (!uploadId) {
    throw new Error(
      'InitiateMultipartUploadResult XML is missing UploadId.',
    );
  }
  return {
    bucket: extractTagText(block, 'Bucket') ?? '',
    key: extractTagText(block, 'Key') ?? '',
    uploadId,
  };
}

export function buildCompleteMultipartUploadXml(
  parts: readonly S3CompleteMultipartPart[],
): string {
  const entries = parts
    .map(
      (p) =>
        `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${escapeXml(p.etag)}</ETag></Part>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload>${entries}</CompleteMultipartUpload>`;
}

export function parseCompleteMultipartUploadXml(
  xml: string,
): S3CompleteMultipartResult {
  const block = requireXmlWrapper(xml, 'CompleteMultipartUploadResult');
  const etag = extractTagText(block, 'ETag')?.trim() || null;
  if (!etag) {
    throw new Error('CompleteMultipartUploadResult XML is missing ETag.');
  }
  return {
    location: extractTagText(block, 'Location'),
    bucket: extractTagText(block, 'Bucket') ?? '',
    key: extractTagText(block, 'Key') ?? '',
    etag,
  };
}
