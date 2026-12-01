import { Module } from '@nestjs/common';
import { NewsSignupsController } from './news-signups.controller';
import { NewsSignupsService } from './news-signups.service';

@Module({
  controllers: [NewsSignupsController],
  providers: [NewsSignupsService],
})
export class NewsSignupsModule {}
