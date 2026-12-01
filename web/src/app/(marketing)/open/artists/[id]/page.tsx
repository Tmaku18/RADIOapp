import type { Metadata } from 'next';
import { ProNetworxProfileView } from '@/components/profile/ProNetworxProfileView';
import { SHARE_BRIEF } from '@/lib/share-brief';

const title = 'Artist on NETWORX Radio';
const description = `An independent artist on NETWORX Radio. ${SHARE_BRIEF}`;

export const metadata: Metadata = {
  title,
  description,
  openGraph: { title, description },
  twitter: { card: 'summary_large_image', title, description },
};

/**
 * Share landing outside Universal / App Link path claims so SMS/iMessage open
 * the browser reliably, then OpenInAppBanner hands off to the installed app.
 */
export default async function OpenArtistSharePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ProNetworxProfileView userId={id} />;
}
