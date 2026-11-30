/**
 * What a recipient should learn when someone shares NETWORX.
 * Used in share-sheet text, link previews, and the TestFlight invite.
 * Keep this truth-safe: artist-authorized radio, votes, samples, direct sales.
 */

export const SHARE_BRIEF =
  'NETWORX is a music discovery platform for independent artists and listeners. Everyone on a station hears the same song at the same time. Vote on what plays, hear a sample, and buy the song if you want it. Pro-Networx is where creatives list their work.';

export const TESTFLIGHT_NOTE =
  'This is an Apple TestFlight beta. Install the TestFlight app first, then open the link.';

export function shareMessage(lead: string, url: string): string {
  const beta = url.includes('testflight.apple.com')
    ? `\n\n${TESTFLIGHT_NOTE}`
    : '';
  return `${lead.trim()}\n\n${SHARE_BRIEF}\n\n${url}${beta}`;
}
