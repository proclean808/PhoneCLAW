import { NextResponse } from 'next/server';
import { createEpisode, listEngines } from '@/lib/arena/store';
import { respondToError } from '../_respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export function GET() {
  const episodes = listEngines().map((engine) => {
    const state = engine.state();
    return {
      episode_id: state.episode_id,
      title: state.title,
      series: state.series,
      status: state.status,
      seats: state.seats.length,
      rounds: state.rounds.length,
      sequence: engine.ledger.length,
    };
  });
  return NextResponse.json({ ok: true, episodes });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const title = String(body.title ?? '').trim() || 'Untitled Episode';
    const engine = createEpisode({
      title,
      series: typeof body.series === 'string' ? body.series : undefined,
      max_rounds: typeof body.max_rounds === 'number' ? body.max_rounds : undefined,
    });
    return NextResponse.json({ ok: true, episode: engine.state() }, { status: 201 });
  } catch (error) {
    return respondToError(error);
  }
}
