import { Module } from '@nestjs/common';

import { AccountsModule } from '../accounts/accounts.module';
import { RealmMembersController } from './realm-members.controller';
import { RealmMembersService } from './realm-members.service';

@Module({
  imports: [AccountsModule],
  controllers: [RealmMembersController],
  providers: [RealmMembersService],
  exports: [RealmMembersService],
})
export class RealmMembersModule {}
