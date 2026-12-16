import { IsIn } from 'class-validator';

import type { OnboardingOutcome } from '../database/schema';

export const ONBOARDING_OUTCOMES: readonly OnboardingOutcome[] = [
  'connected',
  'skipped',
];

/** `PUT /auth/me/onboarding`: how a person answered "Connect your AI". */
export class OnboardingDto {
  @IsIn(ONBOARDING_OUTCOMES)
  outcome!: OnboardingOutcome;
}
