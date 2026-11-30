import type { Metadata } from 'next';
import { SharedStationLanding } from '@/components/marketing/SharedStationLanding';
import { stationDisplayName } from '@/lib/radio-share';
import { SHARE_BRIEF } from '@/lib/share-brief';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ stationId: string }>;
}): Promise<Metadata> {
  const { stationId } = await params;
  const name = stationDisplayName(stationId);
  const title = `${name} on NETWORX Radio`;
  const description = `Listen to ${name} on NETWORX Radio. ${SHARE_BRIEF}`;
  return {
    title,
    description,
    openGraph: { title, description },
    twitter: { card: 'summary_large_image', title, description },
  };
}

export default async function SharedStationPage({
  params,
}: {
  params: Promise<{ stationId: string }>;
}) {
  const { stationId } = await params;
  return <SharedStationLanding stationId={stationId} />;
}
