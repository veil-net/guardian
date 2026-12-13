import { StreamableFile } from '@nestjs/common';
import { PassThrough, type Readable } from 'node:stream';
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
  /** A readiness report's AI agent sections, when it carried them. */
  narrativeId?: string | null;
}

/**
 * Records one download in `evidence_downloads`, before a byte of it goes:
 * who, from where, which item, for what period and realm, and, for a
 * readiness report, the AI agent's sections it carried. The one writer of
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
      narrativeId: what.narrativeId ?? null,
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
  const out = new PassThrough();
  const streams: Readable[] = [];
  const abort = (err: unknown) => {
    const error = err instanceof Error ? err : new Error(String(err));
    for (const s of streams) s.destroy();
    if (!out.destroyed) out.destroy(error);
  };
  for (const f of output.files) {
    if (Buffer.isBuffer(f.body)) {
      zip.addBuffer(f.body, f.path);
    } else {
      streams.push(f.body);
      f.body.on('error', abort);
      zip.addReadStream(f.body, f.path);
    }
  }
  zip.end();
  zip.outputStream.on('error', abort);
  out.once('close', () => {
    for (const s of streams) s.destroy();
  });
  zip.outputStream.pipe(out);
  return streamedAttachment(out, 'application/zip', name('zip'));
}
