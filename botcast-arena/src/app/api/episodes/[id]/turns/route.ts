import { NextResponse } from 'next/server';
import { ArenaError, type Actor } from '@/lib/contracts';
import { generateTurn } from '@/lib/arena/gateway';
import { executeCommand, loadEpisode } from '@/lib/arena/service';
import { findPersona } from '@/lib/arena/personas';
import { respondToError } from '../../../_respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// A provider round trip can exceed the default serverless budget.
export const maxDuration = 60;

/**
 * M04 turn generation.
 *
 * The order matters: the floor lease is checked first, then the provider is
 * called, then the turn is published with measured telemetry. A provider
 * failure records MODEL_CALL_FAILED and blocks the seat — it never falls
 * through to another provider, and never publishes an unattributed turn.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const seatId = String(body.seat_id ?? '');
    const commandId = String(body.command_id ?? `gen-${Date.now()}`);
    const actor: Actor = (body.actor as Actor) ?? {
      actor_id: 'system',
      kind: 'SYSTEM',
      display_name: 'Arena',
    };

    const { engine } = await loadEpisode(id);
    const episode = engine.state();
    const seat = episode.seats.find((s) => s.snapshot.seat_id === seatId);
    if (!seat) {
      throw new ArenaError('SEAT_NOT_SEATED', `unknown seat ${seatId}`, 'M02_ARENA_CONTROL_PLANE');
    }

    // Refuse before spending a provider call if the seat cannot legally speak.
    if (episode.floor?.seat_id !== seatId) {
      throw new ArenaError(
        'FLOOR_NOT_HELD',
        `seat ${seatId} does not hold the floor`,
        'M02_ARENA_CONTROL_PLANE',
        { holder: episode.floor?.seat_id ?? null },
      );
    }

    const persona = findPersona(seat.snapshot.persona_id);
    const system =
      body.system_prompt !== undefined
        ? String(body.system_prompt)
        : [
            `You are ${seat.snapshot.display_name}, a participant in a live BotCast Arena episode.`,
            persona?.behavior.debate_strategy ?? '',
            persona?.behavior.temperament ?? '',
            'Be concise. Do not invent citations.',
          ]
            .filter(Boolean)
            .join('\n');

    try {
      const generated = await generateTurn(seat, {
        system,
        prompt: String(body.prompt ?? episode.rounds.at(-1)?.topic ?? 'Make your opening point.'),
        maxTokens: typeof body.max_tokens === 'number' ? body.max_tokens : undefined,
      });

      const outcome = await executeCommand(id, {
        command_id: commandId,
        type: 'PUBLISH_TURN',
        actor,
        payload: {
          seat_id: seatId,
          text: generated.text,
          telemetry: generated.telemetry,
        },
      });

      return NextResponse.json({
        ok: true,
        text: generated.text,
        telemetry: generated.telemetry,
        events: outcome.events,
        episode: outcome.episode,
      });
    } catch (error) {
      if (error instanceof ArenaError) {
        // Surface the failure in the ledger and block the seat. Fail closed:
        // no other provider is attempted.
        await executeCommand(id, {
          command_id: `${commandId}-block`,
          type: 'BLOCK_SEAT',
          actor,
          payload: { seat_id: seatId, reason: error.message },
        }).catch(() => undefined);
      }
      throw error;
    }
  } catch (error) {
    return respondToError(error);
  }
}
