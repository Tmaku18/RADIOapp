import 'dart:async';
import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:video_player/video_player.dart';

import '../../core/brand/brand_assets.dart';
import '../../core/models/pro_networx_models.dart';
import '../../core/navigation/home_tab_intent.dart';
import '../../core/services/api_service.dart';
import '../../core/services/audio_player_service.dart';
import '../../core/services/pro_networx_service.dart';
import 'widgets/reel_media.dart';
import '../../core/theme/networx_extensions.dart';
import '../../core/utils/image_crop_picker.dart';
import 'post_song_camera_screen.dart';
import 'post_song_review_screen.dart';
import 'post_song_trim.dart';
import 'widgets/post_soundtrack_sheet.dart';
import 'widgets/post_tag_sheet.dart';

/// Compose screen for sharing an image, short video, or audio track to the
/// Pro-Networx feed. Audio can ride behind a picture, or post on its own with
/// the Networx Radio logo as cover. On success it pops with the created post.
class ProCreatePostScreen extends StatefulWidget {
  const ProCreatePostScreen({super.key});

  @override
  State<ProCreatePostScreen> createState() => _ProCreatePostScreenState();
}

class _ProCreatePostScreenState extends State<ProCreatePostScreen> {
  /// Must match backend `maxFeedVideoDurationSeconds` / web FEED_VIDEO_MAX_SECONDS.
  static const int _maxVideoDurationSec = 300;
  static const int _maxAudioDurationSec = 600;
  static const int _maxFileSizeBytes = 1024 * 1024 * 1024;
  static const int _maxCoverSizeBytes = 15 * 1024 * 1024;
  static const List<String> _audioExtensions = [
    'mp3',
    'm4a',
    'wav',
    'aac',
    'ogg',
    'flac',
  ];

  final ProNetworxService _service = ProNetworxService();
  final TextEditingController _captionCtrl = TextEditingController();
  final ImagePicker _picker = ImagePicker();

  File? _file;
  FeedMediaKind _kind = FeedMediaKind.image;
  File? _cover;
  SoundtrackChoice? _soundtrack;
  List<TaggableUser> _tags = const [];
  bool _videoMuted = false;
  bool _uploading = false;
  bool _picking = false;
  String? _error;
  int _sentBytes = 0;
  int _totalBytes = 0;
  bool _heldRadio = false;
  bool _mutedFeedForComposer = false;

  @override
  void initState() {
    super.initState();
    _silenceWhileComposing();
  }

  /// The feed stays mounted under this screen. Mute it, and hold the radio
  /// quiet, so neither keeps playing while a post is being made.
  void _silenceWhileComposing() {
    if (AudioPlayerService.isReady) {
      AudioPlayerService.handler.holdForExternalAudio();
      _heldRadio = true;
    }
    if (!ReelSound.muted.value) {
      _mutedFeedForComposer = true;
      ReelSound.muted.value = true;
    }
  }

  void _restorePlayback() {
    if (_mutedFeedForComposer) {
      _mutedFeedForComposer = false;
      ReelSound.muted.value = false;
    }
    if (_heldRadio && AudioPlayerService.isReady) {
      _heldRadio = false;
      AudioPlayerService.handler.releaseExternalAudio();
    }
  }

  bool get _isAudio => _kind == FeedMediaKind.audio;

  double? get _uploadFraction {
    if (_totalBytes <= 0) return null;
    return (_sentBytes / _totalBytes).clamp(0.0, 1.0);
  }

  /// Bytes are all sent but the API is still storing the file. Without this the
  /// bar would sit at 100% and look stuck again.
  bool get _savingUpload =>
      _uploading && _totalBytes > 0 && _sentBytes >= _totalBytes;

  static String _mb(int bytes) => (bytes / (1024 * 1024)).toStringAsFixed(1);

  @override
  void dispose() {
    _restorePlayback();
    _captionCtrl.dispose();
    super.dispose();
  }

