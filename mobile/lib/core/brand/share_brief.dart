/// What a recipient should learn when someone shares NETWORX.
///
/// The same wording lives in `web/src/lib/share-brief.ts`. Keep them together.
/// Truth-safe: artist-authorized radio, votes, samples, and direct sales.
class ShareBrief {
  ShareBrief._();

  static const summary =
      'NETWORX is a music discovery platform for independent artists and listeners. '
      'Everyone on a station hears the same song at the same time. Vote on what plays, '
      'hear a sample, and buy the song if you want it. Pro-Networx is where creatives list their work.';

  static const testFlightNote =
      'This is an Apple TestFlight beta. Install the TestFlight app first, then open the link.';

  static String message({required String lead, required String url}) {
    final beta = url.contains('testflight.apple.com') ? '\n\n$testFlightNote' : '';
    return '${lead.trim()}\n\n$summary\n\n$url$beta';
  }
}
