import { SocialPostView } from './social-post-view';

export default async function SocialPostPage({
  params,
  searchParams,
}: {
  params: Promise<{ postId: string }>;
  searchParams: Promise<{ likes?: string }>;
}) {
  const { postId } = await params;
  const search = await searchParams;
  return (
    <SocialPostView postId={postId} openLikes={search.likes === '1'} />
  );
}
