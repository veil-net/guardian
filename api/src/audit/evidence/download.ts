import { StreamableFile } from '@nestjs/common';
import { PassThrough } from 'node:stream';
import { ZipFile } from 'yazl';

import { attachment, streamedAttachment } from '../../common/files';
import type { EvidenceOutput } from './evidence.service';

/**
 * An item's files as one download, wherever it is asked for: the file itself
 * when there is one, or a zip of them -- a CBOM per realm, say -- named
 * `name('zip')`. `name` makes the file name from its extension.
 */
export function asDownload(
  output: EvidenceOutput,
  name: (ext: string) => string,
): StreamableFile {
  if (output.files.length === 1) {
    const [file] = output.files;
    const ext = file.path.split('.').slice(1).join('.') || 'bin';
    return Buffer.isBuffer(file.body)
      ? attachment({ body: file.body, type: file.type, name: name(ext) })
      : streamedAttachment(file.body, file.type, name(ext));
  }
  const zip = new ZipFile();
  for (const f of output.files) {
    if (Buffer.isBuffer(f.body)) zip.addBuffer(f.body, f.path);
    else zip.addReadStream(f.body, f.path);
  }
  zip.end();
  const out = new PassThrough();
  zip.outputStream.pipe(out);
  return streamedAttachment(out, 'application/zip', name('zip'));
}
