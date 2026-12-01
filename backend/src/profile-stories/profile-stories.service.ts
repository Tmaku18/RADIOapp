import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { getSupabaseClient } from '../config/supabase.config';
import { UploadsService } from '../uploads/uploads.service';
import { DurationService } from '../uploads/duration.service';
import { ImageModerationService } from '../moderation/image-moderation.service';

const STORY_HOURS = 24;
const MAX_STORY_SECONDS = 60;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ProfileStoryView {
  id: string;
  userId: string;
  mediaUrl: string;
  mediaMime: string | null;
  caption: string | null;
  visibility: 'public' | 'private' | 'hidden';
  createdAt: string;
  expiresAt: string;
  mine: boolean;
  author: {
    id: string;
    displayName: string;
    username: string | null;
    avatarUrl: string | null;
  };
}

@Injectable()
export class ProfileStoriesService {
  constructor(
    private readonly uploads: UploadsService,
    private readonly duration: DurationService,
    private readonly images: ImageModerationService,
  ) {}

  async listForUser(profileUserId: string, viewerId: string): Promise<ProfileStoryView[]> {
    if (!UUID_RE.test(profileUserId)) return [];
    const supabase = getSupabaseClient();
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from('profile_stories')
      .select(
        'id, user_id, media_url, media_mime, caption, visibility, created_at, expires_at',
      )
      .eq('user_id', profileUserId)
      .gt('expires_at', now)
      .order('created_at', { ascending: true });
    if (error) {
      if (this.missingTable(error)) return [];
      throw new BadRequestException(error.message);
    }
    const mine = viewerId === profileUserId;
    const visible = (data ?? []).filter((row) => {
      const visibility = String(row.visibility ?? 'public');
      if (visibility === 'public') return true;
      return mine;
    });
    const people = await this.loadPeople([profileUserId]);
    return visible.map((row) =>
      this.toView(row as Record<string, unknown>, people, viewerId),
    );
  }

  async createFromPath(input: {
    userId: string;
    path: string;
    visibility: 'public' | 'private' | 'hidden';
    caption?: string | null;
    contentType?: string | null;
  }): Promise<ProfileStoryView> {
    const { publicUrl, sizeBytes } = await this.uploads.resolveFeedUpload(
      input.userId,
      input.path,
    );
    let durationSeconds: number | null = null;
    try {
      durationSeconds = await this.duration.probeRemoteDurationSeconds(publicUrl, {
        mimeType: input.contentType?.trim() || undefined,
        sizeBytes: sizeBytes ?? undefined,
      });
    } catch {
      durationSeconds = null;
    }
    if (durationSeconds != null && durationSeconds > MAX_STORY_SECONDS + 1) {
      await this.uploads.removeFeedObject(input.path);
      throw new BadRequestException('A story has to be a minute or less.');
    }
    return this.insert({
      userId: input.userId,
      mediaUrl: publicUrl,
      mediaMime: input.contentType?.trim() || null,
      caption: input.caption,
      visibility: input.visibility,
    });
  }

  async createFromImage(
    userId: string,
    file: Express.Multer.File,
    visibility: 'public' | 'private' | 'hidden',
    caption?: string | null,
  ): Promise<ProfileStoryView> {
    const mediaUrl = await this.uploads.uploadFeedPostMedia(file, userId);
    await this.images.assertImageUrlAllowed(mediaUrl, 'Story');
    return this.insert({
      userId,
      mediaUrl,
      mediaMime: file.mimetype,
      caption,
      visibility,
    });
  }

  async remove(userId: string, storyId: string): Promise<{ ok: true }> {
    if (!UUID_RE.test(storyId)) throw new NotFoundException('Story not found');
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('profile_stories')
      .select('id, user_id')
      .eq('id', storyId)
      .maybeSingle();
    if (error || !data) throw new NotFoundException('Story not found');
    if (data.user_id !== userId) {
      throw new ForbiddenException('You can only delete your own story.');
    }
    const { error: deleteError } = await supabase
      .from('profile_stories')
      .delete()
      .eq('id', storyId);
    if (deleteError) throw new BadRequestException('Could not delete that story.');
    return { ok: true };
  }

  private async insert(input: {
    userId: string;
    mediaUrl: string;
    mediaMime: string | null;
    caption?: string | null;
    visibility: 'public' | 'private' | 'hidden';
  }): Promise<ProfileStoryView> {
    const caption = (input.caption ?? '').trim().slice(0, 280);
    const expiresAt = new Date(Date.now() + STORY_HOURS * 60 * 60 * 1000).toISOString();
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('profile_stories')
      .insert({
        user_id: input.userId,
        media_url: input.mediaUrl,
        media_mime: input.mediaMime,
        caption: caption || null,
        visibility: input.visibility,
        expires_at: expiresAt,
      })
      .select(
        'id, user_id, media_url, media_mime, caption, visibility, created_at, expires_at',
      )
      .single();
    if (error || !data) {
      throw new BadRequestException(
        `Could not post that story: ${error?.message ?? 'unknown error'}`,
      );
    }
    const people = await this.loadPeople([input.userId]);
    return this.toView(data as Record<string, unknown>, people, input.userId);
  }

  private async loadPeople(ids: string[]) {
    const people = new Map<string, Record<string, unknown>>();
    if (!ids.length) return people;
    const supabase = getSupabaseClient();
    const { data } = await supabase
      .from('users')
      .select('id, display_name, username, avatar_url')
      .in('id', ids);
    for (const user of data ?? []) {
      people.set(String(user.id), user as Record<string, unknown>);
    }
    return people;
  }

  private toView(
    row: Record<string, unknown>,
    people: Map<string, Record<string, unknown>>,
    viewerId: string,
  ): ProfileStoryView {
    const authorId = String(row.user_id ?? '');
    const person = people.get(authorId);
    const visibility =
      row.visibility === 'private' || row.visibility === 'hidden'
        ? row.visibility
        : 'public';
    return {
      id: String(row.id),
      userId: authorId,
      mediaUrl: String(row.media_url ?? ''),
      mediaMime: row.media_mime ? String(row.media_mime) : null,
      caption: row.caption ? String(row.caption) : null,
      visibility,
      createdAt: String(row.created_at ?? ''),
      expiresAt: String(row.expires_at ?? ''),
      mine: authorId === viewerId,
      author: {
        id: authorId,
        displayName:
          String(person?.display_name ?? '').trim() ||
          String(person?.username ?? '').trim() ||
          'Listener',
        username: person?.username ? String(person.username) : null,
        avatarUrl: person?.avatar_url ? String(person.avatar_url) : null,
      },
    };
  }

  private missingTable(error: { code?: string; message?: string }): boolean {
    const message = (error.message ?? '').toLowerCase();
    return (
      error.code === '42P01' ||
      error.code === 'PGRST205' ||
      message.includes('profile_stories')
    );
  }
}
