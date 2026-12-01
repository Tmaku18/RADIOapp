'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { useSearchParams } from 'next/navigation';
import { createClient, type RealtimeChannel } from '@supabase/supabase-js';
import { useAuth } from '@/contexts/AuthContext';
import { requireAccount } from '@/lib/require-account';
import { messagesApi, proNetworkSubscriptionApi, usersApi } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { DmPaywallCard } from '@/components/pro-networx/PaywallCard';
import { PRO_NETWORX_MESSAGING_BETA_PROMO } from '@/data/pro-networx-pricing';
import { ChatWallpaper } from '@/components/chat/ChatWallpaper';

interface ConversationSummary {
  otherUserId: string;
  otherDisplayName: string | null;
  otherAvatarUrl: string | null;
  otherRole?: string | null;
  lastMessageAt: string;
  lastMessagePreview: string | null;
  lastMessageFromMe: boolean;
  unreadCount: number;
  lastMessageType: 'text' | 'image' | 'video' | 'voice';
  lastMessageStatus: 'sent' | 'delivered' | 'read';
  /** Instagram-style message request (sender not followed, not accepted yet). */
  isRequest?: boolean;
}

interface SharedPostSnapshot {
  id: string;
  authorUserId: string;
  authorDisplayName: string | null;
  authorUsername: string | null;
  authorAvatarUrl: string | null;
  imageUrl: string;
  mediaType: 'image' | 'video';
  caption: string | null;
}

interface MessageRow {
  id: string;
  senderId: string;
  recipientId: string;
  body: string;
  createdAt: string;
  messageType: 'text' | 'image' | 'video' | 'voice' | 'post_share';
  mediaUrl: string | null;
  mediaMime: string | null;
  mediaDurationMs: number | null;
  replyToMessageId: string | null;
  editedAt: string | null;
  unsentAt: string | null;
  status: 'sent' | 'delivered' | 'read';
  reactions: Array<{ emoji: string; userId: string; createdAt: string }>;
  sharedPostId?: string | null;
  sharedPost?: SharedPostSnapshot | null;
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
const messagesRealtimeClient =
  supabaseUrl && supabaseAnonKey
    ? createClient(supabaseUrl, supabaseAnonKey)
    : null;

const STAMP_WIDTH = 84;

function formatStamp(dateString: string): { day: string; time: string } {
  const d = new Date(dateString);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.round((startOfToday.getTime() - startOfDay.getTime()) / 86_400_000);
  let day: string;
  if (diffDays === 0) day = 'Today';
  else if (diffDays === 1) day = 'Yesterday';
  else if (diffDays > 1 && diffDays < 7) day = d.toLocaleDateString([], { weekday: 'short' });
  else if (d.getFullYear() === now.getFullYear()) {
    day = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  } else {
    day = d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  }
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return { day, time };
}

function threadSignature(rows: MessageRow[]): string {
  return rows
    .map(
      (m) =>
        `${m.id}|${m.body}|${m.editedAt ?? ''}|${m.unsentAt ?? ''}|${(m.reactions ?? [])
          .map((r) => `${r.userId}:${r.emoji}`)
          .join(',')}`,
    )
    .join('\n');
}

function dmProfileHref(userId: string, role?: string | null) {
  return role === 'service_provider' ? `/pro-networx/u/${userId}` : `/artist/${userId}`;
}

function attachmentDurationMs(file: File): Promise<number | null> {
  if (!file.type.startsWith('video/') && !file.type.startsWith('audio/')) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const el = document.createElement(file.type.startsWith('video/') ? 'video' : 'audio');
    el.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(el.duration) ? el.duration * 1000 : null);
    };
    el.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    el.src = url;
  });
}

