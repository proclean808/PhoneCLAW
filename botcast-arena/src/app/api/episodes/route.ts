import { NextResponse } from 'next/server';
import { createEpisode, listEpisodes } from '@/lib/arena/service';
import { respondToError } from '../_respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    return NextResponse.json({ ok: true, episodes: await listEpisodes() });
  } catch (error) {
    return respondToError(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const title = String(body.title ?? '').trim() || 'Untitled Episode';
    const episode = await createEpisode({
      title,
      series: typeof body.series === 'string' ? body.series : undefined,
      max_rounds: typeof body.max_rounds === 'number' ? body.max_rounds : undefined,
      moderator_id: typeof body.moderator_id === 'string' ? body.moderator_id : undefined,
    });
    return NextResponse.json({ ok: true, episode }, { status: 201 });
  } catch (error) {
    return respondToError(error);
  }
}
