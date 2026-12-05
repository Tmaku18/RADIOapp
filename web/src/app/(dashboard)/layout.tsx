'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { GenreOnboardingDialog } from '@/components/onboarding/GenreOnboardingDialog';
import api, { notificationsApi, usersApi } from '@/lib/api';
import { hasArtistCapability } from '@/lib/roles';
import { clearGuestBrowse, isGuestBrowse } from '@/lib/guest';
import { ThemeToggle } from '@/components/theme/ThemeToggle';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar';
import { Separator } from '@/components/ui/separator';
import { HugeiconsIcon } from '@hugeicons/react';
import { ComputerSettingsIcon } from '@hugeicons/core-free-icons';
import {
  Building2,
  FileSearch,
  Flame,
  Headphones,
  ListMusic,
  Megaphone,
  MessageCircle,
  MessageSquare,
  Mic,
  Mic2,
  Music,
  Network,
  Rss,
  UploadCloud,
  type LucideIcon,
} from 'lucide-react';
import {
  DimensionNavCollapsible,
  DimensionNavSubLink,
  DimensionNavTab,
  DimensionSidebarLogoCard,
  DimensionSidebarUserFooter,
  MoreHorizontal,
  Shield,
} from '@/components/dimension/DimensionSidebarNav';

const SUPPORT_DISCORD_URL = 'https://discord.gg/a9S5m8fUJy';
type MainNavItem = { name: string; href: string; icon: LucideIcon; external?: boolean };

// Library is consolidated into Pro-Networx (its shell links back to
// /browse/saved); Rewards and Analytics live in the More section.
const listenerNavigation: MainNavItem[] = [
  { name: 'Radio', href: '/listen', icon: Music },
  { name: 'Pro-Radio', href: '/pro-radio', icon: ListMusic },
  { name: 'The Chat Room', href: '/room', icon: MessageSquare },
  { name: 'Pro-Networx', href: '/pro-networx/home', icon: Network },
  { name: 'DMs', href: '/messages', icon: MessageCircle },
  { name: 'Live DJ', href: '/dj', icon: Headphones },
  { name: 'Live Performances', href: '/performances', icon: Mic2 },
  { name: 'Studios', href: '/studios', icon: Building2 },
  { name: 'Feed', href: '/social', icon: Rss },
  { name: 'Discover', href: '/social/discover', icon: Flame },
  { name: 'Vote', href: '/competition', icon: Megaphone },
  { name: 'The Refinery', href: '/refinery', icon: FileSearch },
];

const artistNavigation: MainNavItem[] = [
  { name: 'Radio', href: '/listen', icon: Music },
  { name: 'Pro-Radio', href: '/pro-radio', icon: ListMusic },
  { name: 'The Chat Room', href: '/room', icon: MessageSquare },
  { name: 'Pro-Networx', href: '/pro-networx/home', icon: Network },
  { name: 'DMs', href: '/messages', icon: MessageCircle },
  { name: 'Live DJ', href: '/dj', icon: Headphones },
  { name: 'Live Performances', href: '/performances', icon: Mic2 },
  { name: 'Studios', href: '/studios', icon: Building2 },
  { name: 'Feed', href: '/social', icon: Rss },
  { name: 'Discover', href: '/social/discover', icon: Flame },
  { name: 'My Uploaded Songs', href: '/artist/songs', icon: UploadCloud },
  { name: 'The Refinery', href: '/refinery', icon: FileSearch },
];

// Dashboard is intentionally absent — the logo card at the top already
// links to /dashboard (Networx Home).
const moreNav = [
  { name: 'Profile', href: '/profile' },
  { name: 'Live', href: '/live' },
  { name: 'Rewards', href: '/yield' },
  { name: 'Help & Legal', href: '/help-legal' },
  { name: 'Settings', href: '/settings' },
];
const streamerNav = { name: 'Stream settings', href: '/stream-settings' };

const adminSubNavigation: {
  name: string;
  href: string;
  icon?: LucideIcon;
}[] = [
  { name: 'Online', href: '/admin/online' },
  { name: 'Songs', href: '/admin/songs' },
  { name: 'Lyrics', href: '/admin/lyrics' },
  { name: 'Users', href: '/admin/users' },
  { name: 'Swipe', href: '/admin/swipe' },
  { name: 'Queue', href: '/admin/queue' },
  { name: 'DJ Booth', href: '/admin/dj-booth', icon: Mic },
  { name: 'Streamers', href: '/admin/streamers' },
  { name: 'Feed', href: '/admin/feed' },
  { name: 'Reports', href: '/admin/reports' },
  { name: 'Free Rotation', href: '/admin/free-rotation' },
  { name: 'Listen', href: '/listen' },
];

