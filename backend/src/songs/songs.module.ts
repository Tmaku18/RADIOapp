import { Module } from '@nestjs/common';
import { SongsController } from './songs.controller';
import { SongsService } from './songs.service';
import { DiscoverRankingService } from './discover-ranking.service';
import { UploadsModule } from '../uploads/uploads.module';
import { AdminModule } from '../admin/admin.module';
import { CopyrightModule } from '../copyright/copyright.module';
import { LyricsModule } from '../lyrics/lyrics.module';
import { PushNotificationModule } from '../push-notifications/push-notification.module';
import { EmailModule } from '../email/email.module';
import { ProRadioSubscriptionModule } from '../pro-radio-subscription/pro-radio-subscription.module';

@Module({
  imports: [
    UploadsModule,
    AdminModule,
    CopyrightModule,
    LyricsModule,
    PushNotificationModule,
    EmailModule,
    ProRadioSubscriptionModule,
  ],
  controllers: [SongsController],
  providers: [SongsService, DiscoverRankingService],
  exports: [SongsService, DiscoverRankingService],
})
export class SongsModule {}
