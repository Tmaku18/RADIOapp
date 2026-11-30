import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:share_plus/share_plus.dart';

import '../brand/share_brief.dart';
import '../radio/station_catalog.dart';
import 'instagram_share_card.dart';

/// Links a listener can send for the station on air, or the artist playing.
///
/// The https links open the app when it is installed. The station page sends
/// someone without the app to TestFlight today, and to the App Store once
/// NEXT_PUBLIC_IOS_APP_URL points there.
class RadioShare {
  RadioShare._();

  static const String siteOrigin = 'https://www.networxradio.com';
  static const MethodChannel _instagram = MethodChannel('networx/instagram');

  static String stationLink(String stationId) =>
      '$siteOrigin/radio/${Uri.encodeComponent(stationId)}';

  static String proProfileLink(String userId) =>
      '$siteOrigin/pro-networx/u/${Uri.encodeComponent(userId)}';

  static String proProfileMessage({
    required String userId,
    required String name,
  }) {
    final who = name.trim().isEmpty ? 'This Pro' : name.trim();
    return ShareBrief.message(
      lead: '$who is on Pro-Networx.',
      url: proProfileLink(userId),
    );
  }

  static String artistLink(String artistId, {String? songId}) {
    // /open/artists is the share landing. The site opens the installed app
    // from there. A bare /artists link stays in the browser on iOS Chrome.
    final base = '$siteOrigin/open/artists/${Uri.encodeComponent(artistId)}';
    final song = songId?.trim() ?? '';
    if (song.isEmpty) return base;
    return '$base?song=${Uri.encodeComponent(song)}';
  }

  static String stationLead(String stationId) {
    final name = stationLabel(stationId);
    return 'Listen to $name on NETWORX Radio.';
  }

  static String stationMessage(String stationId) {
    return ShareBrief.message(
      lead: stationLead(stationId),
      url: stationLink(stationId),
    );
  }

  static String artistLead({
    required String artistName,
    String? songTitle,
  }) {
    final name = artistName.trim().isEmpty ? 'This artist' : artistName.trim();
    final title = songTitle?.trim() ?? '';
    return title.isEmpty
        ? '$name is on NETWORX Radio.'
        : '$name is on NETWORX Radio right now with "$title".';
  }

  static String artistMessage({
    required String artistId,
    required String artistName,
    String? songTitle,
    String? songId,
  }) {
    return ShareBrief.message(
      lead: artistLead(artistName: artistName, songTitle: songTitle),
      url: artistLink(artistId, songId: songId),
    );
  }

  static Future<void> shareStation(
    String stationId, {
    Rect? origin,
  }) {
    return SharePlus.instance.share(
      ShareParams(
        text: stationMessage(stationId),
        subject: stationLabel(stationId),
        sharePositionOrigin: origin,
      ),
    );
  }

  static Future<void> shareArtist({
    required String artistId,
    required String artistName,
    String? songTitle,
    String? songId,
    Rect? origin,
  }) {
    return SharePlus.instance.share(
      ShareParams(
        text: artistMessage(
          artistId: artistId,
          artistName: artistName,
          songTitle: songTitle,
          songId: songId,
        ),
        subject: artistName,
        sharePositionOrigin: origin,
      ),
    );
  }

  /// Opens Instagram with a story card. The https link is on the image and
  /// copied, because Instagram does not accept the song file or a caption
  /// from another app.
  static Future<void> shareToInstagram(
    BuildContext context, {
    required String stationId,
    String? artistId,
    String? artistName,
    String? songTitle,
    String? songId,
    String? artworkUrl,
  }) async {
    final artist = artistId?.trim() ?? '';
    final title = (songTitle?.trim().isNotEmpty == true)
        ? songTitle!.trim()
        : stationLabel(stationId);
    final name = artistName?.trim() ?? '';
    final link = artist.isNotEmpty
        ? artistLink(artist, songId: songId)
        : stationLink(stationId);
    final caption = artist.isNotEmpty
        ? artistMessage(
            artistId: artist,
            artistName: name.isEmpty ? 'This artist' : name,
            songTitle: songTitle,
            songId: songId,
          )
        : stationMessage(stationId);
    await Clipboard.setData(ClipboardData(text: caption));

    File? card;
    try {
      final png = await renderInstagramShareCard(
        title: title,
        subtitle: name.isEmpty ? 'On NETWORX Radio' : name,
        link: link,
        artworkUrl: artworkUrl,
      );
      card = await writeInstagramShareCard(png);
      await _instagram.invokeMethod<bool>('shareImage', {'path': card.path});
      if (!context.mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Link copied. Paste it as the Instagram caption.'),
        ),
      );
    } on PlatformException catch (error) {
      if (!context.mounted) return;
      final missing = error.code == 'not_installed';
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            missing
                ? 'Instagram is not installed. The link was copied.'
                : 'Could not open Instagram. The link was copied.',
          ),
        ),
      );
      if (card != null) {
        await SharePlus.instance.share(
          ShareParams(files: [XFile(card.path)], text: caption),
        );
      }
    } catch (_) {
      if (!context.mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not open Instagram. The link was copied.')),
      );
    }
  }

  static Future<void> showSheet(
    BuildContext context, {
    required String stationId,
    String? artistId,
    String? artistName,
    String? songTitle,
    String? songId,
    String? artworkUrl,
  }) {
    final artist = artistId?.trim() ?? '';
    return showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.radio),
              title: Text('Share ${stationLabel(stationId)}'),
              subtitle: const Text('Opens this station, or the download page'),
              onTap: () {
                Navigator.of(sheetContext).pop();
                shareStation(stationId);
              },
            ),
            ListTile(
              enabled: artist.isNotEmpty,
              leading: const Icon(Icons.person_outline),
              title: const Text('Share artist page'),
              subtitle: Text(
                artist.isEmpty
                    ? 'No artist is on this track'
                    : (artistName?.trim().isNotEmpty == true
                        ? artistName!.trim()
                        : 'Who is playing now'),
              ),
              onTap: artist.isEmpty
                  ? null
                  : () {
                      Navigator.of(sheetContext).pop();
                      shareArtist(
                        artistId: artist,
                        artistName: artistName ?? 'This artist',
                        songTitle: songTitle,
                        songId: songId,
                      );
                    },
            ),
            ListTile(
              leading: const Icon(Icons.camera_alt_outlined),
              title: const Text('Share to Instagram'),
              subtitle: const Text('Opens Instagram with this song and link'),
              onTap: () {
                final parent = context;
                Navigator.of(sheetContext).pop();
                unawaited(
                  shareToInstagram(
                    parent,
                    stationId: stationId,
                    artistId: artist.isEmpty ? null : artist,
                    artistName: artistName,
                    songTitle: songTitle,
                    songId: songId,
                    artworkUrl: artworkUrl,
                  ),
                );
              },
            ),
          ],
        ),
      ),
    );
  }
}
