import { NextResponse } from 'next/server';
import { getEngine } from '@/lib/arena/store';
import { respondToError } from '../../../_respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Incremental ledger read. `?since=N` returns everything after sequence N. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const engine = getEngine(id);
    const since = Number(new URL(request.url).searchParams.get('since') ?? 0);
    const events = engine.ledger.since(Number.isFinite(since) ? since : 0);
    return NextResponse.json({
      ok: true,
      events,
      head_sequence: engine.ledger.length,
    });
  } catch (error) {
    return respondToError(error);
  }
}
