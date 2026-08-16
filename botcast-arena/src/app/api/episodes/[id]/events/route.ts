import { NextResponse } from 'next/server';
import { redactSealedAnswers } from '@/lib/arena/engine';
import { readEvents } from '@/lib/arena/service';
import { respondToError } from '../../../_respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Incremental ledger read. `?since=N` returns everything after sequence N.
 *
 * Sealed answer text is redacted until its round reveals. The text is in the
 * log — replay must reproduce it — but it is not readable through this API
 * while the seal holds.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const since = Number(new URL(request.url).searchParams.get('since') ?? 0);
    const { events, head } = await readEvents(id, Number.isFinite(since) ? since : 0);
    return NextResponse.json({
      ok: true,
      events: redactSealedAnswers(events),
      head_sequence: head,
    });
  } catch (error) {
    return respondToError(error);
  }
}
