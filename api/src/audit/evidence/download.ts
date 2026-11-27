import { StreamableFile } from '@nestjs/common';
import { PassThrough } from 'node:stream';
import { ZipFile } from 'yazl';

import type { Actor } from '../../common/actor';
import { attachment, streamedAttachment } from '../../common/files';
import type { Database } from '../../database/database.module';
import { evidenceDownloads } from '../../database/schema';
import type { EvidenceOutput } from './evidence.service';

/** What one download was of: the item, and the period and realm it covered. */
export interface Downloaded {
  item: string;
  from: Date | null;
  to: Date | null;
  /** The realm, when one was named; every realm otherwise. */
  realmId: string | null;
}

/**
 * Records one download in `evidence_downloads`, before a byte of it goes:
 * who, from where, which item, for what period and realm. The one writer of
 * the table. Answers the row's id and when it was written, which a download
 * may carry as its own.
 */
export async function recordDownload(
  db: Pick<Database, 'insert'>,
  actor: Actor,
  what: Downloaded,
): Promise<{ id: string; at: Date }> {
  const [row] = await db
    .insert(evidenceDownloads)
    .values({
      actorSubject: actor.subject,
      actorUsername: actor.username,
      sourceAddr: actor.sourceAddr,
      item: what.item,
      periodFrom: what.from,
      periodTo: what.to,
      realmId: what.realmId,
    })
    .returning({ id: evidenceDownloads.id, at: evidenceDownloads.at });
  return row;
}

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
