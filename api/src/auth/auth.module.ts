import { Global, Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { AuthController } from './auth.controller';
import { JwtStrategy } from './jwt.strategy';
import { OnboardingService } from './onboarding.service';
import { RealmAccessService } from './realm-access.service';
import { TokenRevocations } from './token-revocations';

@Global()
@Module({
  // No session: every request carries its own bearer token and is validated
  // independently. Server-side session state would be a second source of truth
  // about who the caller is, and the one Keycloak does not know about.
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt', session: false }),
  ],
  controllers: [AuthController],
  providers: [
    JwtStrategy,
    TokenRevocations,
    RealmAccessService,
    OnboardingService,
  ],
  // Exported globally so realm-scoped controllers enforce one RealmAccessService
  // and AccountsModule / ServiceAccountsModule share TokenRevocations.
  exports: [TokenRevocations, RealmAccessService],
})
export class AuthModule {}
