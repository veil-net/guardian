import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Param,
  Post,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { closeSync, createReadStream, openSync } from 'node:fs';

import { CurrentUser, RequirePermission } from '../auth/decorators';
import type { ConfluxCheck, ConfluxView } from './conflux.dto';
import { ConfluxService } from './conflux.service';
import { ConfluxUpdater } from './conflux.updater';

/**
 * conflux, which every machine this guardian commissions installs: each platform's
 * build of the live release, and the route that moves it on.
 *
 * **Reading and downloading are `user`**, which through the composites is every
 * tier: a user deploys machines with the manifests a manager hands them, and the
 * build is what they install them with. Nothing here is a secret — conflux is a
 * public release, its `anchord` pinned to a public realm id, its `anchorctl` the
 * lockdown build that cannot create a realm root — but this API serves operators
 * through the console and nobody else, so the routes sit behind a session like the
 * rest of it rather than beside the one machine route.
 *
 * **Checking now is `admin`.** A new `anchord` restarts the signer, which is the
 * deployment's to decide on, as the overlay realm tree is.
 */
@Controller('conflux')
export class ConfluxController {
  private readonly logger = new Logger(ConfluxController.name);

  constructor(
    private readonly conflux: ConfluxService,
    private readonly updater: ConfluxUpdater,
  ) {}

  /**
   * The live release: channel, tag, commit, the pin, every build with its digest,
   * and where the updater stands (last check, last error, last refusal).
   */
  @Get()
  @RequirePermission('realms:read', 'nodes:read')
  view(): ConfluxView {
    return this.conflux.view();
  }

  /**
   * An admin's "now", ahead of the hourly check: asks GitHub for the newest
   * release of this deployment's channel and takes it, after any check already
   * running. A release whose `anchord` is the one running goes live alone.
   * Otherwise the signer is restarted onto the new `anchord`, which holds up
   * signing for a moment, and the release goes live only once the signer has
   * signed on it beneath this guardian's realm: if it does not, the signer goes
   * back to the `anchord` before and the release is refused until the channel
   * moves on (`status.refused` says why). 409 with updates off, a local conflux,
   * or none.
   *
   * Declared before `:name`, which would otherwise never see a POST anyway, so
   * the order is for the reader.
   */
  @Post('check')
  @RequirePermission('stack:write')
  @HttpCode(HttpStatus.OK)
  check(@CurrentUser('subject') subject: string): Promise<ConfluxCheck> {
    this.logger.log(`A conflux check, asked for by ${subject}`);

    return this.updater.update();
  }

  /**
   * One build, or `SHA256SUMS`: opaque bytes. `Content-Length` is the size the
   * release lists, so a truncated transfer is detectable, and the `ETag` is the
   * digest, so a client can verify without reading the list and a re-fetch that
   * sends it is a 304.
   */
  @Get(':name')
  @RequirePermission('realms:read', 'nodes:read')
  download(
    @Param('name') name: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): StreamableFile | undefined {
    const file = this.conflux.find(name);

    res.setHeader('ETag', `"${file.sha256}"`);
    res.setHeader('Cache-Control', 'private, no-transform, must-revalidate');
    // Express compares `If-None-Match` with the ETag just set; Nest pipes a
    // `StreamableFile` without asking, so the 304 has to be answered here.
    if (req.fresh) {
      res.status(HttpStatus.NOT_MODIFIED);
      return undefined;
    }

    // Open synchronously in the same tick as `find()` so a concurrent
    // `ConfluxUpdater.take()` sweeping the previous release directory cannot
    // unlink the path before libuv opens it (on POSIX, an open fd keeps its
    // inode alive until closed).
    const fd = openSync(file.path, 'r');
    let stream: ReturnType<typeof createReadStream>;
    try {
      stream = createReadStream(file.path, { fd, autoClose: true });
    } catch (error) {
      closeSync(fd);
      throw error;
    }

    return new StreamableFile(stream, {
      // Opaque bytes, to save — not `application/x-executable`, which invites a
      // browser to try something with it.
      type: 'application/octet-stream',
      disposition: `attachment; filename="${file.name}"`,
      length: file.bytes,
    });
  }
}
