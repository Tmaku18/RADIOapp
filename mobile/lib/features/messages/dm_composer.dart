import 'dart:io';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:record/record.dart';
import 'package:video_player/video_player.dart';

import '../../core/env.dart';
import '../../core/services/messages_service.dart';
import '../../widgets/keyboard_dismiss.dart';

/// Text, photo, short video, and hold-to-record voice notes for a DM thread.
class DmComposer extends StatefulWidget {
  const DmComposer({
    super.key,
    required this.otherUserId,
    required this.enabled,
    required this.onSent,
    required this.onPaywall,
  });

  final String otherUserId;
  final bool enabled;
  final Future<void> Function() onSent;
  final Future<void> Function() onPaywall;

  @override
  State<DmComposer> createState() => _DmComposerState();
}

class _DmComposerState extends State<DmComposer> {
  final MessagesService _messages = MessagesService();
  final TextEditingController _draft = TextEditingController();
  final AudioRecorder _recorder = AudioRecorder();
  final ImagePicker _picker = ImagePicker();

  bool _sending = false;
  bool _recording = false;
  File? _preview;
  String? _previewType;
  int? _previewDurationMs;

  @override
  void initState() {
    super.initState();
    KeyboardDismiss.suppressFloating();
  }

  @override
  void dispose() {
    KeyboardDismiss.restoreFloating();
    _draft.dispose();
    _recorder.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final body = _draft.text.trim();
    final file = _preview;
    if ((body.isEmpty && file == null) || _sending) return;
    if (!widget.enabled) {
      await widget.onPaywall();
      return;
    }
    setState(() => _sending = true);
    try {
      if (file != null) {
        await _uploadAndSend(file, body);
      } else {
        await _messages.sendMessage(widget.otherUserId, body);
      }
      _draft.clear();
      setState(() {
        _preview = null;
        _previewType = null;
        _previewDurationMs = null;
      });
      await widget.onSent();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Could not send: $e')),
        );
      }
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _uploadAndSend(File file, String body) async {
    final type = _previewType ?? 'image';
    final mime = type == 'video'
        ? 'video/mp4'
        : type == 'voice'
            ? 'audio/mp4'
            : 'image/jpeg';
    final name = type == 'video'
        ? 'message.mp4'
        : type == 'voice'
            ? 'voice.m4a'
            : 'photo.jpg';
    final ticket = await _messages.getMessageUploadUrl(
      contentType: mime,
      fileName: name,
    );
    final signedUrl = '${ticket['signedUrl'] ?? ''}'.trim();
    final path = '${ticket['path'] ?? ''}'.trim();
    final publicUrl = '${ticket['publicUrl'] ?? ''}'.trim();
    if (signedUrl.isEmpty || path.isEmpty) {
      throw Exception('Could not upload');
    }
    await _messages.uploadSigned(signedUrl, file, mime);
    final base = (env('SUPABASE_URL') ?? '').trim().replaceAll(RegExp(r'/+$'), '');
    final mediaUrl = publicUrl.isNotEmpty
        ? publicUrl
        : '$base/storage/v1/object/public/dm-media/$path';
    await _messages.sendMessage(
      widget.otherUserId,
      body,
      messageType: type,
      mediaUrl: mediaUrl,
      mediaMime: mime,
      mediaDurationMs: _previewDurationMs,
    );
  }

