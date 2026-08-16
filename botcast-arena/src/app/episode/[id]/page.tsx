import { ArenaConsole } from './console';

export const dynamic = 'force-dynamic';

export default async function EpisodePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ArenaConsole episodeId={id} />;
}
