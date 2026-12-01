import { ProNetworxProfileView } from '@/components/profile/ProNetworxProfileView';

export default async function ArtistProfilePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ProNetworxProfileView userId={id} />;
}

