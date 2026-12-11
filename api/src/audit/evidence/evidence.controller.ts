import {
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';

import {
  CurrentUser,
  HumanOnly,
  RequirePermission,
} from '../../auth/decorators';
import type { GuardianPrincipal } from '../../auth/roles';
import { CurrentActor, type Actor } from '../../common/actor';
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
import { EvidenceService } from './evidence.service';
import { asDownload } from './download';
import { PackService, type PackView } from './pack.service';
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
  @RequirePermission('compliance:read')
  @HumanOnly()
  items() {
    return this.evidence.items();
  }

  /** One item, for a period and realms; recorded. A CSV, a document, or a zip of its files. */
  @Get('evidence/:item')
  @RequirePermission('compliance:read')
  @HumanOnly()
  async item(
    @Param('item') item: string,
    @Query() query: EvidenceQueryDto,
    @CurrentActor() actor: Actor,
  ): Promise<StreamableFile> {
    const q = toEvidenceQuery(query);
    const output = await this.packs.download(item, q, actor);
    return asDownload(output, (ext) => rangeFilename(item, q.from, q.to, ext));
  }

  /**
   * Builds a pack, streamed as it is made: every item the frameworks call on,
   * a manifest of every file's SHA-256, and signatures over it.
   */
  @Get('packs/new')
  @RequirePermission('compliance:read')
  @HumanOnly()
  async build(
    @Query() query: PackQueryDto,
    @CurrentActor() actor: Actor,
  ): Promise<StreamableFile> {
    const q = toEvidenceQuery(query);
    const { stream } = await this.packs.build(
      q,
      query.frameworks ?? FRAMEWORKS,
      actor,
    );
    return streamedAttachment(
      stream,
      'application/zip',
      rangeFilename('evidence-pack', q.from, q.to, 'zip'),
    );
  }

  @Get('packs')
  @RequirePermission('compliance:read')
  @HumanOnly()
  list(): Promise<PackView[]> {
    return this.packs.list();
  }

  @Get('packs/:id')
  @RequirePermission('compliance:read')
  @HumanOnly()
  async one(@Param('id', new ParseUUIDPipe()) id: string): Promise<PackView> {
    return this.packs.view(await this.packs.one(id));
  }

  /** The manifest exactly as it was signed. */
  @Get('packs/:id/manifest.json')
  @RequirePermission('compliance:read')
  @HumanOnly()
  async manifest(
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<StreamableFile> {
    const pack = await this.packs.one(id);
    if (!pack.manifest)
      throw new NotFoundException(
        'This pack has no manifest because it did not complete.',
      );
    return attachment({
      body: pack.manifest,
      type: 'application/json',
      name: `manifest-${id}.json`,
    });
  }

  /** A signature over that manifest: `es384` or `ml-dsa-87`. */
  @Get('packs/:id/signatures/:algorithm')
  @RequirePermission('compliance:read')
  @HumanOnly()
  async signature(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('algorithm') algorithm: string,
  ): Promise<StreamableFile> {
    const pack = await this.packs.one(id);
    const s = pack.signatures?.find(
      (x) => x.algorithm === ALGORITHMS[algorithm],
    );
    if (!s)
      throw new NotFoundException(`This pack has no ${algorithm} signature.`);
    return attachment({
      body: Buffer.from(s.signature, 'base64'),
      type: 'application/octet-stream',
      name: `manifest-${id}.json.${algorithm.replace(/-/g, '')}.sig`,
    });
  }

  /** Every signing key, retired ones included: what a pack's key is checked against. */
  @Get('signing-keys')
  @RequirePermission('compliance:read')
  @HumanOnly()
  keys(): Promise<SigningKeyView[]> {
    return this.signing.keys();
  }

  /** Retires the keys in use and makes new ones. */
  @Post('signing-keys/rotate')
  @HttpCode(200)
  @RequirePermission('compliance:write')
  @HumanOnly()
  rotate(@CurrentUser() user: GuardianPrincipal): Promise<SigningKeyView[]> {
    return this.signing.rotate(user);
  }
}
