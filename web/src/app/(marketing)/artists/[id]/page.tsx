import { ProNetworxProfileView } from '@/components/profile/ProNetworxProfileView';

export default async function PublicArtistPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ProNetworxProfileView userId={id} />;
}

