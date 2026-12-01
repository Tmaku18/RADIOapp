import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import '../../core/auth/auth_service.dart';
import '../../core/auth/require_account.dart';
import '../../core/navigation/app_routes.dart';
import '../../core/models/messages_models.dart';
import '../../core/models/user.dart' as app_user;
import '../../core/services/api_service.dart';
import '../../core/services/messages_service.dart';
import '../../core/constants/pro_networx_pricing.dart';
import '../../core/services/pro_networx_service.dart';
import '../../core/theme/networx_extensions.dart';
import '../../widgets/dimension/dimension_widgets.dart';
import '../pro_networx/widgets/pro_network_paywall_sheet.dart';
import 'dm_video_bubble.dart';
import '../../widgets/safety/report_block_sheet.dart';
import '../../widgets/states/app_states.dart';

class MessagesScreen extends StatefulWidget {
  /// 0 = Chats, 1 = Requests.
  final int initialTab;

  const MessagesScreen({super.key, this.initialTab = 0});

  @override
  State<MessagesScreen> createState() => _MessagesScreenState();
}

class _MessagesScreenState extends State<MessagesScreen> {
  final MessagesService _service = MessagesService();
  bool _loading = true;
  List<ConversationSummary> _conversations = const [];
  app_user.User? _me;
  int _tab = 0; // 0 = Chats, 1 = Requests
  Timer? _liveTimer;
  RealtimeChannel? _liveChannel;

  List<ConversationSummary> get _chats =>
      _conversations.where((c) => !c.isRequest).toList();
  List<ConversationSummary> get _requests =>
      _conversations.where((c) => c.isRequest).toList();

  @override
  void initState() {
    super.initState();
    _tab = widget.initialTab == 1 ? 1 : 0;
    _load();
    _liveTimer = Timer.periodic(const Duration(seconds: 3), (_) {
      unawaited(_load(showLoading: false));
    });
  }

  @override
  void dispose() {
    _liveTimer?.cancel();
    final channel = _liveChannel;
    _liveChannel = null;
    if (channel != null) {
      unawaited(Supabase.instance.client.removeChannel(channel));
    }
    super.dispose();
  }

  void _listenForInbox(String userId) {
    if (_liveChannel != null || userId.isEmpty) return;
    try {
      final channel = Supabase.instance.client.channel('dm-user:$userId');
      _liveChannel = channel;
      channel.onBroadcast(
        event: 'inbox',
        callback: (_) => unawaited(_load(showLoading: false)),
      ).subscribe();
    } catch (_) {}
  }

  Future<void> _load({bool showLoading = true}) async {
    if (showLoading && mounted) setState(() => _loading = true);
    try {
      final auth = Provider.of<AuthService>(context, listen: false);
      // Ensure auth token is set before calling messages endpoints.
      final me = await auth.getUserProfile();
      final conv = await _service.listConversations();
      if (!mounted) return;
      setState(() {
        _me = me;
        _conversations = conv;
      });
      if (me != null) _listenForInbox(me.id);
    } finally {
      if (mounted && showLoading) setState(() => _loading = false);
    }
  }

  Widget _buildEmptyState(NetworxSurfaces surfaces) {
    final isRequests = _tab == 1;
    return EmptyState(
      title: isRequests ? 'No message requests' : 'No conversations yet',
      message: isRequests
          ? 'DMs from people you don\'t follow show up here first.'
          : 'Message someone from Discover or an artist profile.',
      illustrationAsset: 'assets/images/illustrations/empty-messages.jpg',
    );
  }

