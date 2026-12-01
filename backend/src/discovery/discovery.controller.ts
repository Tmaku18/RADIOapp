import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  UnauthorizedException,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { DiscoveryService } from './discovery.service';
import {
  CaptionDto,
  FeedCreateFieldsDto,
  OptionalReasonDto,
  OptionalTextBodyDto,
  OptionalUploadSlotDto,
} from '../common/dto/request-bodies.dto';
import { FirebaseAuthGuard } from '../auth/guards/firebase-auth.guard';
import { CurrentUser } from '../auth/decorators/user.decorator';
import type { FirebaseUser } from '../auth/decorators/user.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { getSupabaseClient } from '../config/supabase.config';
import { storageKeyFromUrl } from '../common/media-store';
import { ImageModerationService } from '../moderation/image-moderation.service';
import { UploadsService } from '../uploads/uploads.service';
import { DurationService } from '../uploads/duration.service';
import { ProNetworkSubscriptionService } from '../pro-network-subscription/pro-network-subscription.service';
import { PRO_NETWORK_PAYWALL_PAYLOAD } from '../pro-network-subscription/pro-network-subscription.constants';
import { Public } from '../auth/decorators/public.decorator';

@Controller('discovery')
@UseGuards(FirebaseAuthGuard)
export class DiscoveryController {
  private readonly allowedFeedMimeTypes = [
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'video/mp4',
    'video/webm',
    'video/quicktime',
  ];
  private readonly allowedFeedAudioMimeTypes = [
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/x-wav',
    'audio/aac',
    'audio/mp4',
    'audio/x-m4a',
    'audio/m4a',
    'audio/ogg',
    'audio/flac',
  ];
  private readonly allowedFeedCoverMimeTypes = [
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
  ];
  private readonly maxFeedVideoDurationSeconds = 300;
  private readonly maxFeedAudioDurationSeconds = 600;
  /**
   * Cover art for audio posts published without a picture. Stored on the row so
   * every grid/tile surface keeps rendering artwork without special-casing.
   */
  /**
   * Reject a video that SafeSearch flags, and delete the stored object so it
   * never stays in the bucket after a refused publish.
   */
  private async screenFeedVideo(
    url: string,
    objectPath: string | null,
    durationSeconds: number | null,
  ): Promise<void> {
    try {
      await this.imageModeration.assertVideoUrlAllowed(
        url,
        'Video',
        durationSeconds,
      );
    } catch (error) {
      if (error instanceof BadRequestException && objectPath) {
        await this.uploads.removeFeedObject(objectPath);
      }
      throw error;
    }
  }

