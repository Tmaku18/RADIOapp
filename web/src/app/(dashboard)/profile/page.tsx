'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import {
  usersApi,
  creatorNetworkApi,
  paymentsApi,
  discoveryApi,
  type DiscoverFeedPost,
} from '@/lib/api';
import Image from 'next/image';
import {
  hasArtistCapability,
  hasServiceProviderCapability,
  MAKER_ROLE_OPTIONS,
  makerRolesFromProfile,
  roleDisplayLabel,
} from '@/lib/roles';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { DeleteAccountCard } from '@/components/account/DeleteAccountCard';

type FollowListItem = {
  id: string;
  displayName: string | null;
  username: string | null;
  avatarUrl: string | null;
  headline: string | null;
  role: 'listener' | 'artist' | 'admin' | 'service_provider' | null;
  relationship?: 'friend' | 'fan' | 'following' | 'none';
};

type SocialTab = 'friends' | 'fans' | 'following';

export default function ProfilePage() {
  const router = useRouter();
  const { user, profile, refreshProfile, signOut } = useAuth();
  const formDirty = useRef(false);
  const hydratedKey = useRef<string | null>(null);
  const [displayName, setDisplayName] = useState(profile?.displayName || '');
  const [username, setUsername] = useState(profile?.username || '');
  const [usernameStatus, setUsernameStatus] = useState<
    'idle' | 'checking' | 'available' | 'taken' | 'invalid'
  >('idle');
  const [region, setRegion] = useState(profile?.region ?? '');
  const [suggestLocalArtists, setSuggestLocalArtists] = useState(profile?.suggestLocalArtists !== false);
  const [bio, setBio] = useState(profile?.bio ?? '');
  const [headline, setHeadline] = useState(profile?.headline ?? '');
  const [locationRegion, setLocationRegion] = useState(profile?.locationRegion ?? '');
  const [instagramUrl, setInstagramUrl] = useState(profile?.instagramUrl ?? '');
  const [twitterUrl, setTwitterUrl] = useState(profile?.twitterUrl ?? '');
  const [youtubeUrl, setYoutubeUrl] = useState(profile?.youtubeUrl ?? '');
  const [tiktokUrl, setTiktokUrl] = useState(profile?.tiktokUrl ?? '');
  const [websiteUrl, setWebsiteUrl] = useState(profile?.websiteUrl ?? '');
  const [soundcloudUrl, setSoundcloudUrl] = useState(profile?.soundcloudUrl ?? '');
  const [spotifyUrl, setSpotifyUrl] = useState(profile?.spotifyUrl ?? '');
  const [appleMusicUrl, setAppleMusicUrl] = useState(profile?.appleMusicUrl ?? '');
  const [facebookUrl, setFacebookUrl] = useState(profile?.facebookUrl ?? '');
  const [snapchatUrl, setSnapchatUrl] = useState(profile?.snapchatUrl ?? '');
  const [selectedRoles, setSelectedRoles] = useState<string[]>(
    makerRolesFromProfile(profile),
  );
  const [isSaving, setIsSaving] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [hasCreatorAccess, setHasCreatorAccess] = useState<boolean | null>(null);
  const [creatorNetworkLoading, setCreatorNetworkLoading] = useState(false);
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [followCounts, setFollowCounts] = useState<{ followers: number; following: number }>({
    followers: 0,
    following: 0,
  });
  const [followers, setFollowers] = useState<FollowListItem[]>([]);
  const [following, setFollowing] = useState<FollowListItem[]>([]);
  const [friends, setFriends] = useState<FollowListItem[]>([]);
  const [socialTab, setSocialTab] = useState<SocialTab>('friends');
  const [followLoading, setFollowLoading] = useState(false);
  const [followMutatingId, setFollowMutatingId] = useState<string | null>(null);
  const [myPosts, setMyPosts] = useState<DiscoverFeedPost[]>([]);
  const [taggedPosts, setTaggedPosts] = useState<DiscoverFeedPost[]>([]);
  const [postsTab, setPostsTab] = useState<'posts' | 'tagged'>('posts');
  const [myPostsLoading, setMyPostsLoading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const searchParams = useSearchParams();
  useEffect(() => {
    const cn = searchParams.get('creator_network');
    if (cn === 'success') setSuccess(true);
    if (cn === 'canceled') setError('Creator Network checkout was canceled.');
  }, [searchParams]);

  useEffect(() => {
    const load = async () => {
      try {
        const res = await creatorNetworkApi.getAccess();
        setHasCreatorAccess((res.data as { hasAccess: boolean }).hasAccess);
      } catch {
        setHasCreatorAccess(false);
      }
    };
    if (profile) load();
  }, [profile]);

  useEffect(() => {
    if (!profile?.id) {
      setMyPosts([]);
      setTaggedPosts([]);
      return;
    }
    let cancelled = false;
    setMyPostsLoading(true);
    Promise.all([
      discoveryApi.listUserPosts(profile.id, { limit: 24 }),
      discoveryApi.listTaggedPosts(profile.id, { limit: 24 }),
    ])
      .then(([posts, tagged]) => {
        if (!cancelled) {
          setMyPosts(posts.data?.items ?? []);
          setTaggedPosts(tagged.data?.items ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMyPosts([]);
          setTaggedPosts([]);
        }
      })
      .finally(() => {
        if (!cancelled) setMyPostsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [profile?.id]);

  const markDirty = () => {
    formDirty.current = true;
  };

  // Fill the form when the profile arrives. Skip while the person is typing
  // so a background refresh does not wipe unsaved edits.
  useEffect(() => {
    if (!profile || formDirty.current) return;
    const key = [
      profile.id,
      profile.displayName,
      profile.username,
      profile.region,
      profile.suggestLocalArtists,
      profile.bio,
      profile.headline,
      profile.locationRegion,
      profile.instagramUrl,
      profile.twitterUrl,
      profile.youtubeUrl,
      profile.tiktokUrl,
      profile.websiteUrl,
      profile.soundcloudUrl,
      profile.spotifyUrl,
      profile.appleMusicUrl,
      profile.facebookUrl,
      profile.snapchatUrl,
      profile.role,
      (profile.userRoles ?? []).join(','),
    ].join('\0');
    if (hydratedKey.current === key) return;
    hydratedKey.current = key;
    setDisplayName(profile.displayName || '');
    setUsername(profile.username || '');
    setRegion(profile.region ?? '');
    setSuggestLocalArtists(profile.suggestLocalArtists !== false);
    setBio(profile.bio ?? '');
    setHeadline(profile.headline ?? '');
    setLocationRegion(profile.locationRegion ?? '');
    setInstagramUrl(profile.instagramUrl ?? '');
    setTwitterUrl(profile.twitterUrl ?? '');
    setYoutubeUrl(profile.youtubeUrl ?? '');
    setTiktokUrl(profile.tiktokUrl ?? '');
    setWebsiteUrl(profile.websiteUrl ?? '');
    setSoundcloudUrl(profile.soundcloudUrl ?? '');
    setSpotifyUrl(profile.spotifyUrl ?? '');
    setAppleMusicUrl(profile.appleMusicUrl ?? '');
    setFacebookUrl(profile.facebookUrl ?? '');
    setSnapchatUrl(profile.snapchatUrl ?? '');
    if (profile.role && profile.role !== 'admin') {
      setSelectedRoles(makerRolesFromProfile(profile));
    }
  }, [profile]);

  // Debounced username availability check.
  useEffect(() => {
    const candidate = username.trim().toLowerCase();
    if (!candidate || candidate === (profile?.username ?? '').toLowerCase()) {
      setUsernameStatus('idle');
      return;
    }
    if (!/^[a-z0-9_.]{3,30}$/.test(candidate)) {
      setUsernameStatus('invalid');
      return;
    }
    setUsernameStatus('checking');
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const res = await usersApi.checkUsernameAvailable(candidate);
        if (!alive) return;
        setUsernameStatus(res.data?.available ? 'available' : 'taken');
      } catch {
        if (alive) setUsernameStatus('idle');
      }
    }, 400);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [username, profile?.username]);

  useEffect(() => {
    const userId = profile?.id;
    if (!userId) return;
    let mounted = true;
    const loadFollowData = async () => {
      setFollowLoading(true);
      try {
        const [countsRes, followersRes, followingRes, friendsRes] = await Promise.all([
          usersApi.getFollowCounts(userId),
          usersApi.getFollowers(userId, { limit: 100, offset: 0 }),
          usersApi.getFollowing(userId, { limit: 100, offset: 0 }),
          usersApi.getFriends(userId, { limit: 100, offset: 0 }),
        ]);
        if (!mounted) return;
        setFollowCounts({
          followers: countsRes.data?.followers ?? 0,
          following: countsRes.data?.following ?? 0,
        });
        setFollowers((followersRes.data?.items ?? []) as FollowListItem[]);
        setFollowing((followingRes.data?.items ?? []) as FollowListItem[]);
        setFriends((friendsRes.data?.items ?? []) as FollowListItem[]);
      } catch (err) {
        console.error('Failed to load follow lists', err);
      } finally {
        if (mounted) setFollowLoading(false);
      }
    };
    void loadFollowData();
    return () => {
      mounted = false;
    };
  }, [profile?.id]);

  const formatApiError = (err: unknown, fallback: string): string => {
    const data = (err as { response?: { data?: { message?: unknown } } })?.response
      ?.data?.message;
    if (typeof data === 'string' && data.trim()) return data.trim();
    if (Array.isArray(data)) {
      const parts = data.map((e) => String(e).trim()).filter(Boolean);
      if (parts.length) return parts.join(' ');
    }
    if (err instanceof Error && err.message) return err.message;
    return fallback;
  };

  const handleSave = async () => {
    setError(null);
    setSuccess(false);
    setIsSaving(true);

    try {
      const normalizedRegion = region.trim();
      const normalizedLocation = locationRegion.trim();
      const trimmedDisplayName = displayName.trim();
      if (!trimmedDisplayName) {
        setError('Display name cannot be empty.');
        setIsSaving(false);
        return;
      }
      const trimmedUsername = username.trim().toLowerCase();
      const usernameChanged =
        trimmedUsername !== (profile?.username ?? '').toLowerCase();
      if (usernameChanged) {
        if (!trimmedUsername || usernameStatus === 'invalid') {
          setError(
            'Username must be 3-30 characters using lowercase letters, numbers, underscores, or dots.',
          );
          setIsSaving(false);
          return;
        }
        if (usernameStatus === 'checking') {
          setError('Still checking username availability. Try again in a moment.');
          setIsSaving(false);
          return;
        }
        if (usernameStatus === 'taken') {
          setError('That username is already taken.');
          setIsSaving(false);
          return;
        }
      }
      const currentMakers = makerRolesFromProfile(profile);
      const rolesChanged =
        !isAdmin &&
        (currentMakers.length !== selectedRoles.length ||
          currentMakers.some((role) => !selectedRoles.includes(role)));

      if (rolesChanged) {
        if (
          selectedRoles.includes('artist') &&
          !currentMakers.includes('artist') &&
          currentMakers.length === 0
        ) {
          await usersApi.upgradeToArtist();
        }
        if (
          selectedRoles.includes('service_provider') &&
          !currentMakers.includes('service_provider')
        ) {
          await usersApi.upgradeToCatalyst();
        }
      }

      await usersApi.updateMe({
        displayName: trimmedDisplayName,
        username:
          usernameChanged && trimmedUsername ? trimmedUsername : undefined,
        // Region powers some legacy ranking/discovery paths; when users only set
        // Location, mirror it here to avoid forcing duplicate inputs.
        region: normalizedRegion || normalizedLocation || undefined,
        suggestLocalArtists,
        bio: bio.trim() || undefined,
        headline: headline.trim() || undefined,
        locationRegion: normalizedLocation || undefined,
        instagramUrl: instagramUrl.trim() || undefined,
        twitterUrl: twitterUrl.trim() || undefined,
        youtubeUrl: youtubeUrl.trim() || undefined,
        tiktokUrl: tiktokUrl.trim() || undefined,
        websiteUrl: websiteUrl.trim() || undefined,
        soundcloudUrl: soundcloudUrl.trim() || undefined,
        spotifyUrl: spotifyUrl.trim() || undefined,
        appleMusicUrl: appleMusicUrl.trim() || undefined,
        facebookUrl: facebookUrl.trim() || undefined,
        snapchatUrl: snapchatUrl.trim() || undefined,
        userRoles: rolesChanged ? selectedRoles : undefined,
      });
      formDirty.current = false;
      await refreshProfile();
      setSuccess(true);
      setTimeout(() => setSuccess(false), 3000);
    } catch (err: unknown) {
      setError(formatApiError(err, 'Failed to update profile'));
    } finally {
      setIsSaving(false);
    }
  };

  const ALLOWED_AVATAR_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
  const MAX_AVATAR_SIZE = 15 * 1024 * 1024; // 15MB

  const handleAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAvatarError(null);
    if (!ALLOWED_AVATAR_TYPES.includes(file.type)) {
      setAvatarError('Please choose a JPEG, PNG, or WebP image.');
      return;
    }
    if (file.size > MAX_AVATAR_SIZE) {
      setAvatarError('Image must be 15MB or smaller.');
      return;
    }
    setIsUploadingAvatar(true);
    try {
      await usersApi.uploadProfilePhoto(file);
      await refreshProfile();
    } catch (err) {
      const apiMessage = (
        err as { response?: { data?: { message?: string | string[] } }; message?: string }
      )?.response?.data?.message;
      const normalizedMessage = Array.isArray(apiMessage)
        ? apiMessage.join(', ')
        : apiMessage;
      setAvatarError(
        normalizedMessage ||
          (err instanceof Error ? err.message : 'Failed to upload profile picture'),
      );
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const handleRemovePhoto = async () => {
    setAvatarError(null);
    setIsUploadingAvatar(true);
    try {
      await usersApi.updateMe({ avatarUrl: '' });
      await refreshProfile();
    } catch (err) {
      setAvatarError(err instanceof Error ? err.message : 'Failed to remove photo');
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const handleSignOut = async () => {
    setIsSigningOut(true);
    try {
      await signOut();
      router.push('/');
    } finally {
      setIsSigningOut(false);
    }
  };

  const isCatalyst = hasServiceProviderCapability(profile);
  const isAdmin = profile?.role === 'admin';
  const socialLinks = [
    { label: 'Instagram', url: instagramUrl.trim() },
    { label: 'X', url: twitterUrl.trim() },
    { label: 'YouTube', url: youtubeUrl.trim() },
    { label: 'TikTok', url: tiktokUrl.trim() },
    { label: 'Website', url: websiteUrl.trim() },
    { label: 'SoundCloud', url: soundcloudUrl.trim() },
    { label: 'Spotify', url: spotifyUrl.trim() },
    { label: 'Apple Music', url: appleMusicUrl.trim() },
    { label: 'Facebook', url: facebookUrl.trim() },
    { label: 'Snapchat', url: snapchatUrl.trim() },
  ].filter((link) => link.url.length > 0);
  const roleLabel =
    profile?.role === 'admin'
      ? 'Admin'
      : makerRolesFromProfile(profile)
          .map((role) => roleDisplayLabel(role))
          .join(', ') || 'Listener';
  const ownPublicProfileHref =
    profile?.id && hasArtistCapability(profile)
      ? profile.role === 'service_provider'
        ? `/pro-networx/u/${profile.id}`
        : `/artist/${profile.id}`
      : null;
  const getPublicProfileHref = (userId: string, role: FollowListItem['role']) =>
    role === 'service_provider' ? `/pro-networx/u/${userId}` : `/artist/${userId}`;

  const handleUnfollow = async (targetUserId: string) => {
    setFollowMutatingId(targetUserId);
    try {
      await usersApi.unfollow(targetUserId);
      setFollowing((prev) => prev.filter((u) => u.id !== targetUserId));
      setFriends((prev) => prev.filter((u) => u.id !== targetUserId));
      // A former friend who still follows you becomes a "fan".
      setFollowers((prev) =>
        prev.map((u) =>
          u.id === targetUserId ? { ...u, relationship: 'fan' } : u,
        ),
      );
      setFollowCounts((prev) => ({
        ...prev,
        following: Math.max(0, (prev.following || 0) - 1),
      }));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to unfollow user',
      );
    } finally {
      setFollowMutatingId(null);
    }
  };

  return (
    <div className="max-w-2xl space-y-6">
      {hasArtistCapability(profile) && (
        <Card className="border-primary/30 bg-primary/5">
          <CardContent className="pt-6">
            <div className="flex items-start gap-4">
              <div className="text-4xl">🔴</div>
              <div className="flex-1">
                <h2 className="text-xl font-semibold text-foreground mb-1">Go Live</h2>
                <p className="text-muted-foreground text-sm mb-4">
                  Streaming requires admin approval. Request access, then manage your stream (title, category, start/stop) in Stream settings.
                </p>
                <Button size="lg" className="rounded-full bg-primary text-primary-foreground hover:opacity-90" asChild>
                  <a href="/stream-settings">Stream settings</a>
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="pt-6">
          <h2 className="text-xl font-semibold text-foreground mb-1">Profile Settings</h2>
          <p className="text-muted-foreground mb-6">Manage your account information</p>

          {error && (
            <Alert variant="destructive" className="mb-6">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {success && (
            <Alert className="mb-6">
              <AlertDescription>Profile updated successfully!</AlertDescription>
            </Alert>
          )}

          <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center">
            <div className="relative">
              <Avatar className="h-20 w-20">
                <AvatarImage src={profile?.avatarUrl ?? undefined} />
                <AvatarFallback className="text-2xl">👤</AvatarFallback>
              </Avatar>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/jpg,image/png,image/webp"
                className="sr-only"
                aria-label="Upload profile picture"
                onChange={handleAvatarChange}
                disabled={isUploadingAvatar}
              />
            </div>
            <div className="flex-1">
              <h3 className="font-medium text-foreground">{profile?.displayName || 'No name set'}</h3>
              {profile?.username && (
                <p className="text-sm text-muted-foreground">@{profile.username}</p>
              )}
              <p className="text-sm text-muted-foreground">{roleLabel}</p>
              <div className="flex flex-wrap gap-2 mt-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isUploadingAvatar}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {isUploadingAvatar ? 'Uploading...' : 'Change profile picture'}
                </Button>
                {profile?.avatarUrl && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isUploadingAvatar}
                    onClick={handleRemovePhoto}
                    className="text-muted-foreground"
                  >
                    Remove photo
                  </Button>
                )}
                {ownPublicProfileHref && (
                  <Button type="button" variant="secondary" size="sm" asChild>
                    <Link href={ownPublicProfileHref}>View my public profile</Link>
                  </Button>
                )}
              </div>
              {avatarError && (
                <p className="text-sm text-destructive mt-1">{avatarError}</p>
              )}
            </div>
          </div>

          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Email</Label>
              <Input type="email" value={user?.email || ''} disabled />
              <p className="text-xs text-muted-foreground">Email cannot be changed</p>
            </div>

            <div className="space-y-2">
              <Label>Display Name</Label>
              <Input
                value={displayName}
                onChange={(e) => {
                  markDirty();
                  setDisplayName(e.target.value);
                }}
                placeholder="Enter your display name"
              />
              <p className="text-xs text-muted-foreground">
                Unique. A taken display name can&apos;t be repeated or copied.
              </p>
            </div>

            <div className="space-y-2">
              <Label>Username</Label>
              <Input
                value={username}
                onChange={(e) => {
                  markDirty();
                  setUsername(e.target.value.toLowerCase());
                }}
                placeholder="your_handle"
                autoCapitalize="none"
                autoCorrect="off"
              />
              {usernameStatus === 'checking' && (
                <p className="text-xs text-muted-foreground">Checking availability…</p>
              )}
              {usernameStatus === 'available' && (
                <p className="text-xs text-green-600">@{username.trim()} is available</p>
              )}
              {usernameStatus === 'taken' && (
                <p className="text-xs text-destructive">That username is already taken.</p>
              )}
              {usernameStatus === 'invalid' && (
                <p className="text-xs text-destructive">
                  3-30 characters: lowercase letters, numbers, underscores, or dots.
                </p>
              )}
              {usernameStatus === 'idle' && (
                <p className="text-xs text-muted-foreground">
                  Unique @handle. Once it is taken, it can&apos;t be used again or copied.
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label>Headline</Label>
              <Input
                value={headline}
                onChange={(e) => {
                  markDirty();
                  setHeadline(e.target.value);
                }}
                placeholder="Short tagline (e.g. Producer, Photographer)"
              />
              <p className="text-xs text-muted-foreground">Shown on your profile and in discovery</p>
            </div>

            <div className="space-y-2">
              <Label>Location</Label>
              <Input
                value={locationRegion}
                onChange={(e) => {
                  markDirty();
                  setLocationRegion(e.target.value);
                }}
                placeholder="e.g. Atlanta, GA or London, UK"
              />
              <p className="text-xs text-muted-foreground">Used for discovery and &quot;Artists in your area&quot;</p>
            </div>

            <div className="flex items-center justify-between space-x-2 rounded-lg border border-border p-4">
              <div className="space-y-0.5">
                <Label className="text-base">Suggest artists in my area</Label>
                <p className="text-sm text-muted-foreground">Show local artist suggestions on the Competition page</p>
              </div>
              <Switch
                checked={suggestLocalArtists}
                onCheckedChange={(checked) => {
                  markDirty();
                  setSuggestLocalArtists(checked);
                }}
              />
            </div>

            {hasArtistCapability(profile) && (
              <div className="space-y-2">
                <Label>Bio</Label>
                <Textarea
                  value={bio}
                  onChange={(e) => {
                    markDirty();
                    setBio(e.target.value);
                  }}
                  placeholder="Tell prospectors about yourself..."
                  rows={4}
                  className="resize-y"
                />
                <p className="text-xs text-muted-foreground">Shown on your artist or provider profile</p>
              </div>
            )}

            {hasArtistCapability(profile) && (
              <div className="space-y-3 rounded-lg border border-border p-4">
                <Label>Social links</Label>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <Input
                    value={instagramUrl}
                    onChange={(e) => {
                      markDirty();
                      setInstagramUrl(e.target.value);
                    }}
                    placeholder="https://instagram.com/you, @you, or instagram.com/you"
                  />
                  <Input value={twitterUrl} onChange={(e) => { markDirty(); setTwitterUrl(e.target.value); }} placeholder="X / Twitter URL" />
                  <Input value={youtubeUrl} onChange={(e) => { markDirty(); setYoutubeUrl(e.target.value); }} placeholder="YouTube URL" />
                  <Input value={tiktokUrl} onChange={(e) => { markDirty(); setTiktokUrl(e.target.value); }} placeholder="TikTok URL" />
                  <Input value={soundcloudUrl} onChange={(e) => { markDirty(); setSoundcloudUrl(e.target.value); }} placeholder="SoundCloud URL" />
                  <Input value={spotifyUrl} onChange={(e) => { markDirty(); setSpotifyUrl(e.target.value); }} placeholder="Spotify URL" />
                  <Input value={appleMusicUrl} onChange={(e) => { markDirty(); setAppleMusicUrl(e.target.value); }} placeholder="Apple Music URL" />
                  <Input value={facebookUrl} onChange={(e) => { markDirty(); setFacebookUrl(e.target.value); }} placeholder="Facebook URL" />
                  <Input value={snapchatUrl} onChange={(e) => { markDirty(); setSnapchatUrl(e.target.value); }} placeholder="Snapchat URL" />
                  <Input value={websiteUrl} onChange={(e) => { markDirty(); setWebsiteUrl(e.target.value); }} placeholder="Website URL" />
                </div>
                <p className="text-xs text-muted-foreground">These links appear on your Spotify-style artist page.</p>
                {socialLinks.length > 0 && (
                  <div className="flex flex-wrap gap-3 pt-1">
                    {socialLinks.map((link) => (
                      <a
                        key={link.label}
                        href={link.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-sm underline text-primary"
                      >
                        {link.label}
                      </a>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="space-y-3">
              <Label>Account</Label>
              {!isAdmin ? (
                <div className="grid grid-cols-2 gap-2">
                  {MAKER_ROLE_OPTIONS.map((option) => {
                    const checked = selectedRoles.includes(option.id);
                    return (
                      <label
                        key={option.id}
                        className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            markDirty();
                            setSelectedRoles((current) =>
                              checked
                                ? current.filter((role) => role !== option.id)
                                : [...current, option.id],
                            );
                          }}
                        />
                        {option.label}
                      </label>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-lg border border-border bg-muted/30 px-4 py-3 text-foreground font-medium">
                  {roleLabel}
                </div>
              )}
              {!isAdmin && (
                <p className="text-sm text-muted-foreground">
                  Check Artist, Producer, Instrumentalist, or DJ. Leave them
                  off to stay a listener. Any of those roles can upload music.
                </p>
              )}
              {isCatalyst && (
                <p className="text-xs text-muted-foreground">You offer services on ProNetworx. Profile is managed there.</p>
              )}
            </div>

            <div className="space-y-2">
              <Label>Member Since</Label>
              <Input
                value={
                  profile?.createdAt
                    ? new Date(profile.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
                    : '—'
                }
                disabled
              />
              <p className="text-xs text-muted-foreground">Account creation date</p>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap justify-end gap-3 border-t border-border pt-6">
            <Button onClick={handleSave} disabled={isSaving} className="w-full sm:w-auto">
              {isSaving ? 'Saving...' : 'Save changes'}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-6">
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-lg font-semibold text-foreground">Social</h3>
              <p className="text-sm text-muted-foreground">
                Your public follow graph (Instagram-style).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <span>
                <span className="font-semibold text-foreground">{followCounts.followers}</span>{' '}
                <span className="text-muted-foreground">Followers</span>
              </span>
              <span>
                <span className="font-semibold text-foreground">{followCounts.following}</span>{' '}
                <span className="text-muted-foreground">Following</span>
              </span>
            </div>
          </div>

          {(() => {
            const fans = followers.filter((u) => u.relationship !== 'friend');
            const activeList =
              socialTab === 'friends'
                ? friends
                : socialTab === 'fans'
                  ? fans
                  : following;
            const tabs: Array<{ id: SocialTab; label: string; count: number }> = [
              { id: 'friends', label: 'Friends', count: friends.length },
              { id: 'fans', label: 'Fans', count: fans.length },
              { id: 'following', label: 'Following', count: following.length },
            ];
            const emptyText =
              socialTab === 'friends'
                ? 'No friends yet. When you and someone follow each other, you become friends.'
                : socialTab === 'fans'
                  ? 'No fans yet. Fans follow you without you following back.'
                  : 'You are not following anyone yet.';
            return (
              <>
                <div className="mb-3 flex gap-2">
                  {tabs.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setSocialTab(t.id)}
                      className={
                        socialTab === t.id
                          ? 'rounded-full bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground'
                          : 'rounded-full bg-muted px-3 py-1.5 text-sm text-muted-foreground hover:bg-muted/70'
                      }
                    >
                      {t.label} ({t.count})
                    </button>
                  ))}
                </div>

                <div className="rounded-lg border border-border p-3">
                  <div className="space-y-2 max-h-80 overflow-auto pr-1">
                    {followLoading && activeList.length === 0 ? (
                      <p className="text-sm text-muted-foreground">Loading...</p>
                    ) : activeList.length === 0 ? (
                      <p className="text-sm text-muted-foreground">{emptyText}</p>
                    ) : (
                      activeList.map((u) => (
                        <div
                          key={`${socialTab}-${u.id}`}
                          className="flex flex-col gap-2 rounded-md px-2 py-1.5 hover:bg-muted/50 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <Link
                            href={getPublicProfileHref(u.id, u.role)}
                            className="flex min-w-0 items-center gap-3 sm:flex-1"
                          >
                            <Avatar className="h-9 w-9">
                              <AvatarImage src={u.avatarUrl ?? undefined} />
                              <AvatarFallback>👤</AvatarFallback>
                            </Avatar>
                            <div className="min-w-0">
                              <p className="text-sm font-medium truncate">{u.displayName || 'Unnamed'}</p>
                              <p className="text-xs text-muted-foreground truncate">
                                {u.username ? `@${u.username}` : u.headline || '—'}
                              </p>
                            </div>
                          </Link>
                          {(socialTab === 'following' || socialTab === 'friends') && (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={followMutatingId === u.id}
                              onClick={() => void handleUnfollow(u.id)}
                              className="w-full shrink-0 sm:w-auto"
                            >
                              {followMutatingId === u.id ? '...' : 'Unfollow'}
                            </Button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </>
            );
          })()}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-6 space-y-4">
          <div>
            <div className="mb-1 flex gap-3">
              <button
                type="button"
                onClick={() => setPostsTab('posts')}
                className={`text-lg font-semibold ${postsTab === 'posts' ? 'text-foreground' : 'text-muted-foreground'}`}
              >
                Your posts
              </button>
              <button
                type="button"
                onClick={() => setPostsTab('tagged')}
                className={`text-lg font-semibold ${postsTab === 'tagged' ? 'text-foreground' : 'text-muted-foreground'}`}
              >
                Tagged
              </button>
            </div>
            <p className="text-sm text-muted-foreground">
              {postsTab === 'posts'
                ? 'Videos and photos you share on Feed show up here.'
                : 'Posts where someone tagged you.'}
            </p>
          </div>
          {myPostsLoading ? (
            <p className="text-sm text-muted-foreground">Loading posts…</p>
          ) : (postsTab === 'posts' ? myPosts : taggedPosts).length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {postsTab === 'posts'
                ? 'No posts yet. Share a video from Discover or post on Feed.'
                : 'No one has tagged you in a post yet.'}
            </p>
          ) : (
            <div className="grid grid-cols-3 gap-1 sm:gap-2">
              {(postsTab === 'posts' ? myPosts : taggedPosts).map((post) => (
                <div
                  key={post.id}
                  className="relative aspect-square overflow-hidden rounded-md bg-muted group"
                >
                  {post.mediaType === 'video' ? (
                    <video
                      src={post.imageUrl}
                      muted
                      playsInline
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  ) : (
                    <Image
                      src={post.imageUrl}
                      alt={post.caption || 'Post'}
                      fill
                      sizes="(max-width: 640px) 33vw, 200px"
                      className="object-cover"
                      unoptimized={/^https?:\/\//i.test(post.imageUrl)}
                    />
                  )}
                  {postsTab === 'posts' && (
                  <button
                    type="button"
                    className="absolute right-1 top-1 rounded bg-black/60 px-2 py-0.5 text-[10px] text-white opacity-0 transition group-hover:opacity-100"
                    onClick={async () => {
                      if (!window.confirm('Delete this post?')) return;
                      try {
                        await discoveryApi.deletePost(post.id);
                        setMyPosts((prev) => prev.filter((p) => p.id !== post.id));
                        toast.success('Post deleted');
                      } catch {
                        toast.error('Could not delete post');
                      }
                    }}
                  >
                    Delete
                  </button>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-3 pt-2">
            <Button variant="outline" asChild>
              <Link href="/social">Open Feed</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link href="/saved">Saved posts</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link href="/liked">Liked posts</Link>
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardContent className="pt-6">
          <div className="flex items-start gap-4">
            <div className="text-4xl">✨</div>
            <div className="flex-1">
              <div className="flex items-center gap-2 mb-1">
                <h3 className="text-lg font-semibold text-foreground">Creator Network</h3>
                {hasCreatorAccess ? (
                  <Badge className="bg-[var(--brand-pro)] text-black border border-black/10">PRO</Badge>
                ) : null}
              </div>
              <p className="text-muted-foreground text-sm mb-4">
                Unlock direct messages with other artists and providers. Subscribe to send and receive DMs.
              </p>
              {hasCreatorAccess === null ? (
                <span className="text-sm text-muted-foreground">Checking...</span>
              ) : hasCreatorAccess ? (
                <p className="text-sm text-green-600 font-medium">You have Creator Network access. You can send messages from Discover or Messages.</p>
              ) : (
                <Button
                  onClick={async () => {
                    setCreatorNetworkLoading(true);
                    try {
                      const res = await paymentsApi.createCreatorNetworkCheckoutSession();
                      const url = (res.data as { url?: string })?.url;
                      if (url) window.location.href = url;
                      else setError('Checkout is not configured. Contact support.');
                    } catch (e) {
                      setError(e instanceof Error ? e.message : 'Failed to start checkout');
                    } finally {
                      setCreatorNetworkLoading(false);
                    }
                  }}
                  disabled={creatorNetworkLoading}
                >
                  {creatorNetworkLoading ? 'Redirecting...' : 'Subscribe to Creator Network'}
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardContent className="pt-6">
          <h3 className="text-lg font-medium text-foreground mb-2">Sign Out</h3>
          <p className="text-muted-foreground text-sm mb-4">Sign out of your account on this device.</p>
          <Button variant="destructive" onClick={handleSignOut} disabled={isSigningOut}>
            {isSigningOut ? 'Signing out...' : 'Sign Out'}
          </Button>
        </CardContent>
      </Card>

      <p className="text-sm text-muted-foreground">
        <a href="/settings" className="underline hover:text-foreground">Settings and activity</a> — Account, notifications, security, and more.
      </p>

      <DeleteAccountCard />
    </div>
  );
}
