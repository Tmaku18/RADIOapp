import 'dart:async';
import 'dart:io';

import 'package:audio_session/audio_session.dart';
import 'package:camera/camera.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:just_audio/just_audio.dart';
import 'package:video_player/video_player.dart';

import '../../core/navigation/home_tab_intent.dart';
import '../../core/services/audio_player_service.dart';
import '../../core/services/pro_networx_service.dart';
import '../../core/services/radio_share.dart';
import '../../core/services/social_share.dart';
import '../../core/services/song_stories_service.dart';
import '../../widgets/camera_stage.dart';
import '../../widgets/capture_shutter.dart';
import 'widgets/artist_credit_sticker.dart';
import 'widgets/social_share_bar.dart';

/// Front camera on the radio player. The mic and the song are both saved
/// into the clip so the feed, Instagram, Snapchat, and TikTok can play them.
class RadioCaptureScreen extends StatefulWidget {
  const RadioCaptureScreen({
    super.key,
    required this.audioUrl,
    required this.title,
    required this.artistName,
    this.artistId,
    this.songId,
    this.stationId,
    this.durationMs,
    this.startMs,
  });

  final String audioUrl;
  final String title;
  final String artistName;
  final String? artistId;
  final String? songId;
  final String? stationId;
  final int? durationMs;

  /// Where in the full song the clip should start. When this is set, the
  /// clip does not follow the live radio playhead.
  final int? startMs;

  @override
  State<RadioCaptureScreen> createState() => _RadioCaptureScreenState();
}

enum _CapturePhase { preparing, ready, recording, mixing, review, failed }

/// One finger drags, two fingers pinch. A tap that does not move can edit.
class _PinchBox extends StatefulWidget {
  const _PinchBox({
    required this.baseScale,
    required this.onMove,
    required this.onScale,
    required this.child,
    this.onTap,
  });

  final double baseScale;
  final void Function(double dx, double dy) onMove;
  final ValueChanged<double> onScale;
  final VoidCallback? onTap;
  final Widget child;

  @override
  State<_PinchBox> createState() => _PinchBoxState();
}

class _PinchBoxState extends State<_PinchBox> {
  double _startScale = 1;
  bool _moved = false;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onScaleStart: (_) {
        _startScale = widget.baseScale;
        _moved = false;
      },
      onScaleUpdate: (details) {
        if (details.focalPointDelta.distance > 2 ||
            (details.pointerCount > 1 && (details.scale - 1).abs() > 0.03)) {
          _moved = true;
        }
        widget.onMove(details.focalPointDelta.dx, details.focalPointDelta.dy);
        if (details.pointerCount > 1) {
          widget.onScale((_startScale * details.scale).clamp(0.4, 3.5));
        }
      },
      onScaleEnd: (_) {
        if (!_moved) widget.onTap?.call();
      },
      child: widget.child,
    );
  }
}

/// Sits above the review tray so a drag on the credit is not stolen by the
/// tray's scroll view. Empty space still passes taps through to the buttons.
class _CreditDragOverlay extends StatelessWidget {
  const _CreditDragOverlay({
    required this.aspectRatio,
    required this.dx,
    required this.dy,
    required this.scale,
    required this.showCredit,
    required this.words,
    required this.onMove,
    required this.onScale,
    required this.onWordMove,
    required this.onWordScale,
    required this.onWordTap,
  });