export default function MessagesPage() {
  const searchParams = useSearchParams();
  const withUserId =
    searchParams.get('with') ?? searchParams.get('to');
  const { profile } = useAuth();
  const myId = profile?.id ?? null;

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [inboxTab, setInboxTab] = useState<'chats' | 'requests'>('chats');
  const [accepting, setAccepting] = useState(false);
  const [search, setSearch] = useState('');
  const router = useRouter();
  const [selectedOther, setSelectedOther] = useState<{ userId: string; displayName: string | null; avatarUrl: string | null; role?: string | null } | null>(
    null,
  );
  const [messages, setMessages] = useState<MessageRow[]>([]);
  const [loadingConversations, setLoadingConversations] = useState(true);
  const [loadingThread, setLoadingThread] = useState(false);
  const [draft, setDraft] = useState('');
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [typingOther, setTypingOther] = useState(false);
  const [attachment, setAttachment] = useState<File | null>(null);
  const [recording, setRecording] = useState(false);
  const voiceRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canDm, setCanDm] = useState<boolean | null>(null);
  const [hasSubscription, setHasSubscription] = useState(false);
  const [messagingBetaFree, setMessagingBetaFree] = useState(true);
  const threadEndRef = useRef<HTMLDivElement>(null);
  const threadSignatureRef = useRef('');
  const [stampPull, setStampPull] = useState(0);
  const stampPullRef = useRef(0);
  const stampDrag = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origin: number;
    axis: 'undecided' | 'x' | 'y';
  } | null>(null);
  const stampFrame = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const typingChannelRef = useRef<RealtimeChannel | null>(null);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingSentAtRef = useRef<number>(0);

  const setPull = useCallback((value: number) => {
    const next = Math.max(0, Math.min(STAMP_WIDTH, value));
    stampPullRef.current = next;
    setStampPull(next);
  }, []);

  const hideStamps = useCallback(() => {
    if (stampFrame.current != null) cancelAnimationFrame(stampFrame.current);
    const start = stampPullRef.current;
    if (start <= 0) return;
    const t0 = performance.now();
    const step = (now: number) => {
      if (stampDrag.current?.axis === 'x') return;
      const t = Math.min(1, (now - t0) / 180);
      const eased = 1 - (1 - t) ** 3;
      setPull(start * (1 - eased));
      if (t < 1) stampFrame.current = requestAnimationFrame(step);
    };
    stampFrame.current = requestAnimationFrame(step);
  }, [setPull]);

  useEffect(() => () => {
    if (stampFrame.current != null) cancelAnimationFrame(stampFrame.current);
  }, []);

  const onStampPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (stampFrame.current != null) cancelAnimationFrame(stampFrame.current);
    stampDrag.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origin: stampPullRef.current,
      axis: 'undecided',
    };
  };

  const onStampPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = stampDrag.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (drag.axis === 'undecided') {
      if (Math.hypot(dx, dy) < 8) return;
      drag.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (drag.axis !== 'x') return;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (drag.axis !== 'x') return;
    setPull(drag.origin - dx);
  };

  const onStampPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = stampDrag.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const wasHorizontal = drag.axis === 'x';
    stampDrag.current = null;
    if (wasHorizontal) hideStamps();
  };

  const loadConversations = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoadingConversations(true);
    try {
      const res = await messagesApi.listConversations({ search: search.trim() || undefined });
      setConversations(res.data as ConversationSummary[]);
    } catch (e) {
      console.error('Failed to load conversations:', e);
      if (!opts?.silent) setConversations([]);
    } finally {
      if (!opts?.silent) setLoadingConversations(false);
    }
  }, [search]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadConversations();
    }, 300);
    return () => clearTimeout(timer);
  }, [loadConversations]);

  const loadThread = useCallback(
    async (otherUserId: string) => {
      if (!otherUserId) return;
      setLoadingThread(true);
      try {
        const res = await messagesApi.getThread(otherUserId, { limit: 100 });
        const rows = (res.data as MessageRow[]) ?? [];
        threadSignatureRef.current = threadSignature(rows);
        setMessages(rows);
        if (rows.length > 0) {
          const lastMessageId = rows[rows.length - 1]?.id;
          await messagesApi.markThreadRead(otherUserId, lastMessageId);
          loadConversations();
        }
      } catch (e) {
        console.error('Failed to load thread:', e);
        setMessages([]);
      } finally {
        setLoadingThread(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (searchParams.get('tab') === 'requests') setInboxTab('requests');
  }, [searchParams]);

  useEffect(() => {
    if (withUserId) {
      const conv = conversations.find((c) => c.otherUserId === withUserId);
      setSelectedOther({
        userId: withUserId,
        displayName: conv?.otherDisplayName ?? null,
        avatarUrl: conv?.otherAvatarUrl ?? null,
        role: conv?.otherRole ?? null,
      });
      if (!conv) {
        usersApi.getById(withUserId).then((r) => {
          const d = r.data as { displayName?: string | null; avatarUrl?: string | null; role?: string | null };
          setSelectedOther((prev) => (prev?.userId === withUserId ? { ...prev, displayName: d?.displayName ?? null, avatarUrl: d?.avatarUrl ?? null, role: d?.role ?? null } : prev));
        }).catch(() => {});
      }
    }
  }, [withUserId, conversations]);

  useEffect(() => {
    if (selectedOther?.userId) {
      loadThread(selectedOther.userId);
    }
  }, [selectedOther?.userId, loadThread]);

  useEffect(() => {
    if (!myId) {
      setCanDm(false);
      setHasSubscription(false);
      return;
    }
    let alive = true;
    proNetworkSubscriptionApi
      .getAccess()
      .then((res) => {
        if (!alive) return;
        const access = res.data;
        const betaFree = access?.messagingBetaFree !== false;
        const subscribed = !!access?.hasAccess;
        setMessagingBetaFree(betaFree);
        setHasSubscription(subscribed);
        // Prefer canMessage; fall open during beta if the field is missing.
        setCanDm(access?.canMessage ?? (subscribed || betaFree));
      })
      .catch(() => {
        if (!alive) return;
        // Fail open for beta messaging so a transient access check can't
        // block sending when the backend already allows it.
        setMessagingBetaFree(true);
        setHasSubscription(false);
        setCanDm(true);
      });
    return () => {
      alive = false;
    };
  }, [myId]);

  useEffect(() => {
    if (withUserId && conversations.length > 0) {
      const conv = conversations.find((c) => c.otherUserId === withUserId);
      if (conv && selectedOther?.userId === withUserId) {
        setSelectedOther((prev) => (prev ? { ...prev, displayName: conv.otherDisplayName, avatarUrl: conv.otherAvatarUrl, role: conv.otherRole } : null));
      }
    }
  }, [withUserId, conversations]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const refreshThreadSilent = useCallback(async (otherUserId: string) => {
    try {
      const res = await messagesApi.getThread(otherUserId, { limit: 100 });
      const rows = (res.data as MessageRow[]) ?? [];
      const signature = threadSignature(rows);
      if (signature === threadSignatureRef.current) return;
      threadSignatureRef.current = signature;
      setMessages(rows);
      const lastMessageId = rows[rows.length - 1]?.id;
      if (lastMessageId) {
        void messagesApi.markThreadRead(otherUserId, lastMessageId);
        void loadConversations({ silent: true });
      }
    } catch {
      // Keep the thread on screen if a background check fails.
    }
  }, [loadConversations]);

  useEffect(() => {
    if (!myId || !messagesRealtimeClient) return;
    const channel = messagesRealtimeClient
      .channel(`dm-user:${myId}`)
      .on('broadcast', { event: 'inbox' }, () => {
        void loadConversations({ silent: true });
        if (selectedOther?.userId) void refreshThreadSilent(selectedOther.userId);
      })
      .subscribe();
    channelRef.current = channel;
    return () => {
      void messagesRealtimeClient.removeChannel(channel);
      channelRef.current = null;
    };
  }, [myId, selectedOther?.userId, loadConversations, refreshThreadSilent]);

  useEffect(() => {
    if (!myId || !selectedOther?.userId || !messagesRealtimeClient) return;
    const pair = [myId, selectedOther.userId].sort().join('__');
    const channel = messagesRealtimeClient.channel(`dm-typing-${pair}`);
    channel
      .on('broadcast', { event: 'typing' }, (payload) => {
        const from = (payload.payload as { fromUserId?: string })?.fromUserId;
        if (!from || from === myId) return;
        setTypingOther(true);
        if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = setTimeout(() => setTypingOther(false), 1800);
      })
      .subscribe();
    typingChannelRef.current = channel;
    return () => {
      void messagesRealtimeClient.removeChannel(channel);
      typingChannelRef.current = null;
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = null;
      }
    };
  }, [myId, selectedOther?.userId]);

  useEffect(() => {
    if (!myId) return;
    const interval = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void loadConversations({ silent: true });
      if (selectedOther?.userId) void refreshThreadSilent(selectedOther.userId);
    }, 2000);
    return () => clearInterval(interval);
  }, [myId, selectedOther?.userId, loadConversations, refreshThreadSilent]);

  const resolveMessageType = (file: File): 'image' | 'video' | 'voice' => {
    if (file.type.startsWith('image/')) return 'image';
    if (file.type.startsWith('video/')) return 'video';
    return 'voice';
  };

  const uploadAttachment = async (file: File): Promise<{ mediaUrl: string; messageType: 'image' | 'video' | 'voice' }> => {
    const uploadUrl = await messagesApi.getUploadUrl({
      filename: file.name,
      contentType: file.type || 'application/octet-stream',
    });
    const { signedUrl, path, publicUrl } = uploadUrl.data as {
      signedUrl: string;
      path: string;
      publicUrl?: string;
    };
    setUploadProgress(10);
    const response = await fetch(signedUrl, {
      method: 'PUT',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    });
    if (!response.ok) {
      throw new Error(`Upload failed (${response.status})`);
    }
    setUploadProgress(90);
    const base = (supabaseUrl || '').replace(/\/$/, '');
    const mediaUrl =
      publicUrl || `${base}/storage/v1/object/public/dm-media/${path}`;
    return { mediaUrl, messageType: resolveMessageType(file) };
  };

  const handleSend = async () => {
    if (!requireAccount()) return;
    const body = draft.trim();
    if ((!body && !attachment) || !selectedOther || sending || canDm !== true) return;
    setSending(true);
    setError(null);
    try {
      let messagePayload: {
        body?: string;
        messageType?: 'text' | 'image' | 'video' | 'voice';
        mediaUrl?: string | null;
        mediaMime?: string | null;
        mediaDurationMs?: number | null;
      } = { body };
      if (attachment) {
        if (attachment.size > 25 * 1024 * 1024) {
          throw new Error('Messages can include files up to 25 MB.');
        }
        const duration = await attachmentDurationMs(attachment);
        if (duration != null && duration > 60_000) {
          throw new Error('Voice notes and videos in messages have to be a minute or less.');
        }
        const uploaded = await uploadAttachment(attachment);
        messagePayload = {
          ...messagePayload,
          messageType: uploaded.messageType,
          mediaUrl: uploaded.mediaUrl,
          mediaMime: attachment.type || null,
          mediaDurationMs: duration ?? null,
        };
      } else {
        messagePayload.messageType = 'text';
      }

      if (editingMessageId && body) {
        await messagesApi.editMessage(editingMessageId, body);
        setEditingMessageId(null);
      } else {
        await messagesApi.sendMessage(selectedOther.userId, messagePayload);
      }
      setDraft('');
      setAttachment(null);
      setUploadProgress(null);
      await loadThread(selectedOther.userId);
      await loadConversations();
    } catch (e: unknown) {
      const status = (e as { response?: { status?: number } })?.response?.status;
      if (status === 403) {
        setCanDm(false);
        setError(null);
      } else {
      setError((e as Error)?.message || 'Failed to send message');
      }
      setUploadProgress(null);
    } finally {
      setSending(false);
    }
  };

  const openConversation = (c: ConversationSummary) => {
    setSelectedOther({
      userId: c.otherUserId,
      displayName: c.otherDisplayName,
      avatarUrl: c.otherAvatarUrl,
      role: c.otherRole,
    });
    setError(null);
    setEditingMessageId(null);
  };

  const handleTyping = async () => {
    if (!selectedOther?.userId || !typingChannelRef.current || !myId) return;
    const now = Date.now();
    if (now - lastTypingSentAtRef.current < 1200) return;
    lastTypingSentAtRef.current = now;
    typingChannelRef.current.send({
      type: 'broadcast',
      event: 'typing',
      payload: { fromUserId: myId },
    });
    messagesApi.sendTyping(selectedOther.userId).catch(() => {});
  };

  const handleReact = async (messageId: string, emoji: string) => {
    try {
      await messagesApi.addReaction(messageId, emoji);
      if (selectedOther?.userId) await loadThread(selectedOther.userId);
    } catch {
      setError('Failed to react to message');
    }
  };

  const handleUnsend = async (messageId: string) => {
    try {
      await messagesApi.unsendMessage(messageId);
      if (selectedOther?.userId) await loadThread(selectedOther.userId);
    } catch {
      setError('Failed to unsend message');
    }
  };

  const selectedUnread = useMemo(() => {
    if (!selectedOther) return 0;
    return conversations.find((c) => c.otherUserId === selectedOther.userId)?.unreadCount ?? 0;
  }, [conversations, selectedOther]);

  const requestConversations = useMemo(
    () => conversations.filter((c) => c.isRequest === true),
    [conversations],
  );
  const chatConversations = useMemo(
    () => conversations.filter((c) => c.isRequest !== true),
    [conversations],
  );
  const visibleConversations = inboxTab === 'requests' ? requestConversations : chatConversations;

  const selectedIsRequest = useMemo(() => {
    if (!selectedOther) return false;
    return conversations.find((c) => c.otherUserId === selectedOther.userId)?.isRequest === true;
  }, [conversations, selectedOther]);

  const handleAcceptRequest = async () => {
    if (!selectedOther || accepting) return;
    setAccepting(true);
    try {
      await messagesApi.acceptConversation(selectedOther.userId);
      await loadConversations();
      setInboxTab('chats');
    } catch {
      setError('Failed to accept the message request');
    } finally {
      setAccepting(false);
    }
  };

  return (
    <div className="container max-w-4xl py-6">
      <div className="grid gap-4 md:grid-cols-[280px_1fr] min-h-[60vh]">
        <Card className="md:col-span-1 relative overflow-hidden rounded-2xl glass border-white/10">
          <ChatWallpaper />
          <CardContent className="relative z-10 p-0">
            <div className="p-2 border-b">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-semibold text-sm">DMs</h2>
                <Button type="button" size="sm" variant="outline" onClick={() => router.push('/find?intent=message')}>
                  New
                </Button>
              </div>
              <div className="mt-2 flex gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant={inboxTab === 'chats' ? 'default' : 'outline'}
                  className="flex-1"
                  onClick={() => setInboxTab('chats')}
                >
                  Chats
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={inboxTab === 'requests' ? 'default' : 'outline'}
                  className="flex-1"
                  onClick={() => setInboxTab('requests')}
                >
                  Requests{requestConversations.length > 0 ? ` (${requestConversations.length})` : ''}
                </Button>
              </div>
              <Input
                placeholder="Search messages..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="mt-2"
              />
            </div>
            {loadingConversations ? (
              <div className="p-4 text-center text-muted-foreground text-sm">Loading...</div>
            ) : visibleConversations.length === 0 ? (
              <div className="p-4 text-center text-muted-foreground text-sm">
                {inboxTab === 'requests'
                  ? "No message requests. DMs from people you don't follow show up here first."
                  : 'No conversations yet. Message someone from Discover or an artist profile.'}
              </div>
            ) : (
              <ul className="divide-y">
                {visibleConversations.map((c) => (
                  <li key={c.otherUserId}>
                    <div className={`w-full p-3 flex items-center gap-3 ${selectedOther?.userId === c.otherUserId ? 'bg-muted' : ''}`}>
                      <Link href={dmProfileHref(c.otherUserId, c.otherRole)} className="shrink-0" aria-label="View profile">
                      {c.otherAvatarUrl ? (
                        <Image src={c.otherAvatarUrl} alt="" width={40} height={40} className="rounded-full object-cover shrink-0" />
                      ) : (
                        <div className="w-10 h-10 rounded-full bg-muted shrink-0 flex items-center justify-center text-lg">👤</div>
                      )}
                      </Link>
                      <button
                        type="button"
                        onClick={() => openConversation(c)}
                        className="min-w-0 flex-1 text-left hover:opacity-80"
                      >
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-sm truncate">{c.otherDisplayName || 'Unknown'}</p>
                        <p className="text-xs text-muted-foreground truncate">{c.lastMessageFromMe ? 'You: ' : ''}{c.lastMessagePreview || 'No messages'}</p>
                      </div>
                      {c.unreadCount > 0 && (
                        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] text-primary-foreground">
                          {c.unreadCount}
                        </span>
                      )}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="relative flex flex-col min-h-[400px] overflow-hidden rounded-2xl glass border-white/10">
          <ChatWallpaper />
          <CardContent className="relative z-10 flex flex-col flex-1 p-0 min-h-0">
            {!selectedOther ? (
              <div className="flex-1 flex items-center justify-center text-muted-foreground p-6">
                Select a conversation or <Link href="/discover" className="text-primary underline ml-1">discover people</Link> to message.
              </div>
            ) : (
              <>
                <div className="p-3 border-b flex items-center gap-3">
                  <Link href={dmProfileHref(selectedOther.userId, selectedOther.role)} className="flex items-center gap-3 shrink-0">
                    {selectedOther.avatarUrl ? (
                      <Image src={selectedOther.avatarUrl} alt="" width={36} height={36} className="rounded-full object-cover" />
                    ) : (
                      <div className="w-9 h-9 rounded-full bg-muted flex items-center justify-center">👤</div>
                    )}
                    <span className="font-medium">{selectedOther.displayName || 'Unknown'}</span>
                  </Link>
                  <Button variant="ghost" size="sm" asChild>
                    <Link href={dmProfileHref(selectedOther.userId, selectedOther.role)}>View profile</Link>
                  </Button>
                  <div className="ml-auto text-xs text-muted-foreground">
                    {typingOther ? 'typing...' : selectedUnread > 0 ? `${selectedUnread} unread` : 'online'}
                  </div>
                </div>

                {selectedIsRequest && (
                  <div className="border-b bg-muted/60 p-3 flex flex-wrap items-center gap-3">
                    <p className="text-sm text-muted-foreground flex-1 min-w-48">
                      <span className="font-medium text-foreground">
                        {selectedOther.displayName || 'This user'}
                      </span>{' '}
                      wants to send you a message. Accept to move this chat to your DMs — replying also accepts.
                    </p>
                    <Button size="sm" onClick={handleAcceptRequest} disabled={accepting}>
                      {accepting ? 'Accepting…' : 'Accept request'}
                    </Button>
                  </div>
                )}

                <div
                  className="relative flex-1 min-h-0 overflow-hidden"
                  onPointerDown={onStampPointerDown}
                  onPointerMove={onStampPointerMove}
                  onPointerUp={onStampPointerUp}
                  onPointerCancel={onStampPointerUp}
                >
                <div
                  className={`h-full overflow-x-hidden overflow-y-auto py-4 min-h-0 ${stampPull > 0 ? 'select-none' : ''}`}
                  style={{
                    width: `calc(100% + ${STAMP_WIDTH}px)`,
                    transform: `translateX(-${stampPull}px)`,
                    touchAction: 'pan-y',
                  }}
                >
                  {loadingThread ? (
                    <div className="flex justify-center py-8 text-muted-foreground" style={{ width: `calc(100% - ${STAMP_WIDTH}px)` }}>Loading messages...</div>
                  ) : (
                    messages.map((msg) => {
                      const isMe = msg.senderId === myId;
                      const stamp = formatStamp(msg.createdAt);
                      return (
                        <div key={msg.id} className="mb-3 flex items-center pl-4">
                        <div className="min-w-0 pr-4" style={{ width: `calc(100% - ${STAMP_WIDTH}px)` }}>
                        <div className={`flex ${isMe ? 'justify-end' : 'justify-start'}`}>
                          <div className={`max-w-[80%] rounded-lg px-3 py-2 ${isMe ? 'bg-primary text-primary-foreground' : 'bg-muted'}`}>
                            {msg.unsentAt ? (
                              <p className="text-sm italic opacity-80">Message unsent</p>
                            ) : (
                              <>
                                {!!msg.body && <p className="text-sm whitespace-pre-wrap break-words">{msg.body}</p>}
                                {msg.messageType === 'post_share' && (
                                  msg.sharedPost ? (
                                    <Link
                                      href={`/pro-networx/explore/${msg.sharedPost.id}`}
                                      className="mt-2 block w-56 overflow-hidden rounded-md border border-black/10 bg-background text-foreground"
                                    >
                                      <div className="relative aspect-square w-full bg-muted">
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img
                                          src={msg.sharedPost.imageUrl}
                                          alt={msg.sharedPost.caption || 'Shared post'}
                                          className="h-full w-full object-cover"
                                        />
                                      </div>
                                      <div className="p-2">
                                        <p className="text-xs font-semibold truncate">
                                          {msg.sharedPost.authorUsername
                                            ? `@${msg.sharedPost.authorUsername}`
                                            : msg.sharedPost.authorDisplayName || 'Creator'}
                                        </p>
                                        {msg.sharedPost.caption && (
                                          <p className="text-xs text-muted-foreground line-clamp-2">
                                            {msg.sharedPost.caption}
                                          </p>
                                        )}
                                      </div>
                                    </Link>
                                  ) : (
                                    <p className="mt-2 text-xs italic opacity-80">
                                      Shared a post that is no longer available
                                    </p>
                                  )
                                )}
                                {msg.messageType !== 'text' && msg.messageType !== 'post_share' && msg.mediaUrl && (
                                  <>
                                    {msg.messageType === 'image' && (
                                       
                                      <img src={msg.mediaUrl} alt="" className="mt-2 max-h-52 rounded-md object-cover" />
                                    )}
                                    {msg.messageType === 'video' && (
                                      <video controls className="mt-2 max-h-56 rounded-md">
                                        <source src={msg.mediaUrl} />
                                      </video>
                                    )}
                                    {msg.messageType === 'voice' && (
                                      <audio controls className="mt-2 w-full">
                                        <source src={msg.mediaUrl} />
                                      </audio>
                                    )}
                                  </>
                                )}
                              </>
                            )}
                            {msg.reactions?.length > 0 && (
                              <div className="mt-1 flex flex-wrap gap-1">
                                {msg.reactions.map((r, idx) => (
                                  <span key={`${msg.id}-${r.userId}-${r.emoji}-${idx}`} className="rounded-full bg-black/10 px-2 py-0.5 text-xs">
                                    {r.emoji}
                                  </span>
                                ))}
                              </div>
                            )}
                            <div className="mt-1 flex items-center gap-2">
                              <button type="button" className="text-[11px] opacity-75 hover:opacity-100" onClick={() => handleReact(msg.id, '❤️')}>❤️</button>
                              <button type="button" className="text-[11px] opacity-75 hover:opacity-100" onClick={() => handleReact(msg.id, '🔥')}>🔥</button>
                              {isMe && !msg.unsentAt && msg.messageType === 'text' && (
                                <button
                                  type="button"
                                  className="text-[11px] opacity-75 hover:opacity-100"
                                  onClick={() => {
                                    setEditingMessageId(msg.id);
                                    setDraft(msg.body);
                                  }}
                                >
                                  Edit
                                </button>
                              )}
                              {isMe && !msg.unsentAt && (
                                <button type="button" className="text-[11px] opacity-75 hover:opacity-100" onClick={() => handleUnsend(msg.id)}>
                                  Unsend
                                </button>
                              )}
                              {isMe && msg.status === 'read' && (
                                <span className="text-[11px] opacity-80">Seen</span>
                              )}
                            </div>
                          </div>
                        </div>
                        </div>
                        <div className="flex w-[84px] shrink-0 flex-col justify-center pl-2 text-[11px] leading-tight whitespace-nowrap text-muted-foreground">
                          <span>{stamp.day}</span>
                          <span>{stamp.time}</span>
                        </div>
                        </div>
                      );
                    })
                  )}
                  <div ref={threadEndRef} />
                </div>
                </div>

                {error && <Alert variant="destructive" className="mx-4 mt-2"><AlertDescription>{error}</AlertDescription></Alert>}
                {canDm === false && selectedOther?.userId !== myId && (
                  <div className="mx-4 mt-2">
                    <DmPaywallCard caption="Direct messaging unlocks with a Pro-Networx subscription. You can still read this thread." />
                  </div>
                )}
                {canDm === true &&
                  messagingBetaFree &&
                  !hasSubscription &&
                  selectedOther?.userId !== myId && (
                  <div className="mx-4 mt-2">
                    <DmPaywallCard
                      softPromo
                      caption={PRO_NETWORX_MESSAGING_BETA_PROMO}
                    />
                  </div>
                )}

                <div className="p-3 border-t space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs text-muted-foreground">
                      {editingMessageId ? 'Editing message' : attachment ? `Attachment: ${attachment.name}` : ' '}
                    </div>
                    <div className="flex items-center gap-2">
                      {attachment && (
                        <Button size="sm" variant="ghost" onClick={() => setAttachment(null)}>
                          Remove file
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        Attach
                      </Button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*,video/*,audio/*"
                        className="hidden"
                        onChange={(e) => setAttachment(e.target.files?.[0] ?? null)}
                      />
                    </div>
                  </div>
                  {uploadProgress != null && (
                    <div className="h-1.5 rounded bg-muted">
                      <div className="h-1.5 rounded bg-primary transition-all" style={{ width: `${uploadProgress}%` }} />
                    </div>
                  )}
                  <div className="flex gap-2">
                  <Input
                    placeholder={editingMessageId ? 'Edit message...' : 'Type a message...'}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onInput={handleTyping}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleSend();
                      }
                    }}
                    className="flex-1"
                  />
                  <Button
                    type="button"
                    variant={recording ? 'default' : 'outline'}
                    onPointerDown={(event) => {
                      event.preventDefault();
                      if (recording || sending || canDm !== true) return;
                      void (async () => {
                        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
                        const rec = new MediaRecorder(stream);
                        voiceChunksRef.current = [];
                        rec.ondataavailable = (e) => {
                          if (e.data.size) voiceChunksRef.current.push(e.data);
                        };
                        rec.onstop = () => {
                          stream.getTracks().forEach((track) => track.stop());
                          const blob = new Blob(voiceChunksRef.current, { type: rec.mimeType || 'audio/webm' });
                          setAttachment(new File([blob], 'voice.webm', { type: blob.type || 'audio/webm' }));
                          setRecording(false);
                        };
                        voiceRecorderRef.current = rec;
                        rec.start();
                        setRecording(true);
                      })().catch(() => setRecording(false));
                    }}
                    onPointerUp={() => {
                      if (voiceRecorderRef.current?.state === 'recording') voiceRecorderRef.current.stop();
                    }}
                    onPointerLeave={() => {
                      if (voiceRecorderRef.current?.state === 'recording') voiceRecorderRef.current.stop();
                    }}
                  >
                    {recording ? 'Recording…' : 'Hold to talk'}
                  </Button>
                  <Button onClick={handleSend} disabled={(!draft.trim() && !attachment) || sending || canDm !== true}>
                    {sending ? 'Sending...' : 'Send'}
                  </Button>
                </div>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
