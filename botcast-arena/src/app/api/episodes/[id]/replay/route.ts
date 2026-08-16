import { NextResponse } from 'next/server';
import { materialize } from '@/lib/arena/engine';
import { getEngine } from '@/lib/arena/store';
import { respondToError } from '../../../_respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * M06 replay + export.
 *
 * Rebuilds derived state from the log alone and returns it alongside the live
 * view, so a reviewer can compare the two rather than take replay on trust.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const engine = getEngine(id);
    const live = engine.state();
    const rebuilt = materialize(live, engine.ledger.all());

    return NextResponse.json({
      ok: true,
      timeline: engine.replay(),
      live_state: live,
      replayed_state: rebuilt,
      minority_reports: engine.minorityReportRecords(),
      export_note:
        'Superseded events are marked, never removed. Corrections appear as later CORRECTION_ISSUED entries.',
    });
  } catch (error) {
    return respondToError(error);
  }
}
