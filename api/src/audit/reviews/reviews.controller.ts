import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  StreamableFile,
} from '@nestjs/common';

import { HumanOnly, RequirePermission } from '../../auth/decorators';
import { CurrentActor, type Actor } from '../../common/actor';
import { attachment, slug } from '../../common/files';
import { toPeriod } from '../../common/paging';
import { CloseReviewDto, DecideDto, StartReviewDto } from './reviews.dto';
import {
  ReviewsService,
  type ReviewDetail,
  type ReviewItemView,
  type ReviewView,
} from './reviews.service';

/**
 * Periodic access reviews. Reading them is `auditor`; starting one, deciding
 * a row and closing it are `admin`, under the separation of duties the
 * service holds.
 */
@Controller('audit/reviews')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post()
  @RequirePermission('compliance:write')
  @HumanOnly()
  start(
    @Body() body: StartReviewDto,
    @CurrentActor() actor: Actor,
  ): Promise<ReviewDetail> {
    return this.reviews.start(
      { title: body.title, ...toPeriod(body.from, body.to) },
      actor,
    );
  }

  @Get()
  @RequirePermission('compliance:read')
  @HumanOnly()
  list(): Promise<ReviewView[]> {
    return this.reviews.list();
  }

  @Get(':id')
  @RequirePermission('compliance:read')
  @HumanOnly()
  detail(@Param('id', new ParseUUIDPipe()) id: string): Promise<ReviewDetail> {
    return this.reviews.detail(id);
  }

  @Get(':id/review.csv')
  @RequirePermission('compliance:read')
  @HumanOnly()
  async csv(
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<StreamableFile> {
    const { review, body } = await this.reviews.csv(id);
    return attachment({
      body,
      type: 'text/csv; charset=utf-8',
      name: `access-review-${slug(review.title)}.csv`,
    });
  }

  @Patch(':id/items/:accountId')
  @RequirePermission('compliance:write')
  @HumanOnly()
  decide(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Body() body: DecideDto,
    @CurrentActor() actor: Actor,
  ): Promise<ReviewItemView> {
    return this.reviews.decide(id, accountId, body, actor);
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission('compliance:write')
  @HumanOnly()
  close(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: CloseReviewDto,
    @CurrentActor() actor: Actor,
  ): Promise<ReviewDetail> {
    return this.reviews.close(id, body, actor);
  }
}
