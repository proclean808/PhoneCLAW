import { NextResponse } from 'next/server';
import { getEpisodeState } from '@/lib/arena/service';
import { respondToError } from '../../_respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Authoritative episode state.
 *
 * Seat display names and disclosure text come from each seat's immutable
 * snapshot, so this response needs no persona-registry lookup — and stays
 * correct even if a persona has since been edited or removed.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    return NextResponse.json({ ok: true, episode: await getEpisodeState(id) });
  } catch (error) {
    return respondToError(error);
  }
}