  Future<void> _pickImage(ImageSource source) async {
    if (_picking) return;
    setState(() {
      _picking = true;
      _error = null;
    });
    try {
      final picked = await _picker.pickImage(
        source: source,
        imageQuality: 85,
        maxWidth: 2048,
      );
      if (picked == null || !mounted) return;
      final cropped = await ImageCropPicker.cropPostPhoto(
        context: context,
        file: File(picked.path),
      );
      if (cropped == null) return;
      await _setPicked(XFile(cropped.path), kind: FeedMediaKind.image);
    } catch (e) {
      if (mounted) setState(() => _error = 'Could not pick that image: $e');
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }

  /// Cover art shown behind an audio post. Keeps the audio file selected.
  Future<void> _pickCover() async {
    if (_picking) return;
    setState(() {
      _picking = true;
      _error = null;
    });
    try {
      final picked = await _picker.pickImage(
        source: ImageSource.gallery,
        imageQuality: 85,
        maxWidth: 2048,
      );
      if (picked == null || !mounted) return;
      final cropped = await ImageCropPicker.cropPostPhoto(
        context: context,
        file: File(picked.path),
      );
      if (cropped == null) return;
      final file = cropped;
      if (await file.length() > _maxCoverSizeBytes) {
        if (mounted) setState(() => _error = 'Cover image is too large.');
        return;
      }
      if (mounted) setState(() => _cover = file);
    } catch (e) {
      if (mounted) setState(() => _error = 'Could not pick that image: $e');
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }

  Future<void> _pickAudio() async {
    if (_picking) return;
    setState(() {
      _picking = true;
      _error = null;
    });
    try {
      final result = await FilePicker.pickFiles(
        type: FileType.custom,
        allowedExtensions: _audioExtensions,
      );
      final path = result?.files.single.path;
      if (path == null) return;
      await _setPicked(XFile(path), kind: FeedMediaKind.audio);
    } catch (e) {
      if (mounted) setState(() => _error = 'Could not pick that audio: $e');
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }

  /// Song section first, then a selfie take, then a full-screen trim.
  /// The song is baked into the file, so the post does not also attach it
  /// as a separate soundtrack.
  Future<void> _recordWithSong() async {
    if (_picking || _uploading) return;
    final choice = await PostSoundtrackSheet.show(context);
    if (choice == null || !mounted) return;
    final source = SongRecordSource.fromChoice(choice);
    if (source == null) {
      setState(() => _error = 'That song has no audio to record with.');
      return;
    }
    final navigator = Navigator.of(context);
    setState(() {
      _picking = true;
      _error = null;
    });
    try {
      while (mounted) {
        final recorded = await navigator.push<String>(
          MaterialPageRoute(
            fullscreenDialog: true,
            builder: (_) => PostSongCameraScreen(
              clipUrl: source.url,
              songTitle: choice.label,
              maxRecordSeconds: source.recordSeconds,
              audioStartMs: source.audioStartMs,
            ),
          ),
        );
        if (!mounted || recorded == null || recorded.isEmpty) return;
        final review = await navigator.push<PostSongReviewResult>(
          MaterialPageRoute(
            fullscreenDialog: true,
            builder: (_) => PostSongReviewScreen(
              videoPath: recorded,
              audioUrl: source.url,
              audioStartMs: source.audioStartMs,
              songTitle: choice.label,
            ),
          ),
        );
        if (!mounted || review == null) return;
        if (review.rerecord) continue;
        final path = review.videoPath;
        if (path == null || path.isEmpty) return;
        await _setPicked(XFile(path), kind: FeedMediaKind.video);
        if (mounted) setState(() => _soundtrack = null);
        return;
      }
    } catch (e) {
      if (mounted) setState(() => _error = 'Could not record: $e');
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }

  Future<void> _pickVideo(ImageSource source) async {
    if (_picking) return;
    setState(() {
      _picking = true;
      _error = null;
    });
    try {
      final picked = await _picker.pickVideo(
        source: source,
        // Only cap live recording. Passing maxDuration for a library pick makes
        // iOS force a trim/export that can fail before returning a file.
        maxDuration: source == ImageSource.camera
            ? const Duration(seconds: _maxVideoDurationSec)
            : null,
      );
      await _setPicked(picked, kind: FeedMediaKind.video);
    } catch (e) {
      if (mounted) setState(() => _error = 'Could not pick that video: $e');
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }

  /// Reads container duration. Works for audio too — `video_player` reports
  /// duration for audio-only tracks even though there are no frames to show.
  Future<Duration?> _readMediaDuration(File file) async {
    final controller = VideoPlayerController.file(file);
    try {
      await controller.initialize().timeout(const Duration(seconds: 10));
      final duration = controller.value.duration;
      return duration > Duration.zero ? duration : null;
    } catch (_) {
      // Unreadable metadata must not block the pick — the API validates too.
      return null;
    } finally {
      await controller.dispose();
    }
  }

  Future<void> _setPicked(XFile? picked, {required FeedMediaKind kind}) async {
    if (picked == null) return;
    final file = File(picked.path);
    final size = await file.length();
    if (size > _maxFileSizeBytes) {
      final mb = (size / (1024 * 1024)).toStringAsFixed(0);
      if (mounted) {
        setState(() => _error = 'File too large ($mb MB). Max is 1 GB.');
      }
      return;
    }
    if (kind != FeedMediaKind.image) {
      // Gallery picks ignore image_picker maxDuration on iOS — enforce here.
      final maxSeconds = kind == FeedMediaKind.audio
          ? _maxAudioDurationSec
          : _maxVideoDurationSec;
      final duration = await _readMediaDuration(file);
      if (duration != null &&
          duration.inMilliseconds > (maxSeconds + 1) * 1000) {
        final mins = (duration.inSeconds / 60).toStringAsFixed(1);
        final capMins = maxSeconds ~/ 60;
        if (mounted) {
          setState(() => _error =
              '${kind == FeedMediaKind.audio ? 'Audio' : 'Video'} is $mins minutes. '
              'Max length is $capMins minutes.');
        }
        return;
      }
    }
    if (!mounted) return;
    setState(() {
      _file = file;
      _kind = kind;
      if (kind != FeedMediaKind.audio) _cover = null;
      if (kind == FeedMediaKind.audio) _soundtrack = null;
      _error = null;
    });
  }

  Future<void> _editPhoto() async {
    final file = _file;
    if (file == null || _kind != FeedMediaKind.image || _picking) return;
    setState(() => _picking = true);
    try {
      final cropped = await ImageCropPicker.cropPostPhoto(
        context: context,
        file: file,
      );
      if (cropped == null || !mounted) return;
      setState(() => _file = cropped);
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }

  Future<void> _pickSoundtrack() async {
    final choice = await PostSoundtrackSheet.show(context);
    if (choice == null || !mounted) return;
    setState(() {
      _soundtrack = choice;
      if (_kind == FeedMediaKind.video) _videoMuted = true;
    });
  }

  Future<void> _pickTags() async {
    final next = await PostTagSheet.show(context, initial: _tags);
    if (next == null || !mounted) return;
    setState(() => _tags = next);
  }

  FeedPublishExtras? _publishExtras() {
    final soundtrack = _soundtrack;
    final tags = _tags.map((user) => user.userId).toList();
    if (soundtrack == null && tags.isEmpty && !_videoMuted) return null;
    return FeedPublishExtras(
      soundtrackSongId: soundtrack?.song.songId,
      soundtrackSource: soundtrack?.source,
      soundtrackStartSeconds: soundtrack?.startSeconds,
      soundtrackEndSeconds: soundtrack?.endSeconds,
      videoMuted: _kind == FeedMediaKind.video && _videoMuted,
      taggedUserIds: tags,
    );
  }

  void _showPickSheet() {
    if (_uploading || _picking) return;
    showModalBottomSheet<void>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Wrap(
          children: [
            ListTile(
              leading: const Icon(Icons.photo_camera_outlined),
              title: const Text('Take photo'),
              onTap: () {
                Navigator.pop(ctx);
                _pickImage(ImageSource.camera);
              },
            ),
            ListTile(
              leading: const Icon(Icons.photo_library_outlined),
              title: const Text('Choose photo'),
              onTap: () {
                Navigator.pop(ctx);
                _pickImage(ImageSource.gallery);
              },
            ),
            ListTile(
              leading: const Icon(Icons.videocam_outlined),
              title: const Text('Record with a song'),
              subtitle: const Text('Pick a section, then record'),
              onTap: () {
                Navigator.pop(ctx);
                unawaited(_recordWithSong());
              },
            ),
            ListTile(
              leading: const Icon(Icons.video_library_outlined),
              title: const Text('Choose video'),
              onTap: () {
                Navigator.pop(ctx);
                _pickVideo(ImageSource.gallery);
              },
            ),
            ListTile(
              leading: const Icon(Icons.library_music_outlined),
              title: const Text('Choose audio'),
              subtitle: const Text('Add a picture after, or post audio alone'),
              onTap: () {
                Navigator.pop(ctx);
                _pickAudio();
              },
            ),
          ],
        ),
      ),
    );
  }

  /// The API already returns curated 4xx messages (length, type, size), so show
  /// them as-is. Matching a whitelist of phrases is what previously reduced a
  /// real "this file is over the upload limit" answer to "please try again".
  String _publishErrorMessage(Object error) {
    if (error is TimeoutException) {
      return error.message ?? 'Upload timed out. Please try again.';
    }
    if (error is ApiException) {
      if (error.statusCode == 413) {
        return 'This file is too large for the network path. Try a shorter take.';
      }
      final message = error.message.trim();
      if (error.statusCode >= 400 &&
          error.statusCode < 500 &&
          message.isNotEmpty) {
        return message;
      }
    }
    return 'Could not publish your post. Please try again.';
  }

  /// Chunk callbacks fire far more often than the bar can show, so only rebuild
  /// on a whole-percent change or when the last byte lands.
  void _onUploadProgress(int sent, int total) {
    if (!mounted || !_uploading) return;
    final wasPercent = _totalBytes > 0 ? (_sentBytes * 100) ~/ _totalBytes : -1;
    final percent = total > 0 ? (sent * 100) ~/ total : -1;
    if (percent == wasPercent && total == _totalBytes && sent < total) return;
    setState(() {
      _sentBytes = sent;
      _totalBytes = total;
    });
  }

  Future<void> _publish() async {
    final file = _file;
    if (file == null) {
      setState(() => _error = 'Choose a photo, video, or audio track first.');
      return;
    }
    setState(() {
      _uploading = true;
      _error = null;
      _sentBytes = 0;
      _totalBytes = 0;
    });
    try {
      final caption = _captionCtrl.text.trim();
      // Video and audio stream straight to storage; images stay on the API path
      // so their bytes still pass server-side moderation.
      final extras = _publishExtras();
      final post = _kind == FeedMediaKind.image
          ? await _service.createFeedPost(
              file,
              caption: caption.isEmpty ? null : caption,
              kind: _kind,
              extras: extras,
              onProgress: _onUploadProgress,
            )
          : await _service.createFeedPostViaStorage(
              file,
              caption: caption.isEmpty ? null : caption,
              kind: _kind,
              cover: _isAudio ? _cover : null,
              extras: extras,
              onProgress: _onUploadProgress,
            );
      if (!mounted) return;
      SocialFeedRefresh.request();
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Posted to Feed')),
      );
      Navigator.pop(context, post);
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = _publishErrorMessage(e));
    } finally {
      if (mounted) {
        setState(() {
          _uploading = false;
          _sentBytes = 0;
          _totalBytes = 0;
        });
      }
    }
  }

  /// Audio posts preview as their cover art — the picture the user attached, or
  /// the Networx Radio logo that the API will fall back to.
  Widget _buildAudioPreview(File file, NetworxSurfaces surfaces) {
    final cover = _cover;
    return Stack(
      fit: StackFit.expand,
      children: [
        if (cover != null)
          Image.file(cover, fit: BoxFit.cover)
        else
          Padding(
            padding: const EdgeInsets.all(24),
            child: Image.asset(BrandAssets.logoCyanAsset, fit: BoxFit.contain),
          ),
        Positioned(
          left: 0,
          right: 0,
          bottom: 0,
          child: Container(
            color: Colors.black54,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            child: Row(
              children: [
                const Icon(Icons.music_note, size: 18, color: Colors.white),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    file.path.split(Platform.pathSeparator).last,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(color: Colors.white, fontSize: 12),
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final surfaces = context.networxSurfaces;
    final scheme = Theme.of(context).colorScheme;
    final file = _file;

    return Scaffold(
      appBar: AppBar(
        title: const Text('New post'),
        actions: [
          TextButton(
            onPressed: _uploading || _picking || file == null ? null : _publish,
            child: _uploading
                ? const SizedBox(
                    height: 18,
                    width: 18,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : const Text('Post'),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text(
            'Share a photo, a video (max 5 min), or an audio track (max 10 min) '
            'with the people who follow you.',
            style: TextStyle(color: surfaces.textSecondary, fontSize: 14),
          ),
          const SizedBox(height: 16),
          GestureDetector(
            onTap: _showPickSheet,
            child: Container(
              height: 220,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: scheme.surfaceContainer,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: surfaces.border),
              ),
              clipBehavior: Clip.antiAlias,
              child: _picking
                  ? Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const SizedBox(
                          height: 28,
                          width: 28,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        ),
                        const SizedBox(height: 12),
                        Text(
                          'Preparing media…',
                          style: TextStyle(color: surfaces.textSecondary),
                        ),
                      ],
                    )
                  : file == null
                  ? Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.add_a_photo_outlined,
                            size: 40, color: surfaces.textMuted),
                        const SizedBox(height: 8),
                        Text(
                          'Tap to add a photo, video, or audio',
                          style: TextStyle(color: surfaces.textSecondary),
                        ),
                      ],
                    )
                  : _isAudio
                      ? _buildAudioPreview(file, surfaces)
                      : _kind == FeedMediaKind.video
                          ? _PickedVideoPreview(
                              key: ValueKey(file.path),
                              file: file,
                            )
                          : Image.file(file,
                              fit: BoxFit.cover, width: double.infinity),
            ),
          ),
          if (file != null)
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                if (_isAudio)
                  TextButton.icon(
                    onPressed: _uploading || _picking ? null : _pickCover,
                    icon: const Icon(Icons.image_outlined, size: 18),
                    label: Text(_cover == null ? 'Add picture' : 'Change picture'),
                  ),
                if (_isAudio && _cover != null)
                  TextButton.icon(
                    onPressed: _uploading || _picking
                        ? null
                        : () => setState(() => _cover = null),
                    icon: const Icon(Icons.close, size: 18),
                    label: const Text('Remove'),
                  ),
                if (_kind == FeedMediaKind.image)
                  TextButton.icon(
                    onPressed: _uploading || _picking ? null : _editPhoto,
                    icon: const Icon(Icons.crop, size: 18),
                    label: const Text('Edit'),
                  ),
                TextButton.icon(
                  onPressed: _uploading || _picking ? null : _showPickSheet,
                  icon: const Icon(Icons.swap_horiz, size: 18),
                  label: const Text('Change'),
                ),
              ],
            ),
          if (file != null && _kind != FeedMediaKind.audio) ...[
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.music_note_outlined),
              title: Text(_soundtrack == null ? 'Add audio' : _soundtrack!.label),
              subtitle: const Text('A song you liked on Networx Radio'),
              trailing: _soundtrack == null
                  ? const Icon(Icons.chevron_right)
                  : IconButton(
                      icon: const Icon(Icons.close),
                      onPressed: _uploading
                          ? null
                          : () => setState(() => _soundtrack = null),
                    ),
              onTap: _uploading ? null : _pickSoundtrack,
            ),
          ],
          if (file != null && _kind == FeedMediaKind.video)
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('Mute original video'),
              subtitle: const Text(
                'Turn off the video sound and use a song from Networx Radio',
              ),
              value: _videoMuted,
              onChanged: _uploading
                  ? null
                  : (value) => setState(() => _videoMuted = value),
            ),
          if (file != null)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.person_add_alt_outlined),
              title: Text(_tags.isEmpty
                  ? 'Tag people'
                  : _tags.map((user) => user.label).join(', ')),
              trailing: const Icon(Icons.chevron_right),
              onTap: _uploading ? null : _pickTags,
            ),
          const SizedBox(height: 8),
          TextField(
            controller: _captionCtrl,
            decoration: const InputDecoration(
              hintText: 'Write a caption (optional)',
              border: OutlineInputBorder(),
            ),
            maxLines: 3,
            maxLength: 280,
            enabled: !_uploading,
          ),
          if (_error != null) ...[
            const SizedBox(height: 4),
            Text(
              _error!,
              style: TextStyle(color: scheme.error, fontSize: 13),
            ),
          ],
          const SizedBox(height: 16),
          FilledButton(
            onPressed: _uploading || _picking || file == null ? null : _publish,
            child: Text(_uploading ? _uploadLabel : 'Publish'),
          ),
          if (_uploading) ...[
            const SizedBox(height: 12),
            ClipRRect(
              borderRadius: BorderRadius.circular(999),
              child: LinearProgressIndicator(
                value: _savingUpload ? null : _uploadFraction,
                minHeight: 6,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              _savingUpload
                  ? 'Upload complete — saving your post. Keep this screen open.'
                  : _totalBytes <= 0
                      ? 'Preparing your upload…'
                      : '${_mb(_sentBytes)} of ${_mb(_totalBytes)} MB sent',
              style: TextStyle(color: surfaces.textSecondary, fontSize: 12),
            ),
          ],
        ],
      ),
    );
  }

  String get _uploadLabel {
    if (_savingUpload) return 'Saving…';
    final fraction = _uploadFraction;
    if (fraction == null) return 'Uploading…';
    return 'Uploading ${(fraction * 100).round()}%';
  }
}

