import { NextResponse } from 'next/server';
import { ArenaError, Command } from '@/lib/contracts';
import { getEngine } from '@/lib/arena/store';
import { respondToError } from '../../../_respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * The only mutation surface for an episode.
 *
 * Commands are validated against the M01 contract before they reach the state
 * machine, so a malformed command is a 422 rather than a partial transition.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const engine = getEngine(id);
    const body = await request.json().catch(() => null);
    const parsed = Command.safeParse(body);
    if (!parsed.success) {
      throw new ArenaError(
        'CONTRACT_VIOLATION',
        'command failed schema validation',
        'M01_CANONICAL_CONTRACTS',
        { issues: parsed.error.issues },
      );
    }
    const events = engine.execute(parsed.data);
    return NextResponse.json({ ok: true, events, episode: engine.state() });
  } catch (error) {
    return respondToError(error);
  }
}
