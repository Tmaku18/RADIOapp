import 'dart:io';

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:image_picker/image_picker.dart';
import 'package:video_player/video_player.dart';

import '../../core/services/api_service.dart';

class ProfileStory {
  const ProfileStory({
    required this.id,
    required this.mediaUrl,
    required this.mediaMime,
    required this.caption,
    required this.visibility,
    required this.mine,
  });

  final String id;
  final String mediaUrl;
  final String? mediaMime;
  final String? caption;
  final String visibility;
  final bool mine;

  factory ProfileStory.fromJson(Map<String, dynamic> json) {
    return ProfileStory(
      id: (json['id'] ?? '').toString(),
      mediaUrl: (json['mediaUrl'] ?? '').toString(),
      mediaMime: json['mediaMime']?.toString(),
      caption: json['caption']?.toString(),
      visibility: (json['visibility'] ?? 'public').toString(),
      mine: json['mine'] == true,
    );
  }
}

class ProfileStoriesService {
  final ApiService _api = ApiService();

  Future<List<ProfileStory>> list(String userId) async {
    final res = await _api.get('profile-stories/user/$userId');
    if (res is! Map) return const [];
    final raw = (res['stories'] as List?) ?? const [];
    return raw
        .whereType<Map>()
        .map((e) => ProfileStory.fromJson(e.map((k, v) => MapEntry(k.toString(), v))))
        .toList();
  }

  Future<void> createImage(File file) async {
    await _api.postMultipart('profile-stories', {'visibility': 'public'}, [
      await http.MultipartFile.fromPath('file', file.path),
    ]);
  }

  Future<void> createVideo(File file) async {
    final ticket = await _api.post('profile-stories/upload-url', {
      'filename': 'story.mp4',
      'contentType': 'video/mp4',
    });
    if (ticket is! Map) throw Exception('Could not upload');
    final signedUrl = '${ticket['signedUrl'] ?? ''}'.trim();
    final path = '${ticket['path'] ?? ''}'.trim();
    if (signedUrl.isEmpty || path.isEmpty) throw Exception('Could not upload');
    await _api.putFileToSignedUrl(signedUrl, file, contentType: 'video/mp4');
    await _api.post('profile-stories', {
      'path': path,
      'contentType': 'video/mp4',
      'visibility': 'public',
    });
  }

  Future<void> remove(String id) => _api.delete('profile-stories/$id');
}

class ProfileStoryRing extends StatefulWidget {
  const ProfileStoryRing({
    super.key,
    required this.userId,
    required this.child,
    this.mine = false,
    this.hidePrivate = false,
  });

  final String userId;
  final Widget child;
  final bool mine;
  final bool hidePrivate;

  @override
  State<ProfileStoryRing> createState() => _ProfileStoryRingState();
}

class _ProfileStoryRingState extends State<ProfileStoryRing> {
  final ProfileStoriesService _stories = ProfileStoriesService();
  List<ProfileStory> _items = const [];

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final items = await _stories.list(widget.userId);
      if (mounted) setState(() => _items = items);
    } catch (_) {}
  }

  List<ProfileStory> get _visible => _items
      .where((story) => !widget.hidePrivate || story.visibility == 'public')
      .toList();

  Future<void> _add() async {
    final picker = ImagePicker();
    final choice = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.photo_outlined),
              title: const Text('Photo'),
              onTap: () => Navigator.pop(context, 'photo'),
            ),
            ListTile(
              leading: const Icon(Icons.videocam_outlined),
              title: const Text('Video, up to a minute'),
              onTap: () => Navigator.pop(context, 'video'),
            ),
          ],
        ),
      ),
    );
    if (choice == null) return;
    if (choice == 'photo') {
      final picked = await picker.pickImage(source: ImageSource.gallery, imageQuality: 85);
      if (picked == null) return;
      await _stories.createImage(File(picked.path));
    } else {
      final picked = await picker.pickVideo(
        source: ImageSource.gallery,
        maxDuration: const Duration(seconds: 60),
      );
      if (picked == null) return;
      final file = File(picked.path);
      final controller = VideoPlayerController.file(file);
      try {
        await controller.initialize();
        if (controller.value.duration.inSeconds > 60) {
          if (mounted) {
            ScaffoldMessenger.of(context).showSnackBar(
              const SnackBar(content: Text('Stories have to be a minute or less.')),
            );
          }
          return;
        }
      } finally {
        await controller.dispose();
      }
      await _stories.createVideo(file);
    }
    await _load();
  }

  void _open(List<ProfileStory> visible) {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => _StoryViewer(
          stories: visible,
          onDelete: (story) async {
            await _stories.remove(story.id);
            await _load();
          },
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final visible = _visible;
    Widget photo = widget.child;
    if (visible.isNotEmpty) {
      photo = GestureDetector(
        onTap: () => _open(visible),
        child: Container(
          padding: const EdgeInsets.all(3),
          decoration: const BoxDecoration(
            shape: BoxShape.circle,
            gradient: LinearGradient(
              colors: [Color(0xFFF59E0B), Color(0xFFD946EF)],
            ),
          ),
          child: Container(
            padding: const EdgeInsets.all(2),
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: Theme.of(context).colorScheme.surface,
            ),
            child: widget.child,
          ),
        ),
      );
    }

    if (!widget.mine) return photo;

    return Stack(
      clipBehavior: Clip.none,
      children: [
        photo,
        Positioned(
          right: -2,
          bottom: -2,
          child: Material(
            color: const Color(0xFF22D3EE),
            shape: const CircleBorder(),
            child: InkWell(
              customBorder: const CircleBorder(),
              onTap: _add,
              child: const SizedBox(
                width: 22,
                height: 22,
                child: Icon(Icons.add, size: 16, color: Colors.black),
              ),
            ),
          ),
        ),
      ],
    );
  }
}