  final double aspectRatio;
  final double dx;
  final double dy;
  final double scale;
  final bool showCredit;
  final List<ClipWord> words;
  final void Function(double dx, double dy) onMove;
  final ValueChanged<double> onScale;
  final void Function(String id, double x, double y) onWordMove;
  final void Function(String id, double scale) onWordScale;
  final ValueChanged<ClipWord> onWordTap;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final maxW = constraints.maxWidth;
        final maxH = constraints.maxHeight;
        if (maxW <= 0 || maxH <= 0) return const SizedBox.shrink();
        final fitted = applyBoxFit(
          BoxFit.contain,
          Size(aspectRatio * 1000, 1000),
          Size(maxW, maxH),
        );
        final videoW = fitted.destination.width;
        final videoH = fitted.destination.height;
        if (videoW <= 0 || videoH <= 0) return const SizedBox.shrink();
        final left = (maxW - videoW) / 2;
        final top = (maxH - videoH) / 2;
        final hitW = videoW * 0.84 < 140 ? 140.0 : videoW * 0.84;
        final hitH = videoW * 0.34 * scale < 96 ? 96.0 : videoW * 0.34 * scale;
        final shortest = videoW < videoH ? videoW : videoH;
        return Stack(
          children: [
            for (final word in words)
              Positioned(
                left: left + videoW * word.x,
                top: top + videoH * word.y,
                child: FractionalTranslation(
                  translation: const Offset(-0.5, -0.5),
                  child: _PinchBox(
                    onMove: (deltaX, deltaY) => onWordMove(
                      word.id,
                      (word.x + deltaX / videoW).clamp(0.08, 0.92),
                      (word.y + deltaY / videoH).clamp(0.08, 0.92),
                    ),
                    onScale: (next) => onWordScale(word.id, next),
                    onTap: () => onWordTap(word),
                    baseScale: word.scale,
                    child: Text(
                      word.text,
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        color: Colors.white,
                        fontWeight: FontWeight.w800,
                        fontSize: (shortest * 0.055 * word.scale).clamp(14.0, 220.0),
                        height: 1.05,
                        shadows: const [
                          Shadow(color: Color(0xCC000000), offset: Offset(0, 2)),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            if (showCredit)
              Positioned(
                left: left + videoW * dx - hitW / 2,
                top: top + videoH * dy - hitH / 2,
                width: hitW,
                height: hitH,
                child: _PinchBox(
                  onMove: (deltaX, deltaY) => onMove(deltaX / videoW, deltaY / videoH),
                  onScale: onScale,
                  baseScale: scale,
                  child: const SizedBox.expand(),
                ),
              ),
          ],
        );
      },
    );
  }
}

class _RadioCaptureScreenState extends State<RadioCaptureScreen> {
  final AudioPlayer _cue = AudioPlayer(
    handleInterruptions: false,
    handleAudioSessionActivation: false,
    androidApplyAudioAttributes: false,
  );

  final GlobalKey<CameraStageState> _stageKey = GlobalKey<CameraStageState>();
  CameraController? _camera;
  VideoPlayerController? _preview;
  bool _locked = false;
  bool _stopOnRelease = false;
  bool _flipping = false;
  Timer? _recordTimer;
  Timer? _holdTimer;
  Future<File>? _audioDownload;
  DateTime? _recordStartedAt;
  int _pressGen = 0;
  bool _holdArmed = false;
  final ValueNotifier<double> _recordProgress = ValueNotifier<double>(0);

  _CapturePhase _phase = _CapturePhase.preparing;
  String? _error;
  File? _clip;
  File? _rawClip;
  bool _mirror = false;
  bool _flipVertical = false;
  bool _torch = false;
  bool _bakedMirror = false;
  bool _bakedFlip = false;
  double _bakedAspect = 0;
  double _cropAspect = 0;
  bool _cropping = false;
  bool _held = false;
  bool _released = false;
  bool _posting = false;
  bool _postingStory = false;
  String _storyVisibility = 'public';
  bool _applyingCredit = false;
  ArtistCreditStyle? _creditStyle = ArtistCreditStyle.words;
  double _creditX = 0.5;
  double _creditY = 0.58;
  double _creditScale = 1;
  final List<ClipWord> _words = [];
  String? _burnKey;
  File? _burned;
  bool _stopping = false;
  int _startMs = 0;
  int? _knownDurationMs;
  int _recordStartMs = 0;
  late final TextEditingController _captionCtrl;

  @override
  void initState() {
    super.initState();
    _captionCtrl = TextEditingController(text: _songLine);
    unawaited(_setup());
  }

  @override
  void dispose() {
    _recordTimer?.cancel();
    _holdTimer?.cancel();
    _recordProgress.dispose();
    _captionCtrl.dispose();
    final cam = _camera;
    _camera = null;
    if (cam != null) {
      if (cam.value.isRecordingVideo) {
        unawaited(cam.stopVideoRecording().then((_) {}, onError: (_) {}));
      }
      unawaited(cam.dispose());
    }
    final preview = _preview;
    _preview = null;
    unawaited(preview?.dispose() ?? Future<void>.value());
    unawaited(_releaseRadio());
    super.dispose();
  }

  /// Song line with no link. Shown in the caption box so it can be edited.
  String get _songLine {
    final artist = widget.artistId?.trim() ?? '';
    if (artist.isNotEmpty) {
      return RadioShare.artistLead(
        artistName: widget.artistName,
        songTitle: widget.title,
      );
    }
    final station = widget.stationId?.trim() ?? '';
    if (station.isNotEmpty) return RadioShare.stationLead(station);
    final name = widget.artistName.trim();
    return name.isEmpty ? widget.title : '${widget.title} — $name';
  }

  /// What gets posted. A cleared box still posts the song line, never the link.
  String get _feedCaption {
    final typed = _captionCtrl.text.trim();
    return typed.isEmpty ? _songLine : typed;
  }

  /// Share sheet keeps the link so someone can open the song.
  String get _caption {
    final artist = widget.artistId?.trim() ?? '';
    if (artist.isNotEmpty) {
      return RadioShare.artistMessage(
        artistId: artist,
        artistName: widget.artistName,
        songTitle: widget.title,
        songId: widget.songId,
      );
    }
    final station = widget.stationId?.trim() ?? '';
    if (station.isNotEmpty) return RadioShare.stationMessage(station);
    return _songLine;
  }

  Future<void> _setup() async {
    try {
      await _configureSession();
      await _openCamera();
      // The camera plugin resets the session category while attaching the mic.
      // Put video-recording mode back before the user holds the shutter.
      await _configureSession();
      try {
        await _camera?.prepareForVideoRecording();
      } catch (_) {}
      await _configureSession();
      await _keepRadioAudible();
      _audioDownload = SocialShare.downloadToTemp(widget.audioUrl);
      if (!mounted) return;
      setState(() {
        _phase = _CapturePhase.ready;
        _error = null;
      });
    } catch (error) {
      await _dropCamera();
      if (!mounted) return;
      setState(() {
        _phase = _CapturePhase.failed;
        _error = _friendly(error);
      });
    }
  }

  Future<void> _dropCamera() async {
    final cam = _camera;
    _camera = null;
    if (cam == null) return;
    try {
      if (cam.value.isRecordingVideo) {
        await cam.stopVideoRecording();
      }
    } catch (_) {}
    try {
      await cam.dispose();
    } catch (_) {}
  }

  /// The station stays audible while the camera is up so the listener can
  /// wait for the moment in the song, then press record.
  Future<void> _keepRadioAudible() async {
    final handler = AudioPlayerService.handler;
    if (handler.userPaused || handler.holdsExternalAudio) return;
    try {
      await AudioPlayerService().player.play();
    } catch (_) {}
  }

  /// Freeze the song at the shutter, then free the audio unit for the mic.
  Future<void> _captureSongMoment() async {
    final player = AudioPlayerService().player;
    final chosen = widget.startMs;
    if (chosen != null) {
      _startMs = chosen < 0 ? 0 : chosen;
      _knownDurationMs = widget.durationMs;
    } else {
      try {
        _startMs = player.position.inMilliseconds;
        _knownDurationMs = player.duration?.inMilliseconds ?? widget.durationMs;
      } catch (_) {
        _startMs = 0;
        _knownDurationMs = widget.durationMs;
      }
      if (_startMs < 0) _startMs = 0;
    }
    _recordStartMs = _startMs;
    await _silenceRadioForTake();
  }

  Future<void> _silenceRadioForTake() async {
    final handler = AudioPlayerService.handler;
    if (!_held) {
      handler.holdForExternalAudio();
      _held = true;
    }
    try {
      await handler.reassertExternalSilence();
    } catch (_) {}
    try {
      await handler.hardPauseMusicForCapture();
    } catch (_) {}
    try {
      await handler.releasePlaybackForCapture();
    } catch (_) {}
  }

  /// Back to the live station after a take is thrown away, so they can time
  /// the next one.
  Future<void> _resumeRadioForTiming() async {
    try {
      await _cue.pause();
    } catch (_) {}
    if (_held) {
      _held = false;
      try {
        await AudioPlayerService.restoreMusicSession();
      } catch (_) {}
      AudioPlayerService.handler.releaseExternalAudio();
    }
    await _keepRadioAudible();
  }

  Future<void> _releaseRadio() async {
    if (!_held || _released) return;
    _released = true;
    try {
      await _cue.dispose();
    } catch (_) {}
    try {
      await AudioPlayerService.restoreMusicSession();
    } catch (_) {}
    AudioPlayerService.handler.releaseExternalAudio();
  }

  Future<void> _configureSession() async {
    final session = await AudioSession.instance;
    try {
      await session.configure(
        AudioSessionConfiguration(
          avAudioSessionCategory: AVAudioSessionCategory.playAndRecord,
          avAudioSessionCategoryOptions:
              AVAudioSessionCategoryOptions.defaultToSpeaker |
              AVAudioSessionCategoryOptions.allowBluetooth |
              AVAudioSessionCategoryOptions.mixWithOthers,
          // videoRecording mode will not play audio at the same time. The song
          // cue and the finished clip then die, and the take never finishes.
          avAudioSessionMode: AVAudioSessionMode.defaultMode,
          avAudioSessionRouteSharingPolicy:
              AVAudioSessionRouteSharingPolicy.defaultPolicy,
          avAudioSessionSetActiveOptions: AVAudioSessionSetActiveOptions.none,
          androidAudioAttributes: const AndroidAudioAttributes(
            contentType: AndroidAudioContentType.music,
            flags: AndroidAudioFlags.none,
            usage: AndroidAudioUsage.media,
          ),
          androidAudioFocusGainType: AndroidAudioFocusGainType.gain,
          androidWillPauseWhenDucked: false,
        ),
      );
    } catch (_) {}
    try {
      await session.setActive(true);
    } catch (_) {
      await Future<void>.delayed(const Duration(milliseconds: 200));
      try {
        await session.setActive(true);
      } catch (_) {}
    }
  }

  Future<void> _openCamera([
    CameraLensDirection facing = CameraLensDirection.front,
  ]) async {
    final cameras = await availableCameras();
    if (cameras.isEmpty) {
      throw Exception('Allow camera access to record');
    }
    var chosen = cameras.first;
    for (final cam in cameras) {
      if (cam.lensDirection == facing) {
        chosen = cam;
        break;
      }
    }
    final camera = CameraController(
      chosen,
      // 16:9. The medium preset is 4:3, and stretching that to the phone
      // bows the picture.
      ResolutionPreset.high,
      enableAudio: true,
    );
    _camera = camera;
    try {
      await camera.initialize();
      try {
        await camera.lockCaptureOrientation(DeviceOrientation.portraitUp);
      } catch (_) {}
      final front = chosen.lensDirection == CameraLensDirection.front;
      // iOS writes the front camera upside down. Android already mirrors the
      // viewfinder in Flutter, so that mirror has to be baked into the file.
      _flipVertical = front && Platform.isIOS;
      _mirror = front && Platform.isAndroid;
      _torch = false;
      try {
        await camera.setFlashMode(FlashMode.off);
      } catch (_) {}
    } catch (error) {
      _camera = null;
      try {
        await camera.dispose();
      } catch (_) {}
      rethrow;
    }
    if (!mounted) return;
    setState(() {});
  }

  Future<void> _flipCamera() async {
    final current = _camera;
    if (_flipping || current == null || _phase != _CapturePhase.ready) return;
    final wasFront =
        current.description.lensDirection == CameraLensDirection.front;
    final facing = wasFront
        ? CameraLensDirection.back
        : CameraLensDirection.front;
    setState(() {
      _flipping = true;
      _error = null;
    });
    try {
      final cameras = await availableCameras();
      if (!cameras.any((c) => c.lensDirection == facing)) return;
      setState(() => _camera = null);
      try {
        await current.dispose();
      } catch (_) {}
      // iOS keeps the old session for a moment. Opening the other lens
      // immediately was coming back as the same camera.
      await Future<void>.delayed(const Duration(milliseconds: 250));
      if (!mounted) return;
      try {
        await _openCamera(facing);
      } catch (_) {
        await _openCamera(current.description.lensDirection);
      }
      await _configureSession();
      try {
        await _camera?.prepareForVideoRecording();
      } catch (_) {}
      await _configureSession();
    } catch (error) {
      if (!mounted) return;
      setState(() {
        if (_camera == null) _phase = _CapturePhase.failed;
        _error = _friendly(error);
      });
    } finally {
      if (mounted) setState(() => _flipping = false);
    }
  }

  Future<void> _startCue() async {
    try {
      if (_cue.audioSource == null) {
        await _cue.setUrl(widget.audioUrl);
      }
      await _cue.seek(Duration(milliseconds: _recordStartMs));
      await _cue.setVolume(0.9);
      await _cue.play();
    } catch (_) {}
  }

  int _lengthFrom(int startMs) {
    final total = _knownDurationMs;
    if (total == null || total <= startMs) return SocialShare.clipMs;
    final remain = total - startMs;
    if (remain < 1000) return 1000;
    if (remain > SocialShare.clipMs) return SocialShare.clipMs;
    return remain;
  }

  Future<File> _songFile() async {
    final pending = _audioDownload;
    if (pending == null) {
      throw Exception('Could not download the song');
    }
    return pending;
  }

  void _shutterDown() {
    if (_locked) {
      _stopOnRelease = true;
      return;
    }
    if (_phase != _CapturePhase.ready || _stopping || _flipping) return;
    final gen = ++_pressGen;
    _holdArmed = false;
    _holdTimer?.cancel();
    _holdTimer = Timer(const Duration(milliseconds: 450), () async {
      if (!mounted || gen != _pressGen) return;
      _holdArmed = true;
      await _startVideo();
      if (!mounted || gen == _pressGen || _locked) return;
      if (_phase == _CapturePhase.recording) unawaited(_stopVideo());
    });
  }

  void _lockRecording() {
    if (_phase != _CapturePhase.recording || _locked) return;
    _holdTimer?.cancel();
    _pressGen++;
    _holdArmed = false;
    setState(() => _locked = true);
  }

  void _shutterUp() {
    if (_locked) {
      if (_stopOnRelease) {
        _stopOnRelease = false;
        unawaited(_stopVideo());
      }
      return;
    }
    _holdTimer?.cancel();
    final armed = _holdArmed;
    _pressGen++;
    _holdArmed = false;
    if (armed || _phase == _CapturePhase.recording) {
      unawaited(_stopVideo());
      return;
    }
    if (_phase == _CapturePhase.ready) unawaited(_takePhoto());
  }

  Future<void> _takePhoto() async {
    final cam = _camera;
    if (cam == null ||
        !cam.value.isInitialized ||
        _phase != _CapturePhase.ready) {
      return;
    }
    setState(() => _phase = _CapturePhase.mixing);
    try {
      await _captureSongMoment();
      final shot = await cam.takePicture();
      try {
        final song = await _songFile();
        final out = await SocialShare.imageWithAudio(
          imagePath: shot.path,
          audioPath: song.path,
          startMs: _startMs,
          durationMs: _lengthFrom(_startMs),
        );
        await _showClip(File(out));
      } catch (error) {
        if (!mounted) return;
        await _resumeRadioForTiming();
        if (!mounted) return;
        setState(() {
          _phase = _CapturePhase.ready;
          _error = _friendly(error);
        });
      }
    } catch (error) {
      if (!mounted) return;
      await _resumeRadioForTiming();
      if (!mounted) return;
      setState(() {
        _phase = _CapturePhase.ready;
        _error = _friendly(error);
      });
    }
  }

  Future<void> _startVideo() async {
    final cam = _camera;
    if (cam == null ||
        !cam.value.isInitialized ||
        _phase != _CapturePhase.ready) {
      return;
    }
    try {
      await _captureSongMoment();
      try {
        await cam.prepareForVideoRecording();
      } catch (_) {}
      await _configureSession();
      await _applyTorch();
      await cam.startVideoRecording();
      _recordStartedAt = DateTime.now();
      _recordProgress.value = 0;
      _recordTimer?.cancel();
      _recordTimer = Timer.periodic(const Duration(milliseconds: 50), (timer) {
        final started = _recordStartedAt;
        if (started == null) return;
        final elapsed = DateTime.now().difference(started);
        final cap = Duration(milliseconds: SocialShare.clipMs);
        _recordProgress.value = (elapsed.inMilliseconds / cap.inMilliseconds)
            .clamp(0, 1);
        if (elapsed >= cap) {
          timer.cancel();
          unawaited(_stopVideo());
        }
      });
      if (!mounted) return;
      setState(() => _phase = _CapturePhase.recording);
      unawaited(_startCue());
    } catch (error) {
      await _resumeRadioForTiming();
      if (!mounted) return;
      setState(() => _error = _friendly(error));
    }
  }

  Future<void> _stopVideo() async {
    if (_stopping) return;
    _stopping = true;
    _recordTimer?.cancel();
    _locked = false;
    _stopOnRelease = false;
    final cam = _camera;
    final started = _recordStartedAt;
    if (cam == null || !cam.value.isRecordingVideo) {
      _stopping = false;
      _recordStartedAt = null;
      if (mounted) setState(() {});
      return;
    }
    if (mounted) {
      setState(() => _phase = _CapturePhase.mixing);
      _recordProgress.value = 0;
    }
    try {
      await _cue.pause();
    } catch (_) {}
    try {
      final recorded = await cam.stopVideoRecording();
      _rawClip = File(recorded.path);
      _cropAspect = 0;
      final elapsed = started == null
          ? Duration.zero
          : DateTime.now().difference(started);
      _recordStartedAt = null;
      if (elapsed < const Duration(milliseconds: 500)) {
        await _resumeRadioForTiming();
        if (!mounted) return;
        setState(() => _phase = _CapturePhase.ready);
        return;
      }
      File clip;
      String? warning;
      try {
        final song = await _songFile();
        final out = await SocialShare.attachAudio(
          videoPath: recorded.path,
          audioPath: song.path,
          startMs: _recordStartMs,
          durationMs: _lengthFrom(_recordStartMs),
          mirror: _mirror,
          flipVertical: _flipVertical,
        );
        clip = File(out);
      } catch (error) {
        warning = _friendly(error);
        clip = await _playableCopy(File(recorded.path));
      }
      _bakedMirror = _mirror;
      _bakedFlip = _flipVertical;
      _bakedAspect = 0;
      await _showClip(clip, warning: warning);
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _phase = _CapturePhase.ready;
        _error = _friendly(error);
      });
    } finally {
      _stopping = false;
    }
  }

