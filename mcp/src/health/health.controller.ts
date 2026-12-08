import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { GuardianApiClient } from '../guardian/guardian-api.client';

@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(private readonly api: GuardianApiClient) {}

  @Get()
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    const apiReady = await this.api.checkReady();
    if (!apiReady) {
      throw new ServiceUnavailableException({
        status: 'not_ready',
        api: 'unavailable',
      });
    }
    return { status: 'ready', api: 'ok' };
  }
}