/// Shows the take in the composer so it stays visible while writing a caption.
class _PickedVideoPreview extends StatefulWidget {
  const _PickedVideoPreview({super.key, required this.file});

  final File file;

  @override
  State<_PickedVideoPreview> createState() => _PickedVideoPreviewState();
}

class _PickedVideoPreviewState extends State<_PickedVideoPreview> {
  VideoPlayerController? _controller;
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    final controller = VideoPlayerController.file(widget.file);
    _controller = controller;
    unawaited(controller.initialize().then((_) {
      if (!mounted) return;
      setState(() {});
    }).catchError((_) {
      if (mounted) setState(() => _failed = true);
    }));
  }

  @override
  void dispose() {
    unawaited(_controller?.dispose() ?? Future<void>.value());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final controller = _controller;
    if (_failed || controller == null || !controller.value.isInitialized) {
      return const Center(child: Icon(Icons.movie_outlined, size: 40));
    }
    return GestureDetector(
      onTap: () {
        if (controller.value.isPlaying) {
          controller.pause();
        } else {
          controller.play();
        }
        setState(() {});
      },
      child: Stack(
        alignment: Alignment.center,
        fit: StackFit.expand,
        children: [
          FittedBox(
            fit: BoxFit.cover,
            child: SizedBox(
              width: controller.value.size.width,
              height: controller.value.size.height,
              child: VideoPlayer(controller),
            ),
          ),
          if (!controller.value.isPlaying)
            const Icon(Icons.play_circle_fill, color: Colors.white70, size: 48),
        ],
      ),
    );
  }
}
