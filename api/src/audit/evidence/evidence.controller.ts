import {
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import type { Request } from 'express';
import { PassThrough } from 'node:stream';
import { ZipFile } from 'yazl';

import { CurrentUser, Roles } from '../../auth/decorators';
import { GuardianRole, type GuardianPrincipal } from '../../auth/roles';
import {
  attachment,
  rangeFilename,
  streamedAttachment,
} from '../../common/files';
import type { PackSignature } from '../../database/schema';
import {
  EvidenceQueryDto,
  FRAMEWORKS,
  PackQueryDto,
  toEvidenceQuery,
} from './evidence.dto';
import {
  EvidenceService,
  EvidenceUnavailable,
  type EvidenceOutput,
} from './evidence.service';
import { PackService, type EvidenceActor, type PackView } from './pack.service';
import { SigningService, type SigningKeyView } from './signing.service';

const ALGORITHMS: Record<string, PackSignature['algorithm']> = {
  es384: 'ES384',
  'ml-dsa-87': 'ML-DSA-87',
};

/**
 * Evidence for an auditor: each item on its own, or every item a framework
 * calls on in one signed pack; the record of packs built; and the keys they
 * are signed with. Reading and building are `auditor`; rotating the keys is
 * `admin`.
 */
@Controller('audit')
export class EvidenceController {
  constructor(
    private readonly evidence: EvidenceService,
    private readonly packs: PackService,
    private readonly signing: SigningService,
  ) {}

  /** Every evidence item, and whether this guardian makes it. */
  @Get('evidence')
  @Roles(GuardianRole.Auditor)
  items() {
    return this.evidence.items();
  }

  /** One item, for a period and realms; recorded. A CSV, a document, or a zip of its files. */
  @Get('evidence/:item')
  @Roles(GuardianRole.Auditor)
  async item(
    @Param('item') item: string,
    @Query() query: EvidenceQueryDto,
    @CurrentUser() user: GuardianPrincipal,
    @Req() request: Request,
  ): Promise<StreamableFile> {
    const q = toEvidenceQuery(query);
    let output: EvidenceOutput;
    try {
      output = await this.evidence.produce(item, q);
    } catch (error) {
      if (error instanceof EvidenceUnavailable)
        throw new NotFoundException(error.message);
      throw error;
    }
    await this.packs.recordDownload(item, q, actorOf(user, request));
    const name = (ext: string) => rangeFilename(item, q.from, q.to, ext);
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

  /**
   * Builds a pack, streamed as it is made: every item the frameworks call on,
   * a manifest of every file's SHA-256, and signatures over it.
   */
  @Get('packs/new')
  @Roles(GuardianRole.Auditor)
  async build(
    @Query() query: PackQueryDto,
    @CurrentUser() user: GuardianPrincipal,
    @Req() request: Request,
  ): Promise<StreamableFile> {
    const q = toEvidenceQuery(query);
    const { stream } = await this.packs.build(
      q,
      query.frameworks ?? FRAMEWORKS,
      actorOf(user, request),
    );
    return streamedAttachment(
      stream,
      'application/zip',
      rangeFilename('evidence-pack', q.from, q.to, 'zip'),
    );
  }

  @Get('packs')
  @Roles(GuardianRole.Auditor)
  list(): Promise<PackView[]> {
    return this.packs.list();
  }

  @Get('packs/:id')
  @Roles(GuardianRole.Auditor)
  async one(@Param('id', new ParseUUIDPipe()) id: string): Promise<PackView> {
    return this.packs.view(await this.packs.one(id));
  }

  /** The manifest exactly as it was signed. */
  @Get('packs/:id/manifest.json')
  @Roles(GuardianRole.Auditor)
  async manifest(
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<StreamableFile> {
    const pack = await this.packs.one(id);
    if (!pack.manifest)
      throw new NotFoundException(
        'That pack has no manifest: it did not complete',
      );
    return attachment({
      body: pack.manifest,
      type: 'application/json',
      name: `manifest-${id}.json`,
    });
  }

  /** A signature over that manifest: `es384` or `ml-dsa-87`. */
  @Get('packs/:id/signatures/:algorithm')
  @Roles(GuardianRole.Auditor)
  async signature(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('algorithm') algorithm: string,
  ): Promise<StreamableFile> {
    const pack = await this.packs.one(id);
    const s = pack.signatures?.find(
      (x) => x.algorithm === ALGORITHMS[algorithm],
    );
    if (!s)
      throw new NotFoundException(`That pack has no ${algorithm} signature`);
    return attachment({
      body: Buffer.from(s.signature, 'base64'),
      type: 'application/octet-stream',
      name: `manifest-${id}.json.${algorithm.replace(/-/g, '')}.sig`,
    });
  }

  /** Every signing key, retired ones included: what a pack's key is checked against. */
  @Get('signing-keys')
  @Roles(GuardianRole.Auditor)
  keys(): Promise<SigningKeyView[]> {
    return this.signing.keys();
  }

  /** Retires the keys in use and makes new ones. */
  @Post('signing-keys/rotate')
  @HttpCode(200)
  @Roles(GuardianRole.Admin)
  rotate(@CurrentUser() user: GuardianPrincipal): Promise<SigningKeyView[]> {
    return this.signing.rotate(user.username ?? user.subject);
  }
}

function actorOf(user: GuardianPrincipal, request: Request): EvidenceActor {
  return {
    subject: user.subject,
    username: user.username ?? null,
    sourceAddr: request.ip ?? null,
  };
}
