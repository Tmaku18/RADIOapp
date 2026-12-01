import 'dart:io';

import '../env.dart';
import '../models/messages_models.dart';
import 'api_service.dart';

class MessagesService {
  final ApiService _api = ApiService();

  Future<List<ConversationSummary>> listConversations() async {
    final res = await _api.get('messages/conversations');
    if (res is List) {
      return res
          .whereType<Map>()
          .map((e) => ConversationSummary.fromJson(
                e.map((k, v) => MapEntry(k.toString(), v)),
              ))
          .toList();
    }
    return const [];
  }

  Future<List<MessageRow>> getThread(
    String otherUserId, {
    int limit = 100,
    String? before,
  }) async {
    final q = <String>[
      'limit=$limit',
      if (before != null) 'before=$before',
    ].join('&');
    final res = await _api.get('messages/conversations/$otherUserId?$q');
    if (res is List) {
      return res
          .whereType<Map>()
          .map((e) => MessageRow.fromJson(
                e.map((k, v) => MapEntry(k.toString(), v)),
              ))
          .toList();
    }
    return const [];
  }

  Future<MessageRow?> sendMessage(
    String otherUserId,
    String body, {
    String? requestId,
    String? messageType,
    String? mediaUrl,
    String? mediaMime,
    int? mediaDurationMs,
    String? sharedPostId,
  }) async {
    final res = await _api.post('messages/conversations/$otherUserId', {
      'body': body,
      if (requestId != null) 'requestId': requestId,
      if (messageType != null) 'messageType': messageType,
      if (mediaUrl != null) 'mediaUrl': mediaUrl,
      if (mediaMime != null) 'mediaMime': mediaMime,
      if (mediaDurationMs != null) 'mediaDurationMs': mediaDurationMs,
      if (sharedPostId != null) 'sharedPostId': sharedPostId,
    });
    if (res is Map) {
      return MessageRow.fromJson(
        res.map((k, v) => MapEntry(k.toString(), v)),
      );
    }
    return null;
  }

  /// Convenience helper for sharing a feed post into a DM.
  Future<void> sharePost(
    String otherUserId,
    String sharedPostId, {
    String? note,
  }) async {
    await sendMessage(
      otherUserId,
      note ?? '',
      messageType: 'post_share',
      sharedPostId: sharedPostId,
    );
  }

  Future<void> markThreadRead(String otherUserId) async {
    await _api.post('messages/conversations/$otherUserId/read', {});
  }

  /// Accept a message request so the chat moves to the main DM inbox.
  Future<void> acceptConversation(String otherUserId) async {
    await _api.post('messages/conversations/$otherUserId/accept', {});
  }

  Future<void> setTyping({
    required String otherUserId,
    required bool isTyping,
  }) async {
    await _api.post('messages/conversations/$otherUserId/typing', {
      'isTyping': isTyping,
    });
  }

  Future<void> editMessage({
    required String messageId,
    required String body,
  }) async {
    await _api.patch('messages/messages/$messageId', {'body': body});
  }

  Future<void> unsendMessage(String messageId) async {
    await _api.post('messages/messages/$messageId/unsend', {});
  }

  Future<void> addReaction({
    required String messageId,
    required String emoji,
  }) async {
    await _api.post('messages/messages/$messageId/reactions', {
      'emoji': emoji,
    });
  }

  Future<void> removeReaction({
    required String messageId,
    required String emoji,
  }) async {
    await _api.delete(
      'messages/messages/$messageId/reactions?emoji=${Uri.encodeComponent(emoji)}',
    );
  }

  Future<void> uploadSigned(String signedUrl, File file, String contentType) {
    return _api.putFileToSignedUrl(signedUrl, file, contentType: contentType);
  }

  Future<Map<String, dynamic>> getMessageUploadUrl({
    required String contentType,
    required String fileName,
  }) async {
    final res = await _api.post('messages/upload-url', {
      'contentType': contentType,
      'filename': fileName,
    });
    return (res is Map<String, dynamic>) ? res : <String, dynamic>{};
  }

  /// Upload one clip, then deliver it as a video message to each friend.
  Future<void> sendVideoToFriends({
    required File file,
    required List<String> friendIds,
    String caption = '',
  }) async {
    if (friendIds.isEmpty) {
      throw Exception('Pick at least one friend');
    }
    final lower = file.path.toLowerCase();
    final String mime;
    final String messageType;
    final String name;
    if (lower.endsWith('.png')) {
      mime = 'image/png';
      messageType = 'image';
      name = 'networx-clip.png';
    } else if (lower.endsWith('.webp')) {
      mime = 'image/webp';
      messageType = 'image';
      name = 'networx-clip.webp';
    } else if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
      mime = 'image/jpeg';
      messageType = 'image';
      name = 'networx-clip.jpg';
    } else if (lower.endsWith('.webm')) {
      mime = 'video/webm';
      messageType = 'video';
      name = 'networx-clip.webm';
    } else {
      mime = 'video/mp4';
      messageType = 'video';
      name = 'networx-clip.mp4';
    }
    final ticket = await getMessageUploadUrl(contentType: mime, fileName: name);
    final signedUrl = '${ticket['signedUrl'] ?? ''}'.trim();
    final path = '${ticket['path'] ?? ''}'.trim();
    final publicUrl = '${ticket['publicUrl'] ?? ''}'.trim();
    final base = (env('SUPABASE_URL') ?? '').trim().replaceAll(RegExp(r'/+$'), '');
    if (signedUrl.isEmpty || path.isEmpty || (publicUrl.isEmpty && base.isEmpty)) {
      throw Exception('Could not upload the clip');
    }
    await _api.putFileToSignedUrl(signedUrl, file, contentType: mime);
    final mediaUrl = publicUrl.isNotEmpty
        ? publicUrl
        : '$base/storage/v1/object/public/dm-media/$path';
    for (final friendId in friendIds) {
      await sendMessage(
        friendId,
        caption,
        messageType: messageType,
        mediaUrl: mediaUrl,
        mediaMime: mime,
      );
    }
  }

  Future<bool> hasCreatorNetworkAccess() async {
    final res = await _api.get('creator-network/access');
    if (res is Map<String, dynamic>) {
      return (res['hasAccess'] == true);
    }
    return false;
  }
}