  Future<File> _playableCopy(File recorded) async {
    try {
      final cleaned = await SocialShare.makePlayable(
        recorded.path,
        mirror: _mirror,
        flipVertical: _flipVertical,
      );
      final file = File(cleaned);
      if (await file.exists() && await file.length() > 1000) return file;
    } catch (_) {}
    return recorded;
  }

  Future<VideoPlayerController?> _openClipFile(File file) async {
    Object? lastError;
    for (var attempt = 0; attempt < 2; attempt++) {
      final next = VideoPlayerController.file(file);
      try {
        await next.initialize().timeout(const Duration(seconds: 6));
        return next;
      } catch (error) {
        lastError = error;
        try {
          await next.dispose();
        } catch (_) {}
        await Future<void>.delayed(Duration(milliseconds: 250 * (attempt + 1)));
      }
    }
    if (lastError != null) {
      debugPrint('RadioCapture preview: $lastError');
    }
    return null;
  }

  Future<void> _showClip(File file, {String? warning}) async {
    try {
      await _cue.pause();
    } catch (_) {}
    // Opening the file while the camera session is still up works. Switching
    // to a music-only session first is what made the preview fail.
    var controller = await _openClipFile(file);
    if (controller == null) {
      try {
        final session = await AudioSession.instance;
        await session.configure(const AudioSessionConfiguration.music());
        await session.setActive(true);
        await AudioPlayerService.handler.reassertExternalSilence();
      } catch (_) {}
      controller = await _openClipFile(file);
    }
    if (controller == null) {
      final saved = await file.exists() && await file.length() > 1000;
      if (!saved) {
        throw Exception('Could not play the clip');
      }
      _clip = file;
      if (!mounted) return;
      setState(() {
        _phase = _CapturePhase.review;
        _error =
            warning ?? 'The clip is saved, but the preview could not start.';
      });
      return;
    }
    await controller.setLooping(true);
    await controller.setVolume(1);
    try {
      await controller.play();
    } catch (_) {}
    await AudioPlayerService.handler.reassertExternalSilence();
    final previous = _preview;
    _preview = controller;
    _clip = file;
    await previous?.dispose();
    if (!mounted) return;
    setState(() {
      _phase = _CapturePhase.review;
      _error = warning;
    });
  }

