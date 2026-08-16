import { NextResponse } from 'next/server';
import { getEngine } from '@/lib/arena/store';
import { findPersona } from '@/lib/arena/personas';
import { respondToError } from '../../_respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const engine = getEngine(id);
    const state = engine.state();
    // Personas ride along so the UI can name seats without a second round trip.
    const personas = state.seats
      .map((seat) => findPersona(seat.persona_id))
      .filter((p): p is NonNullable<typeof p> => Boolean(p));
    return NextResponse.json({ ok: true, episode: state, personas });
  } catch (error) {
    return respondToError(error);
  }
}