  private readonly fallbackAudioCoverUrl =
    process.env.WEB_APP_URL?.replace(/\/$/, '') ??
    'https://www.networxradio.com';

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly uploads: UploadsService,
    private readonly durationService: DurationService,
    private readonly proNetworkSubscription: ProNetworkSubscriptionService,
    private readonly imageModeration: ImageModerationService,
  ) {}

  /** Discoverable people with city/ZIP for map pins + directory lists. */
  @Public()
  @Get('people/directory')
  async listPeopleDirectory(
    @CurrentUser() user?: FirebaseUser,
    @Query('lat') latStr?: string,
    @Query('lng') lngStr?: string,
    @Query('radiusKm') radiusKmStr?: string,
    @Query('limit') limitStr?: string,
    @Query('include') include?: string,
    @Query('role') role?: 'artist' | 'service_provider' | 'listener',
  ) {
    const viewerUserId = user?.uid
      ? await this.tryUserId(user.uid)
      : undefined;
    const lat = latStr != null ? parseFloat(latStr) : undefined;
    const lng = lngStr != null ? parseFloat(lngStr) : undefined;
    const radiusKm = radiusKmStr != null ? parseFloat(radiusKmStr) : undefined;
    const limit = limitStr
      ? Math.min(parseInt(limitStr, 10) || 200, 500)
      : undefined;
    return this.discovery.listPeopleDirectory({
      viewerUserId,
      lat: Number.isFinite(lat) ? lat : undefined,
      lng: Number.isFinite(lng) ? lng : undefined,
      radiusKm:
        typeof radiusKm === 'number' &&
        Number.isFinite(radiusKm) &&
        radiusKm > 0
          ? radiusKm
          : undefined,
      limit,
      include,
      role,
    });
  }

  @Public()
  @Get('people')
  async listPeople(
    @CurrentUser() user?: FirebaseUser,
    @Query('serviceType') serviceType?: string,
    @Query('location') location?: string,
    @Query('search') search?: string,
    @Query('role') role?: 'artist' | 'service_provider' | 'all',
    @Query('limit') limitStr?: string,
    @Query('offset') offsetStr?: string,
    @Query('minRateCents') minRateCentsStr?: string,
    @Query('maxRateCents') maxRateCentsStr?: string,
    @Query('lat') latStr?: string,
    @Query('lng') lngStr?: string,
    @Query('radiusKm') radiusKmStr?: string,
    @Query('mode') mode?: 'default' | 'random',
    @Query('sort') sort?: 'popularity' | 'songs' | 'recent',
    @Query('genre') genre?: string,
    @Query('seed') seed?: string,
    @Query('includeListeners') includeListeners?: string,
  ) {
    const viewerUserId = user?.uid
      ? await this.tryUserId(user.uid)
      : undefined;
    const limit = limitStr
      ? Math.min(parseInt(limitStr, 10) || 20, 50)
      : undefined;
    const offset = offsetStr ? Math.max(0, parseInt(offsetStr, 10)) : undefined;
    const minRateCents =
      minRateCentsStr != null ? parseInt(minRateCentsStr, 10) : undefined;
    const maxRateCents =
      maxRateCentsStr != null ? parseInt(maxRateCentsStr, 10) : undefined;
    const lat = latStr != null ? parseFloat(latStr) : undefined;
    const lng = lngStr != null ? parseFloat(lngStr) : undefined;
    const radiusKm = radiusKmStr != null ? parseFloat(radiusKmStr) : undefined;
    const radiusKmVal =
      typeof radiusKm === 'number' && Number.isFinite(radiusKm) && radiusKm > 0
        ? radiusKm
        : undefined;
    return this.discovery.listPeople({
      viewerUserId,
      serviceType,
      location,
      search,
      role: role ?? 'all',
      mode: mode ?? 'default',
      sort: sort ?? 'recent',
      genre,
      seed,
      limit,
      offset,
      minRateCents: Number.isFinite(minRateCents) ? minRateCents : undefined,
      maxRateCents: Number.isFinite(maxRateCents) ? maxRateCents : undefined,
      lat: Number.isFinite(lat) ? lat : undefined,
      lng: Number.isFinite(lng) ? lng : undefined,
      radiusKm: radiusKmVal,
      includeListeners: includeListeners === '1' || includeListeners === 'true',
    });
  }

  /**
   * Endless-scroll feed of catalyst/creative posts. Powers both the Networks
   * Radio Social tab (scope=all) and Pro Networks Home (scope=following).
   */
  @Public()
  @Get('feed')
  async listFeed(
    @CurrentUser() user?: FirebaseUser,
    @Query('limit') limitStr?: string,
    @Query('cursor') cursor?: string,
    @Query('scope') scope?: 'all' | 'following',
    @Query('seed') seed?: string,
    @Query('mediaType') mediaType?: string,
  ) {
    const limit = limitStr
      ? Math.min(parseInt(limitStr, 10) || 20, 50)
      : undefined;
    const viewerUserId = user?.uid
      ? await this.tryUserId(user.uid)
      : undefined;
    const media =
      mediaType === 'video' || mediaType === 'posts' ? mediaType : 'all';
    return this.discovery.listFeedPosts({
      limit,
      cursor: cursor || undefined,
      viewerUserId,
      scope: scope === 'following' && viewerUserId ? 'following' : 'all',
      seed: seed?.trim() || undefined,
      mediaType: media,
    });
  }

  @Post('feed/events')
  async recordFeedEvents(
    @CurrentUser() user: FirebaseUser,
    @Body()
    body: {
      events?: Array<{
        postId: string;
        authorUserId?: string | null;
        mediaType?: string | null;
        eventType: string;
        dwellMs?: number | null;
        mediaDurationMs?: number | null;
        completionRatio?: number | null;
        loopCount?: number | null;
        muted?: boolean | null;
      }>;
    },
  ) {
    const viewerUserId = await this.getUserId(user.uid);
    return this.discovery.recordFeedEvents(viewerUserId, body?.events ?? []);
  }

  /** Like a feed post (idempotent). */
  @Post('feed/posts/:id/like')
  async likePost(
    @CurrentUser() user: FirebaseUser,
    @Param('id') postId: string,
  ) {
    const viewerUserId = await this.getUserId(user.uid);
    await this.discovery.likePost(viewerUserId, postId);
    return { ok: true };
  }

  /** Unlike a feed post. */
  @Delete('feed/posts/:id/like')
  async unlikePost(
    @CurrentUser() user: FirebaseUser,
    @Param('id') postId: string,
  ) {
    const viewerUserId = await this.getUserId(user.uid);
    await this.discovery.unlikePost(viewerUserId, postId);
    return { ok: true };
  }

  /** Delete a feed post (author or admin). */
  @Delete('feed/posts/:id')
  async deleteFeedPost(
    @CurrentUser() user: FirebaseUser,
    @Param('id') postId: string,
  ) {
    const requester = await this.getUserWithRole(user.uid);
    try {
      return await this.discovery.deleteFeedPost({
        postId,
        requesterUserId: requester.id,
        isAdmin: requester.role === 'admin',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to delete';
      if (message === 'Post not found') {
        throw new BadRequestException('Post not found');
      }
      if (message === 'Forbidden') {
        throw new ForbiddenException('You can only delete your own posts');
      }
      throw new BadRequestException(message);
    }
  }

  /** Bookmark (save) a feed post (idempotent). */
  @Post('feed/posts/:id/bookmark')
  async bookmarkPost(
    @CurrentUser() user: FirebaseUser,
    @Param('id') postId: string,
  ) {
    const viewerUserId = await this.getUserId(user.uid);
    await this.discovery.bookmarkPost(viewerUserId, postId);
    return { ok: true };
  }

  /** Remove a bookmark. */
  @Delete('feed/posts/:id/bookmark')
  async unbookmarkPost(
    @CurrentUser() user: FirebaseUser,
    @Param('id') postId: string,
  ) {
    const viewerUserId = await this.getUserId(user.uid);
    await this.discovery.unbookmarkPost(viewerUserId, postId);
    return { ok: true };
  }

  /** Report a feed post for moderation review. */
  @Post('feed/posts/:id/report')
  async reportPost(
    @CurrentUser() user: FirebaseUser,
    @Param('id') postId: string,
    @Body() body: OptionalReasonDto,
  ) {
    const reason = (body?.reason ?? '').trim();
    if (!reason) {
      throw new BadRequestException('Report reason is required');
    }
    const viewerUserId = await this.getUserId(user.uid);
    return this.discovery.reportPost(viewerUserId, postId, reason);
  }

  /** Posts the viewer has saved (Saved screen). */
  @Get('feed/soundtrack-options')
  @UseGuards(RolesGuard)
  @Roles('listener', 'artist', 'service_provider', 'admin')
  async listSoundtrackOptions(@CurrentUser() user: FirebaseUser) {
    const userId = await this.getUserId(user.uid);
    return this.discovery.listSoundtrackOptions(userId);
  }

  @Get('feed/tag-search')
  @UseGuards(RolesGuard)
  @Roles('listener', 'artist', 'service_provider', 'admin')
  async searchTaggableUsers(@Query('q') q?: string) {
    return { items: await this.discovery.searchTaggableUsers(q ?? '') };
  }

  @Public()
  @Get('feed/users/:userId/tagged')
  async listTaggedPosts(
    @CurrentUser() user: FirebaseUser | undefined,
    @Param('userId') userId: string,
    @Query('limit') limitStr?: string,
  ) {
    const viewerUserId = user?.uid ? await this.tryUserId(user.uid) : undefined;
    const limit = limitStr != null ? parseInt(limitStr, 10) : 24;
    return this.discovery.listTaggedPosts({
      userId,
      viewerUserId,
      limit: Number.isFinite(limit) ? limit : 24,
    });
  }

  @Get('feed/bookmarks')
  async listBookmarks(
    @CurrentUser() user: FirebaseUser,
    @Query('limit') limitStr?: string,
    @Query('cursor') cursor?: string,
  ) {
    const viewerUserId = await this.getUserId(user.uid);
    const limit = limitStr
      ? Math.min(parseInt(limitStr, 10) || 24, 60)
      : undefined;
    return this.discovery.listBookmarkedPosts({
      viewerUserId,
      limit,
      cursor: cursor || undefined,
    });
  }

  /** Posts the viewer has liked (Liked screen). */
  @Get('feed/liked')
  async listLiked(
    @CurrentUser() user: FirebaseUser,
    @Query('limit') limitStr?: string,
    @Query('cursor') cursor?: string,
  ) {
    const viewerUserId = await this.getUserId(user.uid);
    const limit = limitStr
      ? Math.min(parseInt(limitStr, 10) || 24, 60)
      : undefined;
    return this.discovery.listLikedPosts({
      viewerUserId,
      limit,
      cursor: cursor || undefined,
    });
  }

  /** One feed post, for a like notification or a shared link. */
  @Public()
  @Get('feed/posts/:id')
  async getFeedPost(
    @CurrentUser() user: FirebaseUser | undefined,
    @Param('id') postId: string,
  ) {
    const viewerUserId = user?.uid
      ? await this.tryUserId(user.uid)
      : undefined;
    const post = await this.discovery.getFeedPost(postId, viewerUserId);
    if (!post) throw new NotFoundException('Post not found');
    return post;
  }

  /** People who liked a feed post, newest first. */
  @Get('feed/posts/:id/likes')
  async listFeedPostLikes(
    @Param('id') postId: string,
    @Query('limit') limitStr?: string,
  ) {
    const limit = limitStr ? parseInt(limitStr, 10) || 100 : 100;
    return this.discovery.listFeedPostLikes(postId, limit);
  }

  /** List comments on a feed post. */
  @Public()
  @Get('feed/posts/:id/comments')
  async listComments(
    @Param('id') postId: string,
    @Query('limit') limitStr?: string,
    @Query('before') before?: string,
  ) {
    const limit = limitStr ? parseInt(limitStr, 10) || 50 : 50;
    return {
      items: await this.discovery.listComments(postId, limit, before),
    };
  }

  /** Add a comment to a feed post. Requires a Pro-Networx subscription. */
  @Post('feed/posts/:id/comments')
  async createComment(
    @CurrentUser() user: FirebaseUser,
    @Param('id') postId: string,
    @Body() body: OptionalTextBodyDto,
  ) {
    const text = (body?.body ?? '').trim();
    if (!text) {
      throw new BadRequestException('Comment body required');
    }
    const viewerUserId = await this.getUserId(user.uid);
    // Commenting on the creative feed is a paid Pro-Networx feature. Reading
    // comments stays free for everyone (see listComments above).
    const access = await this.proNetworkSubscription.getAccess(viewerUserId);
    if (!access.hasAccess) {
      throw new ForbiddenException(PRO_NETWORK_PAYWALL_PAYLOAD);
    }
    return this.discovery.createComment(viewerUserId, postId, text);
  }

  /** Soft-delete a comment authored by the viewer. */
  @Delete('feed/comments/:id')
  async deleteComment(
    @CurrentUser() user: FirebaseUser,
    @Param('id') commentId: string,
  ) {
    const viewerUserId = await this.getUserId(user.uid);
    await this.discovery.deleteComment(viewerUserId, commentId);
    return { ok: true };
  }

  /** Top-results search across people + posts. */
  @Public()
  @Get('feed/search')
  async searchFeed(
    @CurrentUser() user?: FirebaseUser,
    @Query('q') q?: string,
  ) {
    const viewerUserId = user?.uid
      ? await this.tryUserId(user.uid)
      : undefined;
    return this.discovery.searchTop((q ?? '').trim(), viewerUserId);
  }

  /** Default-state Search tab tile grid (random recent top posts). */
  @Public()
  @Get('feed/explore')
  async exploreTiles(
    @CurrentUser() user?: FirebaseUser,
    @Query('limit') limitStr?: string,
    @Query('seed') seed?: string,
  ) {
    const viewerUserId = user?.uid
      ? await this.tryUserId(user.uid)
      : undefined;
    const limit = limitStr
      ? Math.min(parseInt(limitStr, 10) || 60, 120)
      : undefined;
    return this.discovery.listExploreTiles({
      viewerUserId,
      limit,
      seed,
    });
  }

  /** Posts authored by a single user (Pro Networks portfolio grid). */
  @Public()
  @Get('feed/users/:userId/posts')
  async listUserPosts(
    @CurrentUser() user: FirebaseUser | undefined,
    @Param('userId') authorUserId: string,
    @Query('limit') limitStr?: string,
    @Query('cursor') cursor?: string,
  ) {
    const viewerUserId = user?.uid
      ? await this.tryUserId(user.uid)
      : undefined;
    const limit = limitStr
      ? Math.min(parseInt(limitStr, 10) || 24, 60)
      : undefined;
    return this.discovery.listPostsByAuthor({
      authorUserId,
      viewerUserId,
      limit,
      cursor: cursor || undefined,
    });
  }

  /** Endless vertical scroll on Search tab once a tile is tapped. */
  @Public()
  @Get('feed/explore-stream')
  async exploreStream(
    @CurrentUser() user?: FirebaseUser,
    @Query('cursor') cursor?: string,
    @Query('anchorPostId') anchorPostId?: string,
    @Query('limit') limitStr?: string,
  ) {
    const viewerUserId = user?.uid
      ? await this.tryUserId(user.uid)
      : undefined;
    const limit = limitStr
      ? Math.min(parseInt(limitStr, 10) || 12, 30)
      : undefined;
    return this.discovery.streamExplore({
      viewerUserId,
      cursor: cursor ?? null,
      anchorPostId: anchorPostId ?? null,
      limit,
    });
  }

  @Get('map/heat')
  async getMapHeat(
    @Query('station') station?: string,
    @Query('role') role?: 'artist' | 'service_provider' | 'all',
    @Query('zoom') zoomStr?: string,
    @Query('minLat') minLatStr?: string,
    @Query('maxLat') maxLatStr?: string,
    @Query('minLng') minLngStr?: string,
    @Query('maxLng') maxLngStr?: string,
  ) {
    const zoom = zoomStr != null ? Number.parseInt(zoomStr, 10) : undefined;
    const minLat = minLatStr != null ? Number.parseFloat(minLatStr) : undefined;
    const maxLat = maxLatStr != null ? Number.parseFloat(maxLatStr) : undefined;
    const minLng = minLngStr != null ? Number.parseFloat(minLngStr) : undefined;
    const maxLng = maxLngStr != null ? Number.parseFloat(maxLngStr) : undefined;
    return this.discovery.getMapHeat({
      stationId: station?.trim() || undefined,
      role: role ?? 'all',
      zoom: Number.isFinite(zoom) ? zoom : undefined,
      minLat: Number.isFinite(minLat) ? minLat : undefined,
      maxLat: Number.isFinite(maxLat) ? maxLat : undefined,
      minLng: Number.isFinite(minLng) ? minLng : undefined,
      maxLng: Number.isFinite(maxLng) ? maxLng : undefined,
    });
  }

  @Get('map/clusters')
  async getMapClusters(
    @Query('station') station?: string,
    @Query('role') role?: 'artist' | 'service_provider' | 'all',
    @Query('zoom') zoomStr?: string,
    @Query('minLat') minLatStr?: string,
    @Query('maxLat') maxLatStr?: string,
    @Query('minLng') minLngStr?: string,
    @Query('maxLng') maxLngStr?: string,
  ) {
    const zoom = zoomStr != null ? Number.parseInt(zoomStr, 10) : undefined;
    const minLat = minLatStr != null ? Number.parseFloat(minLatStr) : undefined;
    const maxLat = maxLatStr != null ? Number.parseFloat(maxLatStr) : undefined;
    const minLng = minLngStr != null ? Number.parseFloat(minLngStr) : undefined;
    const maxLng = maxLngStr != null ? Number.parseFloat(maxLngStr) : undefined;
    return this.discovery.getMapClusters({
      stationId: station?.trim() || undefined,
      role: role ?? 'all',
      zoom: Number.isFinite(zoom) ? zoom : undefined,
      minLat: Number.isFinite(minLat) ? minLat : undefined,
      maxLat: Number.isFinite(maxLat) ? maxLat : undefined,
      minLng: Number.isFinite(minLng) ? minLng : undefined,
      maxLng: Number.isFinite(maxLng) ? maxLng : undefined,
    });
  }

  @Get('map/artists')
  async getMapArtists(
    @Query('station') station?: string,
    @Query('role') role?: 'artist' | 'service_provider' | 'all',
    @Query('minLat') minLatStr?: string,
    @Query('maxLat') maxLatStr?: string,
    @Query('minLng') minLngStr?: string,
    @Query('maxLng') maxLngStr?: string,
    @Query('clusterLat') clusterLatStr?: string,
    @Query('clusterLng') clusterLngStr?: string,
    @Query('clusterRadiusKm') clusterRadiusKmStr?: string,
    @Query('limit') limitStr?: string,
    @Query('offset') offsetStr?: string,
  ) {
    const minLat = minLatStr != null ? Number.parseFloat(minLatStr) : undefined;
    const maxLat = maxLatStr != null ? Number.parseFloat(maxLatStr) : undefined;
    const minLng = minLngStr != null ? Number.parseFloat(minLngStr) : undefined;
    const maxLng = maxLngStr != null ? Number.parseFloat(maxLngStr) : undefined;
    const clusterLat =
      clusterLatStr != null ? Number.parseFloat(clusterLatStr) : undefined;
    const clusterLng =
      clusterLngStr != null ? Number.parseFloat(clusterLngStr) : undefined;
    const clusterRadiusKm =
      clusterRadiusKmStr != null
        ? Number.parseFloat(clusterRadiusKmStr)
        : undefined;
    const limit = limitStr != null ? Number.parseInt(limitStr, 10) : undefined;
    const offset =
      offsetStr != null ? Number.parseInt(offsetStr, 10) : undefined;
    return this.discovery.getMapArtists({
      stationId: station?.trim() || undefined,
      role: role ?? 'all',
      minLat: Number.isFinite(minLat) ? minLat : undefined,
      maxLat: Number.isFinite(maxLat) ? maxLat : undefined,
      minLng: Number.isFinite(minLng) ? minLng : undefined,
      maxLng: Number.isFinite(maxLng) ? maxLng : undefined,
      clusterLat: Number.isFinite(clusterLat) ? clusterLat : undefined,
      clusterLng: Number.isFinite(clusterLng) ? clusterLng : undefined,
      clusterRadiusKm: Number.isFinite(clusterRadiusKm)
        ? clusterRadiusKm
        : undefined,
      limit: Number.isFinite(limit) ? limit : undefined,
      offset: Number.isFinite(offset) ? offset : undefined,
    });
  }

  /**
   * Create a discover feed post (image, ≤5 min video, or ≤10 min audio).
   * Listeners may post TikTok-style videos synced to a liked Discover clip;
   * artists, Catalysts, and admins may also post.
   * Send image/video/audio as "file" and optional "caption" in body. Audio
   * posts may add a picture as "cover"; without one they get the Networx logo.
   */
  @Post('feed')
  @UseGuards(RolesGuard)
  @Roles('listener', 'artist', 'service_provider', 'admin')
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'file', maxCount: 1 },
        { name: 'cover', maxCount: 1 },
      ],
      {
        limits: { fileSize: 1024 * 1024 * 1024 }, // 1GB — a 4K phone video runs ~200MB/min
      },
    ),
  )
  async createFeedPost(
    @CurrentUser() user: FirebaseUser,
    @UploadedFiles()
    files: {
      file?: Express.Multer.File[];
      cover?: Express.Multer.File[];
    },
    @Body() body: FeedCreateFieldsDto,
  ) {
    const file = files?.file?.[0];
    const cover = files?.cover?.[0];
    if (!file) {
      throw new BadRequestException(
        'No file uploaded. Send an image, video, or audio in the "file" field.',
      );
    }
    const isAudio = this.allowedFeedAudioMimeTypes.includes(file.mimetype);
    if (!isAudio && !this.allowedFeedMimeTypes.includes(file.mimetype)) {
      throw new BadRequestException(
        'Unsupported file type. Allowed: JPG, PNG, WEBP, MP4, WEBM, MOV, MP3, WAV, M4A, AAC, OGG, FLAC.',
      );
    }
    if (cover && !this.allowedFeedCoverMimeTypes.includes(cover.mimetype)) {
      throw new BadRequestException(
        'Unsupported cover image type. Allowed: JPG, PNG, WEBP.',
      );
    }

    const mediaType = isAudio
      ? 'audio'
      : file.mimetype.startsWith('video/')
        ? 'video'
        : 'image';

    let durationSeconds: number | null = null;
    if (mediaType === 'video' || mediaType === 'audio') {
      // Camera / mirrored exports often lack parseable duration metadata.
      // Never treat "unknown" as over the cap — that rejects valid short takes.
      const maxSeconds =
        mediaType === 'audio'
          ? this.maxFeedAudioDurationSeconds
          : this.maxFeedVideoDurationSeconds;
      durationSeconds = await this.durationService.extractDurationOrNull(
        file.buffer,
        file.mimetype,
      );
      // +1s slack for encoder/timer rounding on the duration cap.
      if (durationSeconds != null && durationSeconds > maxSeconds + 1) {
        throw new BadRequestException(
          mediaType === 'audio'
            ? `Audio length must be ${Math.round(maxSeconds / 60)} minutes or less.`
            : `Video length must be ${maxSeconds} seconds or less.`,
        );
      }
    }

    const userId = await this.getUserId(user.uid);
    const uploadedUrl = await this.uploads.uploadFeedPostMedia(file, userId);

    if (mediaType === 'video') {
      const objectPath = storageKeyFromUrl(uploadedUrl, 'feed');
      await this.screenFeedVideo(
        uploadedUrl,
        objectPath,
        durationSeconds,
      );
    }

    const extras = await this.feedExtras(userId, body, mediaType);
    if (mediaType === 'video') {
      const thumbnailUrl = cover
        ? await this.uploads.uploadFeedPostMedia(cover, userId)
        : null;
      return this.discovery.createFeedPost({
        authorUserId: userId,
        imageUrl: uploadedUrl,
        thumbnailUrl,
        mediaType,
        caption: body?.caption?.trim() || null,
        ...extras,
      });
    }
    if (mediaType !== 'audio') {
      return this.discovery.createFeedPost({
        authorUserId: userId,
        imageUrl: uploadedUrl,
        mediaType,
        caption: body?.caption?.trim() || null,
        ...extras,
      });
    }

    const coverUrl = cover
      ? await this.uploads.uploadFeedPostMedia(cover, userId)
      : `${this.fallbackAudioCoverUrl}/images/networx-logo-cyan.png`;
    return this.discovery.createFeedPost({
      authorUserId: userId,
      imageUrl: coverUrl,
      audioUrl: uploadedUrl,
      mediaType,
      caption: body?.caption?.trim() || null,
      taggedUserIds: extras.taggedUserIds,
    });
  }

  /**
   * Hand back a signed URL so the client can push a video/audio file straight to
   * storage. Keeps 1GB clips out of this container's memory and off its request
   * timeout. Images are deliberately not offered here — they stay on the
   * multipart route so nudity screening still inspects the bytes.
   */
  @Post('feed/upload-url')
  @UseGuards(RolesGuard)
  @Roles('listener', 'artist', 'service_provider', 'admin')
  async createFeedUploadUrl(
    @CurrentUser() user: FirebaseUser,
    @Body() body: OptionalUploadSlotDto,
  ) {
    const contentType = (body?.contentType ?? '').trim().toLowerCase();
    const isAudio = this.allowedFeedAudioMimeTypes.includes(contentType);
    const isVideo = contentType.startsWith('video/');
    if (!isAudio && !isVideo) {
      throw new BadRequestException(
        'Direct upload is for video and audio only. Allowed: MP4, WEBM, MOV, MP3, WAV, M4A, AAC, OGG, FLAC.',
      );
    }
    if (isVideo && !this.allowedFeedMimeTypes.includes(contentType)) {
      throw new BadRequestException(
        'Unsupported video type. Allowed: MP4, WEBM, MOV.',
      );
    }
    const userId = await this.getUserId(user.uid);
    return this.uploads.getSignedUploadUrl(
      userId,
      'feed',
      (body?.filename ?? '').trim() || 'upload.bin',
      contentType,
    );
  }

  /**
   * Publish a post whose media already went straight to storage.
   *
   * An optional `cover` still arrives as multipart so audio artwork keeps its
   * moderation pass. Length is re-checked against the stored object rather than
   * trusting the client, and anything over the cap is deleted instead of being
   * left in the bucket as an orphan.
   */
  @Post('feed/from-upload')
  @UseGuards(RolesGuard)
  @Roles('listener', 'artist', 'service_provider', 'admin')
  @UseInterceptors(
    FileFieldsInterceptor([{ name: 'cover', maxCount: 1 }], {
      limits: { fileSize: 15 * 1024 * 1024 },
    }),
  )
  async createFeedPostFromUpload(
    @CurrentUser() user: FirebaseUser,
    @UploadedFiles() files: { cover?: Express.Multer.File[] },
    @Body() body: FeedCreateFieldsDto,
  ) {
    const path = (body?.path ?? '').trim();
    if (!path) {
      throw new BadRequestException('Missing upload path.');
    }
    const mediaType = (body?.mediaType ?? '').trim();
    if (mediaType !== 'video' && mediaType !== 'audio') {
      throw new BadRequestException('mediaType must be "video" or "audio".');
    }
    const cover = files?.cover?.[0];
    if (cover && !this.allowedFeedCoverMimeTypes.includes(cover.mimetype)) {
      throw new BadRequestException(
        'Unsupported cover image type. Allowed: JPG, PNG, WEBP.',
      );
    }

    const userId = await this.getUserId(user.uid);
    const { publicUrl: mediaUrl, sizeBytes } =
      await this.uploads.resolveFeedUpload(userId, path);

    // Re-check length server-side. "Unknown" is never treated as over the cap —
    // phone exports often lack parseable metadata and those are valid takes.
    const maxSeconds =
      mediaType === 'audio'
        ? this.maxFeedAudioDurationSeconds
        : this.maxFeedVideoDurationSeconds;
    const durationSeconds = await this.durationService.probeRemoteDurationSeconds(
      mediaUrl,
      { mimeType: body?.contentType?.trim() || undefined, sizeBytes: sizeBytes ?? undefined },
    );
    if (durationSeconds != null && durationSeconds > maxSeconds + 1) {
      await this.uploads.removeFeedObject(path);
      throw new BadRequestException(
        mediaType === 'audio'
          ? `Audio length must be ${Math.round(maxSeconds / 60)} minutes or less.`
          : `Video length must be ${maxSeconds} seconds or less.`,
      );
    }

    const caption = body?.caption?.trim() || null;
    const extras = await this.feedExtras(userId, body, mediaType);

    if (mediaType === 'video') {
      await this.screenFeedVideo(mediaUrl, path, durationSeconds);
      const thumbnailUrl = cover
        ? await this.uploads.uploadFeedPostMedia(cover, userId)
        : null;
      return this.discovery.createFeedPost({
        authorUserId: userId,
        imageUrl: mediaUrl,
        thumbnailUrl,
        mediaType,
        caption,
        ...extras,
      });
    }

    const coverUrl = cover
      ? await this.uploads.uploadFeedPostMedia(cover, userId)
      : `${this.fallbackAudioCoverUrl}/images/networx-logo-cyan.png`;
    return this.discovery.createFeedPost({
      authorUserId: userId,
      imageUrl: coverUrl,
      audioUrl: mediaUrl,
      mediaType,
      caption,
      taggedUserIds: extras.taggedUserIds,
    });
  }

  private async feedExtras(
    userId: string,
    body: FeedCreateFieldsDto,
    mediaType: string,
  ) {
    const taggedUserIds = (body.taggedUserIds ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          id,
        ),
      )
      .slice(0, 20);
    const mutedFlag = (body.videoMuted ?? '').trim().toLowerCase();
    const videoMuted = mutedFlag === '1' || mutedFlag === 'true';
    const songId = (body.soundtrackSongId ?? '').trim();
    if (!songId || mediaType === 'audio') {
      return { taggedUserIds, videoMuted, soundtrack: null as null };
    }
    const source = (body.soundtrackSource ?? 'discover').trim();
    if (source !== 'discover' && source !== 'sample' && source !== 'full') {
      throw new BadRequestException(
        'soundtrackSource must be discover, sample, or full.',
      );
    }
    try {
      const soundtrack = await this.discovery.resolveSoundtrack(userId, {
        songId,
        source,
        startSeconds: body.soundtrackStartSeconds,
        endSeconds: body.soundtrackEndSeconds,
      });
      return {
        taggedUserIds,
        videoMuted: mediaType === 'video' ? true : videoMuted,
        soundtrack,
      };
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Could not use that song.';
      if (message.includes('Pro Radio')) throw new ForbiddenException(message);
      throw new BadRequestException(message);
    }
  }

  private async getUserId(firebaseUid: string): Promise<string> {
    const row = await this.getUserWithRole(firebaseUid);
    return row.id;
  }

  /** Viewer id when a token is present; guests browse without one. */
  private async tryUserId(firebaseUid: string): Promise<string | undefined> {
    try {
      return await this.getUserId(firebaseUid);
    } catch {
      return undefined;
    }
  }

  private async getUserWithRole(
    firebaseUid: string,
  ): Promise<{ id: string; role: string | null }> {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('users')
      .select('id, role')
      .eq('firebase_uid', firebaseUid)
      .single();
    if (error || !data) throw new UnauthorizedException('User not found');
    return { id: data.id as string, role: (data.role as string) ?? null };
  }
}
