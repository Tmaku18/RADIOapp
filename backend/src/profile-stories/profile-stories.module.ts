import { Module } from '@nestjs/common';
import { UploadsModule } from '../uploads/uploads.module';
import { UsersModule } from '../users/users.module';
import { ProfileStoriesController } from './profile-stories.controller';
import { ProfileStoriesService } from './profile-stories.service';

@Module({
  imports: [UploadsModule, UsersModule],
  controllers: [ProfileStoriesController],
  providers: [ProfileStoriesService],
  exports: [ProfileStoriesService],
})
export class ProfileStoriesModule {}
