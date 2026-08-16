import type { Command, EpisodeEvent, EventType } from '@/lib/contracts';
import { ArenaError, type Actor } from '@/lib/contracts';

/**
 * M06_EVIDENCE_LEDGER — append-only event log.
 *
 * There is no update or delete. A correction is an appended CORRECTION_ISSUED
 * event carrying `supersedes`, which is what keeps history non-destructive.
 */
export class EventLedger {
  private events: EpisodeEvent[] = [];
  /** command_id -> sequence range produced, for idempotent replay. */
  private commandIndex = new Map<string, number[]>();

  constructor(readonly episodeId: string) {}

  get length(): number {
    return this.events.length;
  }

  /** Next sequence is length + 1, which keeps the log gapless by construction. */
  append(
    type: EventType,
    actor: Actor,
    payload: Record<string, unknown> = {},
    commandId?: string,
    supersedes?: number,
  ): EpisodeEvent {
    const sequence = this.events.length + 1;
    const event: EpisodeEvent = {
      event_id: `${this.episodeId}:${sequence}`,
      episode_id: this.episodeId,
      sequence,
      type,
      occurred_at: new Date().toISOString(),
      actor,
      command_id: commandId,
      supersedes,
      payload,
    };
    this.events.push(event);
    if (commandId) {
      const seqs = this.commandIndex.get(commandId) ?? [];
      seqs.push(sequence);
      this.commandIndex.set(commandId, seqs);
    }
    return event;
  }

  /** Events a command already produced, or undefined if it is new. */
  resultOf(commandId: string): EpisodeEvent[] | undefined {
    const seqs = this.commandIndex.get(commandId);
    if (!seqs) return undefined;
    return seqs.map((s) => this.events[s - 1]);
  }

  since(sequence: number): EpisodeEvent[] {
    return this.events.slice(Math.max(0, sequence));
  }

  all(): readonly EpisodeEvent[] {
    return this.events;
  }

  /**
   * Superseded sequences, so a replay or export can present corrected history
   * without deleting the original entries.
   */
  supersededSequences(): Set<number> {
    const set = new Set<number>();
    for (const e of this.events) {
      if (e.supersedes !== undefined) set.add(e.supersedes);
    }
    return set;
  }
}

/**
 * Idempotency guard. A repeated command_id with a *different* command body is
 * a conflict, not a retry — silently accepting it would let two different
 * intentions share one identity.
 */
export function assertIdempotent(
  seen: Map<string, string>,
  command: Command,
  moduleId: string,
): 'NEW' | 'REPLAY' {
  const fingerprint = JSON.stringify({ type: command.type, payload: command.payload });
  const previous = seen.get(command.command_id);
  if (previous === undefined) {
    seen.set(command.command_id, fingerprint);
    return 'NEW';
  }
  if (previous !== fingerprint) {
    throw new ArenaError(
      'IDEMPOTENCY_CONFLICT',
      `command_id ${command.command_id} was already used with a different payload`,
      moduleId,
      { command_id: command.command_id },
    );
  }
  return 'REPLAY';
}
