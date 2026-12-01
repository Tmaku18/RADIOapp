import 'package:flutter/material.dart';
import 'package:just_audio/just_audio.dart';

/// Play or pause a voice note inside a DM bubble.
class DmVoiceBubble extends StatefulWidget {
  const DmVoiceBubble({super.key, required this.url, required this.color});

  final String url;
  final Color color;

  @override
  State<DmVoiceBubble> createState() => _DmVoiceBubbleState();
}

class _DmVoiceBubbleState extends State<DmVoiceBubble> {
  final AudioPlayer _player = AudioPlayer();
  bool _playing = false;

  @override
  void dispose() {
    _player.dispose();
    super.dispose();
  }

  Future<void> _toggle() async {
    if (_playing) {
      await _player.pause();
      if (mounted) setState(() => _playing = false);
      return;
    }
    await _player.setUrl(widget.url);
    await _player.play();
    if (mounted) setState(() => _playing = true);
    _player.playerStateStream.listen((state) {
      if (state.processingState == ProcessingState.completed && mounted) {
        setState(() => _playing = false);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        IconButton(
          onPressed: _toggle,
          icon: Icon(_playing ? Icons.pause : Icons.play_arrow, color: widget.color),
        ),
        Text('Voice message', style: TextStyle(color: widget.color)),
      ],
    );
  }
}