  Future<void> _retake() async {
    final previous = _preview;
    _preview = null;
    _clip = null;
    _rawClip = null;
    _cropAspect = 0;
    _bakedAspect = 0;
    _bakedMirror = _mirror;
    _bakedFlip = _flipVertical;
    _burned = null;
    _burnKey = null;
    _words.clear();
    await previous?.dispose();
    try {
      await _cue.pause();
    } catch (_) {}
    try {
      await _configureSession();
    } catch (_) {}
    await AudioPlayerService.handler.reassertExternalSilence();
    if (!mounted) return;
    setState(() {
      _phase = _CapturePhase.ready;
      _error = null;
    });
  }

  String get _creditKey {
    final words = _words
        .map(
          (word) =>
              '${word.text}|${word.x.toStringAsFixed(3)}|${word.y.toStringAsFixed(3)}|${word.scale.toStringAsFixed(2)}',
        )
        .join(';');
    return '${_creditStyle?.name}|${_creditX.toStringAsFixed(3)}|${_creditY.toStringAsFixed(3)}|${_creditScale.toStringAsFixed(2)}|$words';
  }

  bool get _hasMarks => _creditStyle != null || _words.isNotEmpty;

  Future<void> _typeWord({ClipWord? word, required double x, required double y}) async {
    if (_applyingCredit) return;
    final controller = TextEditingController(text: word?.text ?? '');
    final typed = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      backgroundColor: const Color(0xFF121214),
      builder: (sheetContext) {
        return Padding(
          padding: EdgeInsets.only(
            left: 16,
            right: 16,
            top: 16,
            bottom: MediaQuery.viewInsetsOf(sheetContext).bottom + 16,
          ),
          child: TextField(
            controller: controller,
            autofocus: true,
            maxLength: 80,
            textInputAction: TextInputAction.done,
            style: const TextStyle(color: Colors.white, fontSize: 18),
            decoration: const InputDecoration(
              hintText: 'Type something',
              hintStyle: TextStyle(color: Colors.white38),
            ),
            onSubmitted: (value) => Navigator.pop(sheetContext, value),
          ),
        );
      },
    );
    controller.dispose();
    if (!mounted || typed == null) return;
    final text = typed.trim();
    setState(() {
      if (word != null) {
        final index = _words.indexWhere((item) => item.id == word.id);
        if (index < 0) return;
        if (text.isEmpty) {
          _words.removeAt(index);
        } else {
          _words[index] = word.copy(text: text);
        }
        return;
      }
      if (text.isEmpty) return;
      _words.add(
        ClipWord(
          id: DateTime.now().microsecondsSinceEpoch.toString(),
          text: text,
          x: x,
          y: y,
          scale: 1,
        ),
      );
    });
  }

  Future<File> _clipWithCredit() async {
    final source = _clip;
    if (source == null) throw Exception('Record a clip first');
    if (!_hasMarks) return source;
    final cached = _burned;
    if (_burnKey == _creditKey && cached != null && await cached.exists()) {
      return cached;
    }
    final aspect = _preview?.value.aspectRatio ?? (9 / 16);
    final png = await ArtistCreditPainter.renderPng(
      title: widget.title,
      artist: widget.artistName,
      style: _creditStyle,
      dx: _creditX,
      dy: _creditY,
      scale: _creditScale,
      aspect: aspect,
      words: List<ClipWord>.of(_words),
    );
    final out = await SocialShare.burnOverlay(
      videoPath: source.path,
      overlayPath: png.path,
    );
    final file = File(out);
    _burned = file;
    _burnKey = _creditKey;
    return file;
  }

  Future<void> _applyTorch() async {
    final cam = _camera;
    if (cam == null || !cam.value.isInitialized) return;
    try {
      await cam.setFlashMode(_torch ? FlashMode.torch : FlashMode.off);
    } catch (_) {
      if (_torch && mounted) {
        setState(() => _torch = false);
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Flash is not available on this camera.')),
        );
      }
    }
  }

  Future<void> _toggleTorch() async {
    if (_camera == null || _flipping) return;
    setState(() => _torch = !_torch);
    await _applyTorch();
  }

  /// Rebuild the take from the original camera file so mirror, flip, and
  /// crop match the buttons. The picture updates immediately; the file
  /// catches up when the export finishes.
  Future<void> _reprocess({
    bool? mirror,
    bool? flipVertical,
    double? aspect,
  }) async {
    final raw = _rawClip;
    if (raw == null ||
        _cropping ||
        _posting ||
        _postingStory ||
        _applyingCredit) {
      return;
    }
    final nextMirror = mirror ?? _mirror;
    final nextFlip = flipVertical ?? _flipVertical;
    final nextAspect = aspect ?? _cropAspect;
    if (nextMirror == _mirror &&
        nextFlip == _flipVertical &&
        (nextAspect - _cropAspect).abs() < 0.001 &&
        nextMirror == _bakedMirror &&
        nextFlip == _bakedFlip &&
        (nextAspect - _bakedAspect).abs() < 0.001) {
      return;
    }
    setState(() {
      _mirror = nextMirror;
      _flipVertical = nextFlip;
      _cropAspect = nextAspect;
      _cropping = true;
      _error = null;
    });
    try {
      File clip;
      try {
        final song = await _songFile();
        final out = await SocialShare.attachAudio(
          videoPath: raw.path,
          audioPath: song.path,
          startMs: _recordStartMs,
          durationMs: _lengthFrom(_recordStartMs),
          mirror: nextMirror,
          flipVertical: nextFlip,
          cropAspect: nextAspect,
        );
        clip = File(out);
      } catch (_) {
        final cleaned = await SocialShare.makePlayable(
          raw.path,
          mirror: nextMirror,
          flipVertical: nextFlip,
          cropAspect: nextAspect,
        );
        clip = File(cleaned);
      }
      _burned = null;
      _burnKey = null;
      _bakedMirror = nextMirror;
      _bakedFlip = nextFlip;
      _bakedAspect = nextAspect;
      await _showClip(clip);
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _mirror = _bakedMirror;
        _flipVertical = _bakedFlip;
        _cropAspect = _bakedAspect;
        _error = _friendly(error);
      });
    } finally {
      if (mounted) setState(() => _cropping = false);
    }
  }

  double _shownAspect(VideoPlayerController preview) {
    if (_cropAspect > 0.05) return _cropAspect;
    final aspect = preview.value.aspectRatio;
    return aspect == 0 ? 9 / 16 : aspect;
  }

  Future<void> _post() async {
    if (_clip == null || _posting || _applyingCredit) return;
    setState(() {
      _posting = true;
      _applyingCredit = _hasMarks;
      _error = null;
    });
    try {
      final file = await _clipWithCredit();
      final cover = await SocialShare.posterJpeg(file.path);
      await ProNetworxService().createFeedPostViaStorage(
        file,
        caption: _feedCaption,
        kind: FeedMediaKind.video,
        cover: cover,
      );
      if (!mounted) return;
      SocialFeedRefresh.request();
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Posted to your feed with this song.')),
      );
    } catch (error) {
      if (!mounted) return;
      setState(() => _error = _friendly(error));
    } finally {
      if (mounted) {
        setState(() {
          _posting = false;
          _applyingCredit = false;
        });
      }
    }
  }

  Future<void> _postStory() async {
    final songId = widget.songId;
    if (_clip == null ||
        _postingStory ||
        _applyingCredit ||
        !SongStoriesService.isSongId(songId)) {
      return;
    }
    setState(() {
      _postingStory = true;
      _applyingCredit = _hasMarks;
      _error = null;
    });
    try {
      final file = await _clipWithCredit();
      final artist = widget.artistName.trim();
      await SongStoriesService().postClip(
        file: file,
        songId: songId!,
        visibility: _storyVisibility,
        caption: artist.isEmpty ? widget.title : '${widget.title} — $artist',
      );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            _storyVisibility == 'hidden'
                ? 'Hidden story posted. Only you can see it, for 24 hours.'
                : _storyVisibility == 'private'
                ? 'Private story posted. Friends can see it, for 24 hours.'
                : 'Story posted. It shows on the radio while this song plays, for 24 hours.',
          ),
        ),
      );
    } catch (error) {
      if (!mounted) return;
      final message = _friendly(error);
      setState(() => _error = message);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(message)),
      );
    } finally {
      if (mounted) {
        setState(() {
          _postingStory = false;
          _applyingCredit = false;
        });
      }
    }
  }

  String _friendly(Object error) {
    final text = error.toString();
    if (text.contains('story') || text.contains('song-stories')) {
      return 'The story did not save, so it will not show on the radio.';
    }
    if (text.contains('live stream')) {
      return 'This live stream cannot be saved into a clip.';
    }
    if (text.contains('credit')) {
      return 'Could not add the artist credit.';
    }
    if (text.contains('download') ||
        text.contains('song') ||
        text.contains('Socket') ||
        text.contains('ClientException') ||
        text.contains('Connection') ||
        text.contains('Timeout') ||
        text.contains('timed out')) {
      return 'Could not add the song to this clip.';
    }
    if (text.contains('microphone') ||
        text.contains('Microphone') ||
        text.contains('AudioAccess')) {
      return 'Allow the microphone so your voice is saved with the song.';
    }
    if (text.contains('denied') ||
        text.contains('Denied') ||
        text.contains('not authorized') ||
        text.contains('Permission')) {
      return 'Allow camera and microphone access to record.';
    }
    if (text.contains('camera') || text.contains('Camera')) {
      return 'The camera could not start. Try again.';
    }
    if (text.contains('Session activation') ||
        text.contains('setActive') ||
        text.contains('AVAudioSession') ||
        text.contains('audio unit')) {
      return 'The radio was still using the speaker. Try again.';
    }
    if (text.contains('AVAssetWriter') ||
        text.contains('not recording') ||
        text.contains('Setup Writer') ||
        text.contains('no picture') ||
        text.contains('Could not play') ||
        text.contains('Failed to load')) {
      return 'That recording did not save. Hold the button a little longer and try again.';
    }
    if (text.contains('401') ||
        text.contains('403') ||
        text.contains('Unauthorized') ||
        text.contains('sign in') ||
        text.contains('Sign in')) {
      return 'Sign in to post this to your feed. You can still share the clip.';
    }
    if (text.contains('Null check') || text.contains('is not a subtype')) {
      return 'The camera could not start. Try again.';
    }
    return 'Could not finish that clip. Try again.';
  }

  @override
  Widget build(BuildContext context) {
    final cam = _camera;
    final preview = _preview;
    final shownAspect = preview == null ? 9 / 16 : _shownAspect(preview);
    final fileAspect = preview == null || preview.value.aspectRatio == 0
        ? 9 / 16
        : preview.value.aspectRatio;
    final extraMirror = _mirror != _bakedMirror;
    final extraFlip = _flipVertical != _bakedFlip;
    return Scaffold(
      backgroundColor: Colors.black,
      body: _phase == _CapturePhase.failed
            ? SafeArea(
              child: Stack(
                fit: StackFit.expand,
                children: [
                  _message(_error ?? 'Could not open the camera.'),
                  Positioned(
                    top: 4,
                    left: 4,
                    child: IconButton(
                      onPressed: () => Navigator.of(context).maybePop(),
                      tooltip: 'Close',
                      icon: const Icon(Icons.close, color: Colors.white),
                    ),
                  ),
                  Positioned(
                    left: 24,
                    right: 24,
                    bottom: 32,
                    child: FilledButton(
                      onPressed: () {
                        setState(() {
                          _phase = _CapturePhase.preparing;
                          _error = null;
                        });
                        unawaited(_setup());
                      },
                      child: const Text('Try again'),
                    ),
                  ),
                ],
              ),
            )
          : Stack(
              fit: StackFit.expand,
              children: [
                _phase == _CapturePhase.review &&
                        preview != null &&
                        preview.value.isInitialized
                    ? Center(
                        child: AspectRatio(
                          aspectRatio: shownAspect,
                          child: LayoutBuilder(
                            builder: (context, constraints) {
                              return Stack(
                                fit: StackFit.expand,
                                children: [
                                  GestureDetector(
                                    onTapUp: (details) {
                                      final width = constraints.maxWidth;
                                      final height = constraints.maxHeight;
                                      if (width <= 0 || height <= 0) return;
                                      unawaited(
                                        _typeWord(
                                          x: (details.localPosition.dx / width)
                                              .clamp(0.08, 0.92),
                                          y: (details.localPosition.dy / height)
                                              .clamp(0.08, 0.92),
                                        ),
                                      );
                                    },
                                    child: Stack(
                                      fit: StackFit.expand,
                                      children: [
                                        ClipRect(
                                          child: FittedBox(
                                            fit: BoxFit.cover,
                                            child: SizedBox(
                                              width: fileAspect,
                                              height: 1,
                                              child: Transform(
                                                alignment: Alignment.center,
                                                transform: Matrix4.diagonal3Values(
                                                  extraMirror ? -1 : 1,
                                                  extraFlip ? -1 : 1,
                                                  1,
                                                ),
                                                child: VideoPlayer(preview),
                                              ),
                                            ),
                                          ),
                                        ),
                                        if (_creditStyle != null)
                                          IgnorePointer(
                                            child: CustomPaint(
                                              painter: ArtistCreditPainter(
                                                title: widget.title,
                                                artist: widget.artistName,
                                                style: _creditStyle!,
                                                dx: _creditX,
                                                dy: _creditY,
                                                scale: _creditScale,
                                              ),
                                            ),
                                          ),
                                            Positioned(
                                              right: 12,
                                              top: 12,
                                          child: IconButton.filled(
                                            style: IconButton.styleFrom(
                                              backgroundColor: Colors.black54,
                                              foregroundColor: Colors.white,
                                            ),
                                            tooltip: preview.value.isPlaying
                                                ? 'Pause'
                                                : 'Play',
                                            onPressed: () {
                                              if (preview.value.isPlaying) {
                                                preview.pause();
                                              } else {
                                                preview.setVolume(1);
                                                preview.play();
                                                unawaited(
                                                  AudioPlayerService.handler
                                                      .reassertExternalSilence(),
                                                );
                                              }
                                              setState(() {});
                                            },
                                            icon: Icon(
                                              preview.value.isPlaying
                                                  ? Icons.pause_rounded
                                                  : Icons.play_arrow_rounded,
                                            ),
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                ],
                              );
                            },
                          ),
                        ),
                      )
                    : cam != null && cam.value.isInitialized
                    ? CameraStage(
                        key: _stageKey,
                        controller: cam,
                        mirror: _mirror,
                        flipVertical: _flipVertical,
                      )
                    : const Center(child: CircularProgressIndicator()),
                if (_phase == _CapturePhase.review &&
                    preview != null &&
                    preview.value.isInitialized &&
                    _hasMarks)
                  Positioned.fill(
                    child: _CreditDragOverlay(
                      aspectRatio: shownAspect,
                      dx: _creditX,
                      dy: _creditY,
                      scale: _creditScale,
                      showCredit: _creditStyle != null,
                      words: List<ClipWord>.of(_words),
                      onMove: (dx, dy) {
                        setState(() {
                          _creditX = (_creditX + dx).clamp(0.12, 0.88);
                          _creditY = (_creditY + dy).clamp(0.12, 0.88);
                        });
                      },
                      onScale: (value) => setState(() => _creditScale = value),
                      onWordMove: (id, x, y) {
                        setState(() {
                          final index = _words.indexWhere((word) => word.id == id);
                          if (index < 0) return;
                          _words[index] = _words[index].copy(x: x, y: y);
                        });
                      },
                      onWordScale: (id, value) {
                        setState(() {
                          final index = _words.indexWhere((word) => word.id == id);
                          if (index < 0) return;
                          _words[index] = _words[index].copy(scale: value);
                        });
                      },
                      onWordTap: (word) => unawaited(
                        _typeWord(word: word, x: word.x, y: word.y),
                      ),
                    ),
                  ),
                SafeArea(child: _chrome()),
              ],
            ),
    );
  }

  Widget _message(String text) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Text(
          text,
          textAlign: TextAlign.center,
          style: const TextStyle(color: Colors.white, fontSize: 16),
        ),
      ),
    );
  }

  Widget _chrome() {
    final reviewing = _phase == _CapturePhase.review;
    final capturing =
        _phase == _CapturePhase.ready || _phase == _CapturePhase.recording;
    return Stack(
      children: [
        Positioned(
          top: 4,
          left: 4,
          child: IconButton(
            onPressed: () => Navigator.of(context).maybePop(),
            tooltip: 'Close',
            icon: const Icon(Icons.close, color: Colors.white),
          ),
        ),
        if (capturing && _camera != null && !_flipping)
          Positioned(
            top: 4,
            right: 4,
            child: Column(
              children: [
                if (_phase == _CapturePhase.ready)
                  IconButton(
                    onPressed: _flipCamera,
                    tooltip: 'Switch camera',
                    icon: const Icon(
                      Icons.flip_camera_ios_rounded,
                      color: Colors.white,
                      size: 28,
                    ),
                  ),
                if (_phase == _CapturePhase.ready)
                  IconButton(
                    onPressed: () => setState(() => _mirror = !_mirror),
                    tooltip: _mirror ? 'Mirror on' : 'Mirror',
                    icon: Icon(
                      Icons.flip,
                      color: _mirror ? const Color(0xFFFFC857) : Colors.white,
                      size: 26,
                    ),
                  ),
                if (_phase == _CapturePhase.ready)
                  IconButton(
                    onPressed: () =>
                        setState(() => _flipVertical = !_flipVertical),
                    tooltip: _flipVertical ? 'Flip on' : 'Flip',
                    icon: Icon(
                      Icons.swap_vert,
                      color: _flipVertical
                          ? const Color(0xFFFFC857)
                          : Colors.white,
                      size: 26,
                    ),
                  ),
                IconButton(
                  onPressed: () => unawaited(_toggleTorch()),
                  tooltip: _torch ? 'Flash on' : 'Flash off',
                  icon: Icon(
                    _torch ? Icons.flash_on : Icons.flash_off,
                    color: _torch ? const Color(0xFFFFC857) : Colors.white,
                    size: 26,
                  ),
                ),
              ],
            ),
          ),
        if (_phase == _CapturePhase.mixing)
          const Center(child: CircularProgressIndicator()),
        if (_error != null && !reviewing)
          Positioned(
            left: 24,
            right: 24,
            bottom: 128,
            child: Text(
              _error!,
              textAlign: TextAlign.center,
              style: const TextStyle(color: Colors.redAccent, fontSize: 13),
            ),
          ),
        if (capturing)
          Positioned(
            left: 0,
            right: 0,
            bottom: 28,
            child: Center(
              child: HoldShutter(
                progress: _recordProgress,
                recording: _phase == _CapturePhase.recording,
                locked: _locked,
                onDown: _shutterDown,
                onUp: _shutterUp,
                onLock: _lockRecording,
                onZoomStart: () => _stageKey.currentState?.beginDragZoom(),
                onZoom: (dy) => _stageKey.currentState?.dragZoom(dy),
              ),
            ),
          ),
        if (reviewing)
          Positioned(
            left: 0,
            right: 0,
            bottom: 0,
            child: ConstrainedBox(
              constraints: BoxConstraints(
                maxHeight: MediaQuery.sizeOf(context).height * 0.42,
              ),
              child: DecoratedBox(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [
                      Colors.transparent,
                      Colors.black.withValues(alpha: 0.9),
                    ],
                  ),
                ),
                child: SingleChildScrollView(
                  padding: const EdgeInsets.fromLTRB(16, 28, 16, 16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (_error != null)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: Text(
                            _error!,
                            style: const TextStyle(
                              color: Colors.redAccent,
                              fontSize: 12,
                            ),
                          ),
                        ),
                      ArtistCreditTray(
                        style: _creditStyle,
                        onStyle: _applyingCredit
                            ? (_) {}
                            : (value) => setState(() => _creditStyle = value),
                      ),
                      const SizedBox(height: 10),
                      if (_applyingCredit)
                        const Padding(
                          padding: EdgeInsets.only(bottom: 8),
                          child: Text(
                            'Adding the artist credit…',
                            style: TextStyle(fontSize: 12, color: Colors.white),
                          ),
                        ),
                      _reviewActions(),
                    ],
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }

  Widget _reviewActions() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          controller: _captionCtrl,
          enabled: !_posting && !_postingStory,
          minLines: 2,
          maxLines: 4,
          maxLength: 280,
          style: const TextStyle(color: Colors.white, fontSize: 14),
          decoration: InputDecoration(
            labelText: 'Caption',
            hintText: 'Write a caption',
            helperText: 'Clear this to post the song line without a link.',
            helperMaxLines: 2,
            labelStyle: const TextStyle(color: Colors.white70),
            hintStyle: const TextStyle(color: Colors.white38),
            helperStyle: const TextStyle(color: Colors.white54, fontSize: 11),
            counterStyle: const TextStyle(color: Colors.white38),
            filled: true,
            fillColor: Colors.white10,
            border: OutlineInputBorder(
              borderRadius: BorderRadius.circular(12),
              borderSide: const BorderSide(color: Colors.white24),
            ),
            enabledBorder: OutlineInputBorder(
              borderRadius: BorderRadius.circular(12),
              borderSide: const BorderSide(color: Colors.white24),
            ),
          ),
        ),
        const SizedBox(height: 8),
        Wrap(
          spacing: 6,
          children: [
            ChoiceChip(
              label: const Text('Flip'),
              selected: _flipVertical,
              onSelected: _posting || _postingStory || _cropping
                  ? null
                  : (_) => unawaited(_reprocess(flipVertical: !_flipVertical)),
            ),
            ChoiceChip(
              label: const Text('Mirror'),
              selected: _mirror,
              onSelected: _posting || _postingStory || _cropping
                  ? null
                  : (_) => unawaited(_reprocess(mirror: !_mirror)),
            ),
            for (final option in const [
              (0.0, 'Original'),
              (0.8, '4:5'),
              (1.0, 'Square'),
            ])
              ChoiceChip(
                label: Text(option.$2),
                selected: (_cropAspect - option.$1).abs() < 0.001,
                onSelected: _posting || _postingStory || _cropping
                    ? null
                    : (_) => unawaited(_reprocess(aspect: option.$1)),
              ),
          ],
        ),
        if (_cropping)
          const Padding(
            padding: EdgeInsets.only(top: 6),
            child: Text(
              'Updating…',
              style: TextStyle(fontSize: 12, color: Colors.white70),
            ),
          ),
        const SizedBox(height: 8),
        FilledButton(
          onPressed: _posting || _postingStory ? null : _post,
          child: Text(_posting ? 'Posting…' : 'Post to feed'),
        ),
        if (SongStoriesService.isSongId(widget.songId)) ...[
          const SizedBox(height: 8),
          const Text(
            'Who can see this story',
            style: TextStyle(fontWeight: FontWeight.w600),
          ),
          const SizedBox(height: 6),
          Wrap(
            spacing: 6,
            children: [
              for (final option in const [
                ('public', 'Public'),
                ('private', 'Private'),
                ('hidden', 'Hidden'),
              ])
                ChoiceChip(
                  label: Text(option.$2),
                  selected: _storyVisibility == option.$1,
                  onSelected: _postingStory
                      ? null
                      : (_) => setState(() => _storyVisibility = option.$1),
                ),
            ],
          ),
          const SizedBox(height: 4),
          Text(
            _storyVisibility == 'hidden'
                ? 'Hidden. Only you can see it. Lasts 24 hours.'
                : _storyVisibility == 'private'
                ? 'Private. Friends can see it. Lasts 24 hours.'
                : 'Public. Shows on the radio while this song plays. Lasts 24 hours.',
            style: const TextStyle(fontSize: 12),
          ),
          OutlinedButton(
            onPressed: _posting || _postingStory ? null : _postStory,
            child: Text(_postingStory ? 'Posting story…' : 'Post as story'),
          ),
        ],
        const SizedBox(height: 8),
        OutlinedButton(
          onPressed: _posting || _postingStory ? null : _retake,
          child: const Text('Retake'),
        ),
        const SizedBox(height: 12),
        SocialShareBar(caption: _caption, resolveFile: _clipWithCredit),
      ],
    );
  }
}
