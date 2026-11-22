import { randomBytes } from 'node:crypto';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { CertAuthorityRow } from '../database/schema';

/**
 * A private directory for one `conflux cert` operation: written, run in, read,
 * and removed.
 *
 * Under the API's `/tmp`, which compose mounts as a tmpfs: what is written here
 * is memory, and a crash leaves nothing on any disk. 0700, its files 0600, made
 * fresh by `mkdtemp`, so no other account sees inside, and conflux's own check
 * of a CA directory (its owner's, nobody else may write it) holds.
 */
export class Workspace {
  private constructor(readonly dir: string) {}

  static async open(): Promise<Workspace> {
    const dir = await mkdtemp(join(tmpdir(), 'guardian-pki-'));
    await chmod(dir, 0o700);
    return new Workspace(dir);
  }

  path(...names: string[]): string {
    return join(this.dir, ...names);
  }

  async write(name: string, content: string | Buffer): Promise<string> {
    const path = this.path(name);
    await writeFile(path, content, { mode: 0o600, flag: 'wx' });
    return path;
  }

  read(name: string): Promise<Buffer> {
    return readFile(this.path(name));
  }

  async text(name: string): Promise<string> {
    return (await this.read(name)).toString('utf8');
  }

  async mkdir(name: string): Promise<string> {
    const path = this.path(name);
    await mkdir(path, { mode: 0o700 });
    return path;
  }

  close(): Promise<void> {
    return rm(this.dir, { recursive: true, force: true });
  }
}

/** Runs `fn` in a fresh workspace, which is removed however it ends. */
export async function inWorkspace<T>(
  fn: (ws: Workspace) => Promise<T>,
): Promise<T> {
  const ws = await Workspace.open();
  try {
    return await fn(ws);
  } finally {
    await ws.close();
  }
}

/** The CA directory conflux keeps, file by file, against the columns that hold it. */
export const CA_FILES = {
  settings: 'ca.json',
  rootPem: 'root.pem',
  rootKey: 'root.key',
  intermediatePem: 'intermediate.pem',
  intermediateKey: 'intermediate.key',
  chainPem: 'chain.pem',
  indexJson: 'index.json',
  crlPem: 'crl.pem',
  rootCrlPem: 'root.crl',
} as const;

export type CaFiles = {
  -readonly [K in keyof typeof CA_FILES]: K extends
    'intermediatePem' | 'intermediateKey' | 'rootCrlPem'
    ? string | null
    : string;
};

/** Where in a workspace the CA directory is laid out. */
export const CA_DIR = 'ca';

/**
 * Lays an authority's directory out in `ws` as conflux would have left it, with
 * `issued` holding only what `issued` names (a revocation needs the one record
 * it revokes; nothing else reads the folder), and returns its path.
 */
export async function layOut(
  ws: Workspace,
  authority: CaFiles,
  issued: { serial: string; pem: string }[] = [],
): Promise<string> {
  const dir = await ws.mkdir(CA_DIR);
  for (const [column, file] of Object.entries(CA_FILES) as [
    keyof CaFiles,
    string,
  ][]) {
    const content = authority[column];
    if (content !== null) await ws.write(join(CA_DIR, file), content);
  }
  await ws.mkdir(join(CA_DIR, 'issued'));
  for (const { serial, pem } of issued) {
    await ws.write(join(CA_DIR, 'issued', `${serialHex(serial)}.pem`), pem);
  }
  return dir;
}

/** Reads the directory back, after a command that may have changed it. */
export async function readBack(
  ws: Workspace,
  intermediate: boolean,
): Promise<CaFiles> {
  const read = (file: string) => ws.text(join(CA_DIR, file));
  return {
    settings: await read(CA_FILES.settings),
    rootPem: await read(CA_FILES.rootPem),
    rootKey: await read(CA_FILES.rootKey),
    intermediatePem: intermediate ? await read(CA_FILES.intermediatePem) : null,
    intermediateKey: intermediate ? await read(CA_FILES.intermediateKey) : null,
    chainPem: await read(CA_FILES.chainPem),
    indexJson: await read(CA_FILES.indexJson),
    crlPem: await read(CA_FILES.crlPem),
    rootCrlPem: intermediate ? await read(CA_FILES.rootCrlPem) : null,
  };
}

/** An authority row's files, as `layOut` takes them. */
export function filesOf(row: CertAuthorityRow): CaFiles {
  return {
    settings: row.settings,
    rootPem: row.rootPem,
    rootKey: row.rootKey,
    intermediatePem: row.intermediatePem,
    intermediateKey: row.intermediateKey,
    chainPem: row.chainPem,
    indexJson: row.indexJson,
    crlPem: row.crlPem,
    rootCrlPem: row.rootCrlPem,
  };
}

/**
 * The name conflux records a serial under in `issued/`: its bytes in lower-case
 * hex (`hex.EncodeToString(serial.Bytes())` in conflux's internal/pki/ca).
 */
export function serialHex(serial: string): string {
  return serial
    .replace(/:/g, '')
    .toLowerCase()
    .replace(/^(00)+(?=..)/, '');
}

/** A serial as conflux prints it, from either form: `41:24:…:AB`. */
export function formatSerial(serial: string): string {
  const hex = serial.replace(/:/g, '').toUpperCase();
  return (hex.length % 2 ? `0${hex}` : hex).match(/../g)?.join(':') ?? '';
}

/** A serial in either form, as conflux prints one; null if it is not one. */
export function parseSerial(value: string): string | null {
  const hex = value.replace(/:/g, '');
  if (!/^[0-9a-fA-F]{2,40}$/.test(hex)) return null;
  return formatSerial(hex);
}

/** A passphrase for an authority's keys: 32 random bytes, as base64url. */
export function newPassphrase(): string {
  return randomBytes(32).toString('base64url');
}

/** The PEM blocks in `pem`, in order. */
export function pemBlocks(pem: string): string[] {
  const blocks =
    /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----\n?/g;
  return Array.from(pem.matchAll(blocks), ([block]) =>
    block.endsWith('\n') ? block : `${block}\n`,
  );
}

/** A PEM block's DER. */
export function pemToDer(pem: string): Buffer {
  const body = pem
    .replace(/-----(BEGIN|END) [A-Z0-9 ]+-----/g, '')
    .replace(/\s+/g, '');
  return Buffer.from(body, 'base64');
}