  Widget _buildConversationTile(
    ConversationSummary c,
    NetworxSurfaces surfaces,
    ColorScheme scheme,
  ) {
    return Card(
      child: ListTile(
        leading: c.otherAvatarUrl != null
            ? CircleAvatar(
                backgroundImage: CachedNetworkImageProvider(c.otherAvatarUrl!),
              )
            : const CircleAvatar(child: Text('👤')),
        title: Text(c.otherDisplayName ?? 'Unknown'),
        subtitle: Text(
          (c.lastMessageFromMe ? 'You: ' : '') +
              (c.lastMessagePreview ?? 'No messages'),
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(color: surfaces.textSecondary),
        ),
        trailing: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            Text(
              _formatTime(c.lastMessageAt),
              style: TextStyle(color: surfaces.textMuted),
            ),
            if (c.unreadCount > 0) ...[
              const SizedBox(height: 4),
              Container(
                padding:
                    const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                decoration: BoxDecoration(
                  color: scheme.primary,
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  '${c.unreadCount}',
                  style: TextStyle(
                    color: scheme.onPrimary,
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
            ],
          ],
        ),
        onTap: _me == null
            ? null
            : () {
                Navigator.pushNamed(
                  context,
                  AppRoutes.thread,
                  arguments: {
                    'myUserId': _me!.id,
                    'otherUserId': c.otherUserId,
                    'otherDisplayName': c.otherDisplayName,
                    'isRequest': c.isRequest,
                  },
                ).then((_) => _load());
              },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final surfaces = context.networxSurfaces;
    final scheme = Theme.of(context).colorScheme;
    final visible = _tab == 1 ? _requests : _chats;
    return DimensionScreenShell(
      title: 'DMs',
      showNeonLine: true,
      backdrop: const ChatBackdrop(),
      loading: _loading,
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 12, 12, 4),
            child: SegmentedButton<int>(
              segments: [
                const ButtonSegment(value: 0, label: Text('Chats')),
                ButtonSegment(
                  value: 1,
                  label: Text(
                    _requests.isEmpty
                        ? 'Requests'
                        : 'Requests (${_requests.length})',
                  ),
                ),
              ],
              selected: {_tab},
              onSelectionChanged: (sel) =>
                  setState(() => _tab = sel.first),
              showSelectedIcon: false,
            ),
          ),
          Expanded(
            child: RefreshIndicator(
              onRefresh: () => _load(showLoading: false),
              child: visible.isEmpty
                ? ListView(
                    physics: const AlwaysScrollableScrollPhysics(),
                    children: [
                      SizedBox(
                        height: 360,
                        child: _buildEmptyState(surfaces),
                      ),
                    ],
                  )
                : ListView.separated(
                    physics: const AlwaysScrollableScrollPhysics(),
                    padding: const EdgeInsets.all(12),
                    itemCount: visible.length,
                    separatorBuilder: (_, index) => const SizedBox(height: 8),
                    itemBuilder: (context, i) =>
                        _buildConversationTile(visible[i], surfaces, scheme),
                  ),
            ),
          ),
        ],
      ),
    );
  }
}

class ThreadScreen extends StatefulWidget {
  final String myUserId;
  final String otherUserId;
  final String? otherDisplayName;

  /// True when this chat is still a pending message request for the viewer.
  final bool isRequest;

  const ThreadScreen({
    super.key,
    required this.myUserId,
    required this.otherUserId,
    required this.otherDisplayName,
    this.isRequest = false,
  });

  @override
  State<ThreadScreen> createState() => _ThreadScreenState();
}