class _StoryViewer extends StatefulWidget {
  const _StoryViewer({required this.stories, required this.onDelete});

  final List<ProfileStory> stories;
  final Future<void> Function(ProfileStory story) onDelete;

  @override
  State<_StoryViewer> createState() => _StoryViewerState();
}

class _StoryViewerState extends State<_StoryViewer> {
  int _index = 0;
  VideoPlayerController? _video;

  @override
  void initState() {
    super.initState();
    _prepare();
  }

  @override
  void dispose() {
    _video?.dispose();
    super.dispose();
  }

  Future<void> _prepare() async {
    await _video?.dispose();
    _video = null;
    final story = widget.stories[_index];
    if ((story.mediaMime ?? '').startsWith('video/')) {
      final controller = VideoPlayerController.networkUrl(Uri.parse(story.mediaUrl));
      await controller.initialize();
      await controller.play();
      if (!mounted) {
        await controller.dispose();
        return;
      }
      setState(() => _video = controller);
    } else if (mounted) {
      setState(() {});
    }
  }

  void _next() {
    if (_index >= widget.stories.length - 1) {
      Navigator.pop(context);
      return;
    }
    setState(() => _index += 1);
    _prepare();
  }

  @override
  Widget build(BuildContext context) {
    final story = widget.stories[_index];
    final video = _video;
    return Scaffold(
      backgroundColor: Colors.black,
      body: Stack(
        fit: StackFit.expand,
        children: [
          if (video != null && video.value.isInitialized)
            Center(child: AspectRatio(aspectRatio: video.value.aspectRatio, child: VideoPlayer(video)))
          else
            Center(child: Image.network(story.mediaUrl, fit: BoxFit.contain)),
          Row(
            children: [
              Expanded(child: GestureDetector(onTap: () {
                if (_index == 0) return;
                setState(() => _index -= 1);
                _prepare();
              })),
              Expanded(child: GestureDetector(onTap: _next)),
            ],
          ),
          Positioned(
            top: MediaQuery.paddingOf(context).top + 12,
            left: 12,
            right: 12,
            child: Row(
              children: [
                Expanded(
                  child: LinearProgressIndicator(
                    value: (_index + 1) / widget.stories.length,
                    color: Colors.white,
                    backgroundColor: Colors.white24,
                  ),
                ),
                IconButton(
                  onPressed: () => Navigator.pop(context),
                  icon: const Icon(Icons.close, color: Colors.white),
                ),
              ],
            ),
          ),
          if ((story.caption ?? '').isNotEmpty)
            Positioned(
              left: 16,
              right: 16,
              bottom: 32,
              child: Text(story.caption!, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white)),
            ),
          if (story.mine)
            Positioned(
              right: 12,
              bottom: 24,
              child: TextButton(
                onPressed: () async {
                  await widget.onDelete(story);
                  if (context.mounted) Navigator.pop(context);
                },
                child: const Text('Delete', style: TextStyle(color: Colors.white)),
              ),
            ),
        ],
      ),
    );
  }
}
