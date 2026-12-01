import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { FirebaseAuthGuard } from '../auth/guards/firebase-auth.guard';
import { CurrentUser } from '../auth/decorators/user.decorator';
import type { FirebaseUser } from '../auth/decorators/user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { UsersService } from '../users/users.service';
import { UploadsService } from '../uploads/uploads.service';
import { ProfileStoriesService } from './profile-stories.service';

function storyVisibility(value: string | undefined): 'public' | 'private' | 'hidden' {
  if (value === 'private' || value === 'hidden') return value;
  return 'public';
}

@Controller('profile-stories')
@UseGuards(FirebaseAuthGuard)
export class ProfileStoriesController {
  constructor(
    private readonly stories: ProfileStoriesService,
    private readonly users: UsersService,
    private readonly uploads: UploadsService,
  ) {}

  @Public()
  @Get('user/:userId')
  async list(
    @CurrentUser() user: FirebaseUser | undefined,
    @Param('userId') userId: string,
  ) {
    const viewerId = user?.uid
      ? await this.users.getDbUserIdByFirebaseUid(user.uid).catch(() => '')
      : '';
    const stories = await this.stories.listForUser(userId, viewerId);
    return { stories };
  }

  @Post('upload-url')
  async uploadUrl(
    @CurrentUser() user: FirebaseUser,
    @Body() body: { filename?: string; contentType?: string },
  ) {
    const contentType = (body?.contentType ?? '').trim().toLowerCase();
    if (!contentType.startsWith('video/')) {
      throw new BadRequestException('Direct upload is for a short video.');
    }
    const userId = await this.users.getDbUserIdByFirebaseUid(user.uid);
    return this.uploads.getSignedUploadUrl(
      userId,
      'feed',
      (body?.filename ?? '').trim() || 'story.mp4',
      contentType,
    );
  }

  @Post()
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024 } }),
  )
  async create(
    @CurrentUser() user: FirebaseUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body()
    body: {
      path?: string;
      visibility?: string;
      caption?: string;
      contentType?: string;
    },
  ) {
    const userId = await this.users.getDbUserIdByFirebaseUid(user.uid);
    const visibility = storyVisibility(body?.visibility);
    if (file) {
      if (!file.mimetype.startsWith('image/')) {
        throw new BadRequestException('Upload a photo, or a video through the signed URL.');
      }
      return this.stories.createFromImage(userId, file, visibility, body?.caption);
    }
    const path = (body?.path ?? '').trim();
    if (!path) throw new BadRequestException('Choose a photo or video.');
    return this.stories.createFromPath({
      userId,
      path,
      visibility,
      caption: body?.caption,
      contentType: body?.contentType,
    });
  }

  @Delete(':id')
  async remove(@CurrentUser() user: FirebaseUser, @Param('id') id: string) {
    const userId = await this.users.getDbUserIdByFirebaseUid(user.uid);
    return this.stories.remove(userId, id);
  }
}
