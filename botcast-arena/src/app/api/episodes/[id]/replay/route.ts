import { NextResponse } from 'next/server';
import { materialize, redactSealedAnswers } from '@/lib/arena/engine';
import { loadEpisode } from '@/lib/arena/service';
import { respondToError } from '../../../_respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * M06 replay + export.
 *
 * Rebuilds derived state from the ordered log alone — no seed roster, no
 * persona registry, no provider registry — and returns it beside the live view
 * so a reviewer can compare rather than take replay on trust.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const { engine, events } = await loadEpisode(id);

    const live = engine.state();
    const replayed = materialize(events);

    const supersededSequences = events
      .filter((e) => e.type === 'CORRECTION_APPROVED' && e.supersedes !== null)
      .map((e) => e.supersedes as number);

    return NextResponse.json({
      ok: true,
      timeline: redactSealedAnswers(events).map((event) => ({
        ...event,
        superseded: supersededSequences.includes(event.sequence),
      })),
      live_state: live,
      replayed_state: replayed,
      corrections: live.corrections,
      minority_reports: events
        .filter((e) => e.type === 'MINORITY_REPORT_RECORDED')
        .map((e) => e.payload),
      export_note:
        'Superseded events are marked, never removed. A correction only supersedes once an authorized moderator approves it; proposals and rejections stay in the lineage.',
    });
  } catch (error) {
    return respondToError(error);
  }
}
