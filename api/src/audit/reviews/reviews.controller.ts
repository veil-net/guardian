import {
  BadRequestException,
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

import { CurrentUser, Roles } from '../../auth/decorators';
import { GuardianRole, type GuardianPrincipal } from '../../auth/roles';
import { attachment, slug } from '../../common/files';
import { CloseReviewDto, DecideDto, StartReviewDto } from './reviews.dto';
import {
  ReviewsService,
  type ReviewActor,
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
  @Roles(GuardianRole.Admin)
  start(
    @Body() body: StartReviewDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<ReviewDetail> {
    const from = body.from ? new Date(body.from) : undefined;
    const to = body.to ? new Date(body.to) : undefined;
    if (from && to && from.getTime() >= to.getTime()) {
      throw new BadRequestException(
        'The start of the period must be before its end.',
      );
    }
    return this.reviews.start({ title: body.title, from, to }, actorOf(user));
  }

  @Get()
  @Roles(GuardianRole.Auditor)
  list(): Promise<ReviewView[]> {
    return this.reviews.list();
  }

  @Get(':id')
  @Roles(GuardianRole.Auditor)
  detail(@Param('id', new ParseUUIDPipe()) id: string): Promise<ReviewDetail> {
    return this.reviews.detail(id);
  }

  @Get(':id/review.csv')
  @Roles(GuardianRole.Auditor)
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
  @Roles(GuardianRole.Admin)
  decide(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Body() body: DecideDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<ReviewItemView> {
    return this.reviews.decide(id, accountId, body, actorOf(user));
  }

  @Post(':id/close')
  @HttpCode(200)
  @Roles(GuardianRole.Admin)
  close(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: CloseReviewDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<ReviewDetail> {
    return this.reviews.close(id, body, actorOf(user));
  }
}

function actorOf(user: GuardianPrincipal): ReviewActor {
  return { subject: user.subject, username: user.username ?? null };
}