  Future<void> _attach(ImageSource source, {bool video = false}) async {
    final picked = video
        ? await _picker.pickVideo(
            source: source,
            maxDuration: const Duration(seconds: 60),
          )
        : await _picker.pickImage(source: source, imageQuality: 85);
    if (picked == null) return;
    final file = File(picked.path);
    final bytes = await file.length();
    if (bytes > 25 * 1024 * 1024) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Messages can include files up to 25 MB.')),
        );
      }
      return;
    }
    int? durationMs;
    if (video) {
      final controller = VideoPlayerController.file(file);
      try {
        await controller.initialize();
        durationMs = controller.value.duration.inMilliseconds;
      } catch (_) {
        durationMs = null;
      } finally {
        await controller.dispose();
      }
      if (durationMs != null && durationMs > 60000) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('Videos in messages have to be a minute or less.')),
          );
        }
        return;
      }
    }
    setState(() {
      _preview = file;
      _previewType = video ? 'video' : 'image';
      _previewDurationMs = durationMs;
    });
  }

  Future<void> _startVoice() async {
    if (!widget.enabled || _recording) return;
    if (!await _recorder.hasPermission()) return;
    final path =
        '${Directory.systemTemp.path}/nx-voice-${DateTime.now().millisecondsSinceEpoch}.m4a';
    await _recorder.start(const RecordConfig(encoder: AudioEncoder.aacLc), path: path);
    if (mounted) setState(() => _recording = true);
  }

  Future<void> _stopVoice() async {
    if (!_recording) return;
    final path = await _recorder.stop();
    if (!mounted) return;
    setState(() => _recording = false);
    if (path == null) return;
    final file = File(path);
    if (!await file.exists() || await file.length() < 800) {
      return;
    }
    setState(() {
      _preview = file;
      _previewType = 'voice';
      _previewDurationMs = null;
    });
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.all(12),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (_preview != null)
            Row(
              children: [
                Expanded(
                  child: Text(
                    _previewType == 'voice'
                        ? 'Voice note ready'
                        : _previewType == 'video'
                            ? 'Video ready'
                            : 'Photo ready',
                  ),
                ),
                TextButton(
                  onPressed: () => setState(() {
                    _preview = null;
                    _previewType = null;
                  }),
                  child: const Text('Delete'),
                ),
              ],
            ),
          Row(
            children: [
              PopupMenuButton<String>(
                tooltip: 'Media',
                enabled: !_sending,
                icon: const Icon(Icons.perm_media_outlined),
                onSelected: (value) {
                  if (value == 'video') {
                    _attach(ImageSource.gallery, video: true);
                  } else {
                    _attach(ImageSource.gallery);
                  }
                },
                itemBuilder: (context) => const [
                  PopupMenuItem(
                    value: 'photo',
                    child: Row(
                      children: [
                        Icon(Icons.photo_outlined),
                        SizedBox(width: 12),
                        Text('Photo'),
                      ],
                    ),
                  ),
                  PopupMenuItem(
                    value: 'video',
                    child: Row(
                      children: [
                        Icon(Icons.videocam_outlined),
                        SizedBox(width: 12),
                        Text('Video'),
                      ],
                    ),
                  ),
                ],
              ),
              if (MediaQuery.viewInsetsOf(context).bottom > 0)
                IconButton(
                  tooltip: 'Hide keyboard',
                  onPressed: () =>
                      FocusManager.instance.primaryFocus?.unfocus(),
                  icon: const Icon(Icons.keyboard_hide),
                ),
              GestureDetector(
                onLongPressStart: (_) => _startVoice(),
                onLongPressEnd: (_) => _stopVoice(),
                onLongPressCancel: _stopVoice,
                child: Padding(
                  padding: const EdgeInsets.all(8),
                  child: Icon(
                    _recording ? Icons.mic : Icons.mic_none,
                    color: _recording ? Colors.redAccent : null,
                  ),
                ),
              ),
              Expanded(
                child: TextField(
                  controller: _draft,
                  minLines: 1,
                  maxLines: 4,
                  textInputAction: TextInputAction.send,
                  onSubmitted: (_) => _send(),
                  decoration: const InputDecoration(
                    labelText: 'Message',
                    hintText: 'Tap in…',
                  ),
                ),
              ),
              const SizedBox(width: 8),
              FilledButton(
                onPressed: _sending ? null : _send,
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
        ],
      ),
    );
  }
}