/**
 * Auto-collapse the mobile sidebar overlay whenever the route changes, so
 * tapping a tab takes you straight to the page instead of leaving the menu
 * covering the screen. (Must live inside SidebarProvider to read its context.)
 */
function AutoCollapseSidebarOnNavigate() {
  const pathname = usePathname();
  const { isMobile, setOpenMobile } = useSidebar();
  useEffect(() => {
    if (isMobile) setOpenMobile(false);
  }, [pathname, isMobile, setOpenMobile]);
  return null;
}

// Flattened nav for page title lookup
function getPageTitle(pathname: string): string {
  if (pathname.startsWith('/browse/saved')) return 'Library';
  if (pathname.startsWith('/admin/songs')) return 'Songs';
  if (pathname.startsWith('/admin/lyrics')) return 'Lyrics';
  if (pathname.startsWith('/admin/users')) return 'Users';
  if (pathname.startsWith('/admin/swipe')) return 'Swipe';
  if (pathname.startsWith('/admin/queue')) return 'Queue';
  if (pathname.startsWith('/admin/streamers')) return 'Streamers';
  if (pathname.startsWith('/admin/feed')) return 'Feed';
  if (pathname.startsWith('/admin/reports')) return 'Reports';
  if (pathname.startsWith('/admin/fallback')) return 'Free Rotation';
  if (pathname.startsWith('/admin/free-rotation')) return 'Free Rotation';
  if (pathname.startsWith('/admin')) return 'Admin';
  if (pathname.startsWith('/browse')) return 'Discover';
  if (pathname.startsWith('/discover')) return 'Discover';
  if (pathname.startsWith('/social/discover')) return 'Discover';
  if (pathname.startsWith('/social')) return 'Feed';
  if (pathname.startsWith('/messages')) return 'DMs';
  if (pathname.startsWith('/dashboard')) return 'Dashboard';
  if (pathname.startsWith('/listen')) return 'Radio';
  if (pathname.startsWith('/pro-radio')) return 'Pro-Radio';
  if (pathname.startsWith('/dj')) return 'Live DJ';
  if (pathname.startsWith('/performances')) return 'Live Performances';
  if (pathname.startsWith('/yield')) return 'Rewards';
  if (pathname.startsWith('/refinery')) return 'The Refinery';
  if (pathname.startsWith('/profile')) return 'Profile';
  if (pathname.startsWith('/live')) return 'Live';
  if (pathname.startsWith('/stream-settings')) return 'Stream settings';
  if (pathname.startsWith('/help-legal')) return 'Help & Legal';
  if (pathname.startsWith('/settings')) return 'Settings';
  if (pathname === '/artist' || pathname.startsWith('/artist/songs')) return 'My Uploaded Songs';
  if (pathname.startsWith('/artist/upload')) return 'Upload';
  if (pathname.startsWith('/artist/credits')) return 'Placements';
  if (pathname.startsWith('/artist/stats')) return 'Analytics';
  if (pathname.startsWith('/artist/live-services')) return 'Live services';
  if (pathname.startsWith('/artist/services')) return 'Pro-Networx';
  if (pathname.startsWith('/competition')) return 'Vote';
  if (pathname.startsWith('/job-board')) return 'Pro-Networx';
  if (pathname.startsWith('/apply')) return 'Apply for Artist';
  if (pathname.match(/^\/artist\/[^/]+$/)) return 'Artist';
  return 'Dashboard';
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const isListenPage = pathname.startsWith('/listen');
  const router = useRouter();
  const { user, profile, loading, signOut, refreshProfile, pendingProfileSetup } =
    useAuth();
  const [guest, setGuest] = useState(false);
  const [guestChecked, setGuestChecked] = useState(false);
  const [adminRoleHint, setAdminRoleHint] = useState(false);
  const [showGenreOnboarding, setShowGenreOnboarding] = useState(false);
  // Confirmed admin hint must override stale profile.role values.
  const effectiveRole = adminRoleHint ? 'admin' : profile?.role;
  const isArtistMode = hasArtistCapability(effectiveRole);
  const brandMode: 'listener' | 'artist' = isArtistMode ? 'artist' : 'listener';

  // Refetch profile when dashboard loads so role changes (e.g. admin grant) appear without sign-out
  const hasRefetched = React.useRef(false);
  useEffect(() => {
    if (user && !loading && !hasRefetched.current) {
      hasRefetched.current = true;
      refreshProfile();
    }
  }, [user, loading, refreshProfile]);

  useEffect(() => {
    setGuest(isGuestBrowse());
    setGuestChecked(true);
  }, [pathname, user]);

  useEffect(() => {
    if (user) {
      clearGuestBrowse();
      setGuest(false);
    }
  }, [user]);

  useEffect(() => {
    if (!guestChecked || loading) return;
    if (!user && !isGuestBrowse()) {
      router.push('/login?redirect=' + encodeURIComponent(pathname));
    }
  }, [guestChecked, loading, user, router, pathname, guest]);

  useEffect(() => {
    if (!user || guest) return;
    const screen = getPageTitle(pathname);
    let stopped = false;
    const send = () => {
      if (stopped) return;
      void api.post('/presence', { screen, platform: 'web' }).catch(() => {});
    };
    send();
    const id = window.setInterval(send, 25000);
    return () => {
      stopped = true;
      window.clearInterval(id);
    };
  }, [user, guest, pathname]);

  // Fallback role hint: if profile is delayed/missing, still unlock admin UI for allowlisted admins.
  useEffect(() => {
    let cancelled = false;
    if (!user) {
      setAdminRoleHint(false);
      return;
    }
    if (profile?.role === 'admin') {
      setAdminRoleHint(true);
      return;
    }
    const check = async () => {
      try {
        const res = await usersApi.checkAdmin();
        if (!cancelled) setAdminRoleHint(!!res.data?.isAdmin);
      } catch {
        // Keep previous hint value on transient auth/network failures.
      }
    };
    void check();
    const retry = setInterval(() => {
      void check();
    }, 60000);
    return () => {
      cancelled = true;
      clearInterval(retry);
    };
  }, [user, profile?.role]);

  const [isSigningOut, setIsSigningOut] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);

  // Persist the real profile role only — never the client-side admin hint.
  useEffect(() => {
    if (typeof document === 'undefined' || !profile?.role) return;
    const role = profile.role.toLowerCase();
    document.cookie = `user_role=${role}; path=/; max-age=${60 * 60 * 24 * 7}; samesite=lax`;
  }, [profile?.role]);

  useEffect(() => {
    if (loading || pendingProfileSetup || !profile) {
      setShowGenreOnboarding(false);
      return;
    }
    if (profile.role === 'admin' || profile.genreOnboardingCompletedAt) {
      setShowGenreOnboarding(false);
      return;
    }
    const createdMs = new Date(profile.createdAt).getTime();
    if (!Number.isFinite(createdMs)) return;
    const maxAccountAgeMs = 30 * 24 * 60 * 60 * 1000;
    if (Date.now() - createdMs > maxAccountAgeMs) {
      setShowGenreOnboarding(false);
      return;
    }
    setShowGenreOnboarding(true);
  }, [loading, pendingProfileSetup, profile]);

  useEffect(() => {
    if (user && profile) {
      const fetchUnreadCount = async () => {
        try {
          const response = await notificationsApi.getUnreadCount();
          const count = response?.data?.count;
          setUnreadCount(typeof count === 'number' ? count : 0);
        } catch {
          setUnreadCount(0);
        }
      };
      fetchUnreadCount();
      const interval = setInterval(fetchUnreadCount, 60000);

      const onNotificationsCleared = () => setUnreadCount(0);
      const onNotificationsChanged = () => {
        void fetchUnreadCount();
      };
      window.addEventListener('notifications-cleared', onNotificationsCleared);
      window.addEventListener('notifications-changed', onNotificationsChanged);

      return () => {
        clearInterval(interval);
        window.removeEventListener('notifications-cleared', onNotificationsCleared);
        window.removeEventListener('notifications-changed', onNotificationsChanged);
      };
    }
  }, [user, profile]);

  useEffect(() => {
    if (pathname.startsWith('/admin')) {
      setAdminOpen(true);
    }
  }, [pathname]);

  const handleSignOut = async () => {
    setIsSigningOut(true);
    try {
      await signOut();
      clearGuestBrowse();
      setGuest(false);
      router.push('/');
    } finally {
      setIsSigningOut(false);
    }
  };

  if (!guestChecked || (loading && !user && !guest)) {
    return null;
  }

  if (!user && !guest) {
    return null;
  }

  const navItems = isArtistMode ? artistNavigation : listenerNavigation;
  const activeHref = navItems
    .filter(
      (it) =>
        pathname === it.href ||
        (it.href !== '/dashboard' && pathname.startsWith(`${it.href}/`)),
    )
    .reduce<string | null>(
      (best, it) => (best && best.length >= it.href.length ? best : it.href),
      null,
    );

  return (
    <div
      data-brand={brandMode}
      data-dimension
      data-clears-player-bar=""
      className={isListenPage ? 'h-svh overflow-hidden relative' : 'min-h-screen relative'}
    >
      <div className="pointer-events-none fixed inset-0 z-0 cyber-grid opacity-[0.04]" aria-hidden />
      <SidebarProvider
        style={
          {
            '--sidebar-width': '17.5rem',
            '--sidebar-width-icon': '5rem',
          } as React.CSSProperties
        }
        className={isListenPage ? 'h-svh overflow-hidden relative z-10' : 'relative z-10'}
      >
        <AutoCollapseSidebarOnNavigate />
        <Sidebar
          variant="floating"
          collapsible="icon"
          className="[&_[data-slot=sidebar-inner]]:glass-strong [&_[data-slot=sidebar-inner]]:rounded-3xl [&_[data-slot=sidebar-inner]]:border [&_[data-slot=sidebar-inner]]:border-white/10 [&_[data-slot=sidebar-inner]]:shadow-none [&_[data-mobile=true]]:glass-strong [&_[data-mobile=true]]:border-white/10"
        >
          <SidebarHeader className="p-3 pb-2">
            <DimensionSidebarLogoCard />
          </SidebarHeader>

          <SidebarContent className="px-2 overflow-y-auto">
            <nav className="space-y-1">
              {navItems.map((item) => (
                <DimensionNavTab
                  key={item.name}
                  href={item.href}
                  label={item.name}
                  icon={item.icon}
                  isActive={activeHref === item.href}
                  external={item.external}
                  signalRadioIntent={item.href === '/listen'}
                  testId={`sidebar-tab-${item.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
                />
              ))}

              <DimensionNavCollapsible
                title="More"
                icon={MoreHorizontal}
                open={moreOpen}
                onToggle={() => setMoreOpen((v) => !v)}
              >
                {moreNav.map((item) => (
                  <DimensionNavSubLink
                    key={item.name}
                    href={item.href}
                    label={item.name}
                    isActive={
                      pathname === item.href || pathname.startsWith(`${item.href}/`)
                    }
                  />
                ))}
                {hasArtistCapability(effectiveRole) && (
                  <DimensionNavSubLink
                    href={streamerNav.href}
                    label={streamerNav.name}
                    isActive={pathname.startsWith(streamerNav.href)}
                  />
                )}
                <DimensionNavSubLink
                  href="/artist/upload"
                  label="Upload"
                  isActive={pathname.startsWith('/artist/upload')}
                />
                {hasArtistCapability(effectiveRole) && (
                  <>
                    <DimensionNavSubLink
                      href="/artist/songs"
                      label="My Uploaded Songs"
                      isActive={pathname.startsWith('/artist/songs')}
                    />
                    <DimensionNavSubLink
                      href="/artist/stats"
                      label="Analytics"
                      isActive={pathname.startsWith('/artist/stats')}
                    />
                    <DimensionNavSubLink
                      href="/artist/payouts"
                      label="Payouts"
                      isActive={pathname.startsWith('/artist/payouts')}
                    />
                    <DimensionNavSubLink
                      href="/artist/live-services"
                      label="Live services"
                      isActive={pathname.startsWith('/artist/live-services')}
                    />
                    {profile?.id && (
                      <DimensionNavSubLink
                        href={`/artist/${profile.id}`}
                        label="My profile"
                        isActive={
                          pathname.startsWith(`/artist/${profile.id}`) ||
                          pathname.startsWith(`/pro-networx/u/${profile.id}`)
                        }
                      />
                    )}
                    <DimensionNavSubLink
                      href="/find"
                      label="Find people"
                      isActive={pathname.startsWith('/find')}
                    />
                  </>
                )}
              </DimensionNavCollapsible>

              {effectiveRole === 'admin' && (
                <DimensionNavCollapsible
                  title="Admin"
                  icon={Shield}
                  open={adminOpen}
                  onToggle={() => setAdminOpen((v) => !v)}
                >
                  <DimensionNavSubLink
                    href="/admin"
                    label="Overview"
                    isActive={pathname === '/admin'}
                  />
                  {adminSubNavigation.map((item) => (
                    <DimensionNavSubLink
                      key={item.name}
                      href={item.href}
                      label={item.name}
                      icon={item.icon}
                      isActive={pathname.startsWith(item.href)}
                      signalRadioIntent={item.href === '/listen'}
                    />
                  ))}
                </DimensionNavCollapsible>
              )}
            </nav>
          </SidebarContent>

          <SidebarFooter className="p-3 pb-20 md:pb-3">
            {user ? (
            <DimensionSidebarUserFooter
              displayName={profile?.displayName || user.email || 'User'}
              roleLabel={effectiveRole || 'member'}
              avatarUrl={profile?.avatarUrl}
              emailFallback={user.email}
              isSigningOut={isSigningOut}
              onSignOut={() => void handleSignOut()}
              supportUrl={SUPPORT_DISCORD_URL}
            />
            ) : (
              <Link
                href={`/login?redirect=${encodeURIComponent(pathname)}`}
                className="flex w-full items-center justify-center rounded-full bg-cyan-400 px-4 py-2 text-xs font-bold uppercase tracking-wider text-black"
              >
                Sign in
              </Link>
            )}
          </SidebarFooter>
        </Sidebar>

      <SidebarInset
        className={`bg-transparent ${isListenPage ? 'h-svh overflow-hidden' : ''}`}
      >
        <header
          className="flex shrink-0 items-center gap-2 border-b border-white/10 px-4 md:px-8 glass-strong dimension-chrome dim-text relative pt-[env(safe-area-inset-top,0px)]"
          style={{ minHeight: 'calc(4rem + env(safe-area-inset-top, 0px))' }}
        >
          <div className="neon-line absolute bottom-0 left-0 right-0" aria-hidden />
          <SidebarTrigger className="-ml-1" />
          <Separator orientation="vertical" className="mr-2 h-4" />
          <h1 className="text-xl font-semibold text-foreground truncate">
            {getPageTitle(pathname)}
          </h1>

          <div className="ml-auto flex items-center gap-2">
            <Link
              href={user ? '/artist/upload' : `/login?redirect=${encodeURIComponent('/artist/upload')}`}
              className="inline-flex items-center justify-center px-4 py-2 rounded-full bg-cyan-400 text-black font-dim-mono text-[10px] tracking-[0.2em] uppercase font-bold glow-cyan hover:bg-white transition-colors"
            >
              Upload
            </Link>

            <ThemeToggle triggerClassName="chrome-icon-button" />

            <Link
              href="/notifications"
              className="relative inline-flex h-9 w-9 items-center justify-center rounded-md border border-white/10 bg-black/40 hover:border-cyan-400/40 transition-colors"
            >
              <span className="chrome-icon text-sm">🔔</span>
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 bg-cyan-400 text-black text-[10px] rounded-full flex items-center justify-center font-dim-mono font-bold ring-2 ring-black">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </Link>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" className="chrome-icon-button">
                  <HugeiconsIcon icon={ComputerSettingsIcon} strokeWidth={2} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuLabel>Account</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <a
                    href={SUPPORT_DISCORD_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <span className="chrome-icon mr-2 text-xs">🛟</span>
                    Support
                  </a>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handleSignOut} disabled={isSigningOut}>
                  <span className="chrome-icon mr-2 text-xs">{isSigningOut ? '⏳' : '🚪'}</span>
                  {isSigningOut ? 'Signing out...' : 'Sign Out'}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <div
          className={`flex-1 min-h-0 bg-transparent flex flex-col ${
            isListenPage
              ? 'overflow-hidden p-0 pb-0'
              : 'overflow-auto p-4 sm:p-6 md:p-8 pb-[var(--now-playing-bar-height)]'
          }`}
        >
          {children}
        </div>
      </SidebarInset>
      </SidebarProvider>
      {profile && (
        <GenreOnboardingDialog
          open={showGenreOnboarding}
          userId={profile.id}
          onCompleted={() => {
            setShowGenreOnboarding(false);
            void refreshProfile();
          }}
        />
      )}
    </div>
  );
}