class _ThreadScreenState extends State<ThreadScreen>
    with SingleTickerProviderStateMixin {
  static const _stampWidth = 84.0;

  final MessagesService _service = MessagesService();
  final ProNetworxService _proNetworx = ProNetworxService();
  final TextEditingController _draft = TextEditingController();
  final ScrollController _scroll = ScrollController();
  late final AnimationController _stampAnim;

  /// How far the thread has been pulled off the right edge. 0 keeps
  /// day and time stamps fully hidden.
  double _stampPull = 0;
  bool _stampDragging = false;
  Animation<double>? _stampCurve;

  bool _loading = true;
  bool _sending = false;
  bool _paywallShown = false;
  bool? _hasAccess;
  bool _canMessage = true;
  bool _messagingBetaFree = false;
  bool _pendingRequest = false;
  bool _accepting = false;
  List<MessageRow> _messages = const [];
  late String _myUserId;
  Timer? _liveTimer;
  RealtimeChannel? _liveChannel;

  @override
  void initState() {
    super.initState();
    _myUserId = widget.myUserId.trim();
    _pendingRequest = widget.isRequest;
    _stampAnim = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 180),
    );
    _ensureMyUserId();
    _load();
    _loadAccess();
    _liveTimer = Timer.periodic(const Duration(seconds: 2), (_) {
      unawaited(_refreshSilently());
    });
    _listenForThread();
  }

  void _listenForThread() {
    final id = _myUserId.trim();
    if (id.isEmpty || _liveChannel != null) return;
    try {
      final channel = Supabase.instance.client.channel('dm-user:$id');
      _liveChannel = channel;
      channel.onBroadcast(
        event: 'inbox',
        callback: (_) => unawaited(_refreshSilently()),
      ).subscribe();
    } catch (_) {}
  }

  void _onStampTick() {
    if (!mounted || _stampDragging) return;
    setState(() => _stampPull = _stampCurve?.value ?? 0);
  }

  void _hideStamps() {
    final start = _stampPull;
    _stampCurve?.removeListener(_onStampTick);
    _stampCurve = null;
    _stampAnim.stop();
    if (!mounted || start <= 0.5) {
      if (mounted && start != 0) setState(() => _stampPull = 0);
      return;
    }
    final curve = Tween<double>(begin: start, end: 0).animate(
      CurvedAnimation(parent: _stampAnim, curve: Curves.easeOutCubic),
    );
    _stampCurve = curve;
    curve.addListener(_onStampTick);
    _stampAnim.forward(from: 0);
  }

  Future<void> _acceptRequest() async {
    if (_accepting) return;
    setState(() => _accepting = true);
    try {
      await _service.acceptConversation(widget.otherUserId);
      if (!mounted) return;
      setState(() => _pendingRequest = false);
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Request accepted — moved to your DMs.')),
      );
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Could not accept the request.')),
        );
      }
    } finally {
      if (mounted) setState(() => _accepting = false);
    }
  }

  Future<void> _ensureMyUserId() async {
    if (_myUserId.isNotEmpty) return;
    try {
      final auth = Provider.of<AuthService>(context, listen: false);
      final me = await auth.getUserProfile();
      if (!mounted || me == null || me.id.trim().isEmpty) return;
      setState(() => _myUserId = me.id.trim());
      _listenForThread();
    } catch (_) {}
  }

  @override
  void dispose() {
    _liveTimer?.cancel();
    final channel = _liveChannel;
    _liveChannel = null;
    if (channel != null) {
      unawaited(Supabase.instance.client.removeChannel(channel));
    }
    _stampCurve?.removeListener(_onStampTick);
    _stampAnim.dispose();
    _draft.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _loadAccess() async {
    try {
      final access = await _proNetworx.getAccess();
      if (!mounted) return;
      setState(() {
        _hasAccess = access.hasAccess;
        _canMessage = access.canMessage;
        _messagingBetaFree = access.messagingBetaFree;
      });
    } catch (_) {
      // Fail open for beta messaging so a transient access check can't
      // block sending when the backend already allows it.
      if (mounted) {
        setState(() {
          _hasAccess = false;
          _canMessage = true;
          _messagingBetaFree = false;
        });
      }
    }
  }

  Future<void> _openSubscribe() async {
    final ok = await ProNetworkPaywallSheet.show(
      context,
      title: _messagingBetaFree
          ? 'Unlock the full Pro-Networx membership'
          : 'Subscribe to send messages',
      description: _messagingBetaFree
          ? proNetworxMessagingBetaPromo
          : 'Direct messaging unlocks with a Pro-Networx subscription. Cancel anytime.',
    );
    if (ok == true) {
      await _loadAccess();
      if (mounted) setState(() => _paywallShown = false);
    }
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final msgs = await _service.getThread(widget.otherUserId, limit: 100);
      if (!mounted) return;
      setState(() => _messages = msgs);
      await Future.delayed(const Duration(milliseconds: 50));
      if (_scroll.hasClients) {
        _scroll.jumpTo(_scroll.position.maxScrollExtent);
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _send() async {
    final body = _draft.text.trim();
    if (body.isEmpty || _sending) return;
    if (!await requireAccount(context)) return;
    if (!_canMessage) {
      await _openSubscribe();
      return;
    }
    setState(() {
      _sending = true;
      _paywallShown = false;
    });
    try {
      if (_myUserId.isEmpty) {
        await _ensureMyUserId();
      }
      final sent = await _service.sendMessage(widget.otherUserId, body);
      if (!mounted) return;
      final row = sent ??
          MessageRow(
            id: 'temp-${DateTime.now().millisecondsSinceEpoch}',
            senderId: _myUserId,
            recipientId: widget.otherUserId,
            body: body,
            createdAt: DateTime.now(),
          );
      setState(() {
        _draft.text = '';
        // Replying accepts the message request server-side.
        _pendingRequest = false;
        if (!_messages.any((m) => m.id == row.id)) {
          _messages = [..._messages, row];
        }
      });
      await Future.delayed(const Duration(milliseconds: 50));
      if (_scroll.hasClients) {
        _scroll.animateTo(
          _scroll.position.maxScrollExtent,
          duration: const Duration(milliseconds: 250),
          curve: Curves.easeOut,
        );
      }
    } on ApiException catch (e) {
      if (e.statusCode == 403) {
        if (!mounted) return;
        setState(() => _paywallShown = true);
        _loadAccess();
      } else {
        rethrow;
      }
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  static const List<String> _reactionEmojis = [
    '👍',
    '❤️',
    '😂',
    '🔥',
    '😮',
    '😢',
  ];

  bool _sameThread(List<MessageRow> next) {
    if (next.length != _messages.length) return false;
    for (var i = 0; i < next.length; i++) {
      final a = _messages[i];
      final b = next[i];
      if (a.id != b.id ||
          a.body != b.body ||
          a.editedAt != b.editedAt ||
          a.unsentAt != b.unsentAt ||
          a.reactions.length != b.reactions.length) {
        return false;
      }
    }
    return true;
  }

  Future<void> _refreshSilently() async {
    try {
      final msgs = await _service.getThread(widget.otherUserId, limit: 100);
      if (!mounted || _sameThread(msgs)) return;
      final grew = msgs.length > _messages.length;
      setState(() => _messages = msgs);
      if (grew) {
        await Future.delayed(const Duration(milliseconds: 50));
        if (_scroll.hasClients) {
          _scroll.animateTo(
            _scroll.position.maxScrollExtent,
            duration: const Duration(milliseconds: 200),
            curve: Curves.easeOut,
          );
        }
      }
    } catch (_) {
      // keep current state on failure
    }
  }

  void _showMessageActions(MessageRow m) {
    if (m.isUnsent) return;
    final isMine = m.senderId == _myUserId;
    final canEdit = isMine && m.messageType == 'text';
    showModalBottomSheet<void>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                children: _reactionEmojis.map((emoji) {
                  return InkWell(
                    onTap: () {
                      Navigator.pop(ctx);
                      _toggleReaction(m, emoji);
                    },
                    borderRadius: BorderRadius.circular(20),
                    child: Padding(
                      padding: const EdgeInsets.all(8),
                      child: Text(emoji, style: const TextStyle(fontSize: 24)),
                    ),
                  );
                }).toList(),
              ),
            ),
            const Divider(height: 1),
            if (canEdit)
              ListTile(
                leading: const Icon(Icons.edit_outlined),
                title: const Text('Edit'),
                onTap: () {
                  Navigator.pop(ctx);
                  _editMessage(m);
                },
              ),
            if (isMine)
              ListTile(
                leading: const Icon(Icons.undo),
                title: const Text('Unsend'),
                onTap: () {
                  Navigator.pop(ctx);
                  _unsendMessage(m);
                },
              ),
            if (!isMine)
              ListTile(
                leading: const Icon(Icons.flag_outlined),
                title: const Text('Report or block'),
                onTap: () {
                  Navigator.pop(ctx);
                  ReportBlockSheet.show(
                    context,
                    userId: widget.otherUserId,
                    displayName: widget.otherDisplayName,
                    contextType: 'message',
                    contextId: m.id,
                  );
                },
              ),
          ],
        ),
      ),
    );
  }

  Future<void> _toggleReaction(MessageRow m, String emoji) async {
    final mine = m.reactions
        .any((r) => r.userId == _myUserId && r.emoji == emoji);
    try {
      if (mine) {
        await _service.removeReaction(messageId: m.id, emoji: emoji);
      } else {
        await _service.addReaction(messageId: m.id, emoji: emoji);
      }
      await _refreshSilently();
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Could not update reaction.')),
        );
      }
    }
  }

  Future<void> _editMessage(MessageRow m) async {
    final controller = TextEditingController(text: m.body);
    final newBody = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Edit message'),
        content: TextField(
          controller: controller,
          autofocus: true,
          minLines: 1,
          maxLines: 5,
          decoration: const InputDecoration(hintText: 'Message'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, controller.text.trim()),
            child: const Text('Save'),
          ),
        ],
      ),
    );
    if (newBody == null || newBody.isEmpty || newBody == m.body) return;
    try {
      await _service.editMessage(messageId: m.id, body: newBody);
      await _refreshSilently();
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Could not edit message.')),
        );
      }
    }
  }

  Future<void> _unsendMessage(MessageRow m) async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Unsend message?'),
        content: const Text(
          'This removes the message for everyone in the conversation.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Unsend'),
          ),
        ],
      ),
    );
    if (confirm != true) return;
    try {
      await _service.unsendMessage(m.id);
      await _refreshSilently();
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Could not unsend message.')),
        );
      }
    }
  }

  Widget _buildMessage(
    MessageRow m,
    bool isMine,
    NetworxSurfaces surfaces,
    ColorScheme scheme,
  ) {
    final fg = isMine ? scheme.onPrimary : scheme.onSurface;
    final mutedFg = (isMine ? scheme.onPrimary : scheme.onSurface)
        .withValues(alpha: 0.7);

    Widget content;
    if (m.isUnsent) {
      content = Text(
        'Message removed',
        style: TextStyle(
          color: mutedFg,
          fontStyle: FontStyle.italic,
        ),
      );
    } else {
      final children = <Widget>[];
      if (m.messageType == 'post_share' && m.sharedPost != null) {
        children.add(_buildSharedPost(m.sharedPost!, fg, mutedFg));
      }
      final hasMedia = m.messageType != 'text' &&
          m.messageType != 'post_share' &&
          m.mediaUrl != null &&
          m.mediaUrl!.isNotEmpty;
      if (hasMedia) {
        if (m.messageType == 'image') {
          children.add(
            ClipRRect(
              borderRadius: BorderRadius.circular(10),
              child: CachedNetworkImage(
                imageUrl: m.mediaUrl!,
                fit: BoxFit.cover,
                errorWidget: (_, _, _) =>
                    Icon(Icons.broken_image_outlined, color: mutedFg),
              ),
            ),
          );
        } else if (m.messageType == 'video') {
          children.add(DmVideoBubble(url: m.mediaUrl!, color: fg));
        } else {
          children.add(Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.mic, size: 18, color: fg),
              const SizedBox(width: 6),
              Text('Voice message', style: TextStyle(color: fg)),
            ],
          ));
        }
      }
      if (m.body.isNotEmpty) {
        if (children.isNotEmpty) children.add(const SizedBox(height: 6));
        children.add(Text(m.body, style: TextStyle(color: fg)));
      }
      if (m.isEdited) {
        children.add(Padding(
          padding: const EdgeInsets.only(top: 4),
          child: Text(
            'edited',
            style: TextStyle(color: mutedFg, fontSize: 11),
          ),
        ));
      }
      content = Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: children.isEmpty ? [Text('', style: TextStyle(color: fg))] : children,
      );
    }

    return Align(
      alignment: isMine ? Alignment.centerRight : Alignment.centerLeft,
      child: Column(
        crossAxisAlignment:
            isMine ? CrossAxisAlignment.end : CrossAxisAlignment.start,
        children: [
          GestureDetector(
            onLongPress: m.isUnsent ? null : () => _showMessageActions(m),
            child: Container(
              margin: const EdgeInsets.symmetric(vertical: 4),
              padding:
                  const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              constraints: const BoxConstraints(maxWidth: 320),
              decoration: BoxDecoration(
                color: isMine ? scheme.primary : surfaces.elevated,
                borderRadius: BorderRadius.circular(14),
              ),
              child: content,
            ),
          ),
          if (m.reactions.isNotEmpty)
            _buildReactions(m, surfaces, scheme),
        ],
      ),
    );
  }

  Widget _buildSharedPost(SharedPostSnapshot post, Color fg, Color mutedFg) {
    return GestureDetector(
      onTap: () => Navigator.of(context).pushNamed(
        AppRoutes.proNetworxExploreDetail,
        arguments: post.id,
      ),
      child: Container(
        width: 240,
        decoration: BoxDecoration(
          color: fg.withValues(alpha: 0.06),
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: fg.withValues(alpha: 0.15)),
        ),
        clipBehavior: Clip.antiAlias,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            AspectRatio(
              aspectRatio: 1,
              child: post.mediaType == 'video'
                  ? Container(
                      color: Colors.black,
                      alignment: Alignment.center,
                      child: const Icon(Icons.play_circle_outline,
                          size: 48, color: Colors.white70),
                    )
                  : CachedNetworkImage(
                      imageUrl: post.imageUrl,
                      fit: BoxFit.cover,
                      errorWidget: (_, _, _) => Container(
                        color: fg.withValues(alpha: 0.1),
                        alignment: Alignment.center,
                        child: Icon(Icons.broken_image_outlined, color: mutedFg),
                      ),
                    ),
            ),
            Padding(
              padding: const EdgeInsets.all(8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    (post.authorUsername != null &&
                            post.authorUsername!.isNotEmpty)
                        ? '@${post.authorUsername}'
                        : (post.authorDisplayName ?? 'Creator'),
                    style: TextStyle(color: fg, fontWeight: FontWeight.w600),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  if ((post.caption ?? '').isNotEmpty) ...[
                    const SizedBox(height: 2),
                    Text(
                      post.caption!,
                      style: TextStyle(color: mutedFg, fontSize: 12),
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildReactions(
    MessageRow m,
    NetworxSurfaces surfaces,
    ColorScheme scheme,
  ) {
    final counts = <String, int>{};
    final mineEmojis = <String>{};
    for (final r in m.reactions) {
      counts[r.emoji] = (counts[r.emoji] ?? 0) + 1;
      if (r.userId == _myUserId) mineEmojis.add(r.emoji);
    }
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: Wrap(
        spacing: 4,
        children: counts.entries.map((e) {
          final mine = mineEmojis.contains(e.key);
          return GestureDetector(
            onTap: () => _toggleReaction(m, e.key),
            child: Container(
              padding:
                  const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
              decoration: BoxDecoration(
                color: mine
                    ? scheme.primary.withValues(alpha: 0.18)
                    : surfaces.elevated,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(
                  color: mine ? scheme.primary : surfaces.border,
                ),
              ),
              child: Text(
                '${e.key} ${e.value}',
                style: const TextStyle(fontSize: 12),
              ),
            ),
          );
        }).toList(),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final surfaces = context.networxSurfaces;
    final scheme = Theme.of(context).colorScheme;

    return DimensionScreenShell(
      title: widget.otherDisplayName ?? 'Thread',
      showNeonLine: true,
      backdrop: const ChatBackdrop(),
      actions: [
        IconButton(
          tooltip: 'Report or block',
          onPressed: () => ReportBlockSheet.show(
            context,
            userId: widget.otherUserId,
            displayName: widget.otherDisplayName,
            contextType: 'dm',
            contextId: widget.otherUserId,
          ),
          icon: const Icon(Icons.more_vert),
        ),
      ],
      body: Column(
        children: [
          if (_pendingRequest)
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: scheme.tertiaryContainer,
                border: Border(
                  bottom: BorderSide(color: surfaces.border),
                ),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Message request',
                    style: DimensionTypography.cardTitle(fontSize: 14),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '${widget.otherDisplayName ?? 'This user'} wants to send you a message. '
                    'Accept to move this chat to your DMs — replying also accepts.',
                    style: Theme.of(context)
                        .textTheme
                        .bodySmall
                        ?.copyWith(color: scheme.onTertiaryContainer),
                  ),
                  const SizedBox(height: 8),
                  FilledButton.tonal(
                    onPressed: _accepting ? null : _acceptRequest,
                    child: Text(_accepting ? 'Accepting…' : 'Accept request'),
                  ),
                ],
              ),
            ),
          if (_paywallShown || !_canMessage || (_messagingBetaFree && _hasAccess != true))
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: scheme.secondaryContainer,
                border: Border(
                  bottom: BorderSide(color: surfaces.border),
                ),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    _messagingBetaFree && _canMessage
                        ? 'Messaging is included'
                        : 'Pro-Networx subscription',
                    style: DimensionTypography.cardTitle(fontSize: 14),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    _messagingBetaFree && _canMessage
                        ? proNetworxMessagingBetaPromo
                        : 'Direct messaging unlocks with a subscription. You can still read this thread.',
                    style: Theme.of(context)
                        .textTheme
                        .bodySmall
                        ?.copyWith(color: scheme.onSecondaryContainer),
                  ),
                  const SizedBox(height: 8),
                  OutlinedButton(
                    onPressed: _openSubscribe,
                    child: Text(
                      _messagingBetaFree && _canMessage
                          ? 'See membership — $proNetworxIntroDisplay first month'
                          : 'Subscribe to message',
                    ),
                  ),
                ],
              ),
            ),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : GestureDetector(
                    behavior: HitTestBehavior.translucent,
                    onHorizontalDragStart: (_) {
                      _stampDragging = true;
                      _stampAnim.stop();
                    },
                    onHorizontalDragUpdate: (details) {
                      setState(() {
                        _stampPull = (_stampPull - details.delta.dx)
                            .clamp(0.0, _stampWidth)
                            .toDouble();
                      });
                    },
                    onHorizontalDragEnd: (_) {
                      _stampDragging = false;
                      _hideStamps();
                    },
                    onHorizontalDragCancel: () {
                      _stampDragging = false;
                      _hideStamps();
                    },
                    child: ListView.builder(
                      controller: _scroll,
                      physics: const AlwaysScrollableScrollPhysics(),
                      padding: const EdgeInsets.symmetric(vertical: 12),
                      itemCount: _messages.length,
                      itemBuilder: (context, i) {
                        final m = _messages[i];
                        final isMine = m.senderId == _myUserId;
                        return ClipRect(
                          child: Stack(
                            children: [
                              Padding(
                                padding:
                                    const EdgeInsets.symmetric(horizontal: 12),
                                child: Transform.translate(
                                  offset: Offset(-_stampPull, 0),
                                  child: _buildMessage(
                                    m,
                                    isMine,
                                    surfaces,
                                    scheme,
                                  ),
                                ),
                              ),
                              Positioned(
                                right: -_stampWidth + _stampPull,
                                top: 0,
                                bottom: 0,
                                width: _stampWidth,
                                child: _DmStamp(
                                  createdAt: m.createdAt,
                                  color: surfaces.textMuted,
                                ),
                              ),
                            ],
                          ),
                        );
                      },
                    ),
                  ),
          ),
          Padding(
            padding: const EdgeInsets.all(12),
            child: Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _draft,
                    minLines: 1,
                    maxLines: 4,
                    decoration: const InputDecoration(
                      labelText: 'Message',
                      hintText: 'Tap in…',
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                FilledButton(
                  onPressed: _sending
                      ? null
                      : (!_canMessage ? _openSubscribe : _send),
                  child: _sending
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.send),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _DmStamp extends StatelessWidget {
  const _DmStamp({required this.createdAt, required this.color});

  final DateTime createdAt;
  final Color color;

  @override
  Widget build(BuildContext context) {
    final local = createdAt.toLocal();
    final style = TextStyle(color: color, fontSize: 11, height: 1.15);
    return Padding(
      padding: const EdgeInsets.only(left: 8),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            _stampDay(local),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: style,
          ),
          Text(_stampClock(local), maxLines: 1, style: style),
        ],
      ),
    );
  }
}

const _stampWeekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const _stampMonths = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

String _stampDay(DateTime local) {
  final now = DateTime.now();
  final today = DateTime(now.year, now.month, now.day);
  final day = DateTime(local.year, local.month, local.day);
  final diff = today.difference(day).inDays;
  if (diff == 0) return 'Today';
  if (diff == 1) return 'Yesterday';
  if (diff > 1 && diff < 7) return _stampWeekdays[local.weekday - 1];
  if (local.year == now.year) {
    return '${_stampMonths[local.month - 1]} ${local.day}';
  }
  return '${_stampMonths[local.month - 1]} ${local.day}, ${local.year}';
}

String _stampClock(DateTime local) {
  final hour12 = local.hour % 12 == 0 ? 12 : local.hour % 12;
  final minute = local.minute.toString().padLeft(2, '0');
  final period = local.hour >= 12 ? 'PM' : 'AM';
  return '$hour12:$minute $period';
}

String _formatTime(DateTime dt) {
  final now = DateTime.now();
  if (dt.year == now.year && dt.month == now.month && dt.day == now.day) {
    final h = dt.hour.toString().padLeft(2, '0');
    final m = dt.minute.toString().padLeft(2, '0');
    return '$h:$m';
  }
  return '${dt.month}/${dt.day}';
}

