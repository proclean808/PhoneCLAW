import {
  ArenaError,
  ROUND_PHASE_ORDER,
  SEALED_PHASES,
  type Actor,
  type Command,
  type Episode,
  type EpisodeEvent,
  type EpisodeStatus,
  type FloorLease,
  type Round,
  type RoundPhase,
  type Seat,
} from '@/lib/contracts';
import { EventLedger, assertIdempotent } from './ledger';

const MODULE_ID = 'M02_ARENA_CONTROL_PLANE';

/** Default speaking lease length. Short enough that a stuck seat self-clears. */
export const DEFAULT_LEASE_SECONDS = 45;

const LEGAL_TRANSITIONS: Record<EpisodeStatus, EpisodeStatus[]> = {
  DRAFT: ['LIVE', 'ABORTED'],
  LIVE: ['PAUSED', 'CONCLUDED', 'ABORTED'],
  PAUSED: ['LIVE', 'CONCLUDED', 'ABORTED'],
  CONCLUDED: [],
  ABORTED: [],
};

/**
 * The authoritative episode. Every mutation goes through `execute`, which
 * appends to the ledger first and then folds the event into the materialized
 * view — so the view can always be rebuilt from the log alone.
 */
export class ArenaEngine {
  readonly ledger: EventLedger;
  private seenCommands = new Map<string, string>();
  private sealedAnswers = new Map<string, { seat_id: string; text: string; sealed: boolean }>();
  private minorityReports: Array<Record<string, unknown>> = [];

  constructor(private episode: Episode) {
    this.ledger = new EventLedger(episode.episode_id);
  }

  /** Materialized view, with lease expiry evaluated lazily on read. */
  state(): Episode {
    return { ...this.episode, floor: this.liveFloor() };
  }

  private liveFloor(): FloorLease | null {
    const floor = this.episode.floor;
    if (!floor) return null;
    if (floor.revoked_at) return null;
    if (Date.parse(floor.expires_at) <= Date.now()) return null;
    return floor;
  }

  private now(): string {
    return new Date().toISOString();
  }

  private requireSeat(seatId: unknown): Seat {
    if (typeof seatId !== 'string') {
      throw new ArenaError('CONTRACT_VIOLATION', 'seat_id is required', MODULE_ID);
    }
    const seat = this.episode.seats.find((s) => s.seat_id === seatId);
    if (!seat) {
      throw new ArenaError('SEAT_NOT_SEATED', `unknown seat ${seatId}`, MODULE_ID, { seatId });
    }
    return seat;
  }

  private requireCurrentRound(): Round {
    const round = this.episode.rounds.find((r) => r.round_id === this.episode.current_round_id);
    if (!round) {
      throw new ArenaError('ILLEGAL_STATE_TRANSITION', 'no open round', MODULE_ID);
    }
    return round;
  }

  private assertLive(): void {
    if (this.episode.kill_switches.episode) {
      throw new ArenaError('KILL_SWITCH_ENGAGED', 'episode kill switch is engaged', MODULE_ID);
    }
    if (this.episode.status !== 'LIVE') {
      throw new ArenaError(
        'ILLEGAL_STATE_TRANSITION',
        `episode is ${this.episode.status}, expected LIVE`,
        MODULE_ID,
      );
    }
  }

  private transition(next: EpisodeStatus): void {
    const allowed = LEGAL_TRANSITIONS[this.episode.status];
    if (!allowed.includes(next)) {
      throw new ArenaError(
        'ILLEGAL_STATE_TRANSITION',
        `cannot move from ${this.episode.status} to ${next}`,
        MODULE_ID,
        { from: this.episode.status, to: next },
      );
    }
    this.episode.status = next;
  }

  /**
   * Single entry point for mutation.
   *
   * Replaying a known command_id returns the original events without producing
   * new state — the M02 gate "duplicate commands do not create duplicate state
   * transitions."
   */
  execute(command: Command): EpisodeEvent[] {
    const disposition = assertIdempotent(this.seenCommands, command, MODULE_ID);
    if (disposition === 'REPLAY') {
      return this.ledger.resultOf(command.command_id) ?? [];
    }

    const before = this.ledger.length;
    try {
      this.apply(command);
    } catch (error) {
      // A refused command must not leave its id burned; the operator may fix
      // the payload and retry with a fresh intent.
      this.seenCommands.delete(command.command_id);
      if (error instanceof ArenaError) {
        this.ledger.append(
          'FAILURE_SURFACED',
          command.actor,
          { attempted: command.type, error: error.toContract() },
          undefined,
        );
      }
      throw error;
    }
    this.episode.derived_from_sequence = this.ledger.length;
    return this.ledger.since(before);
  }

  private apply(command: Command): void {
    const { actor, payload, command_id: cid } = command;

    switch (command.type) {
      case 'START_EPISODE': {
        this.transition('LIVE');
        this.episode.started_at = this.now();
        this.ledger.append('EPISODE_STARTED', actor, {}, cid);
        return;
      }

      case 'PAUSE_EPISODE': {
        this.transition('PAUSED');
        this.ledger.append('EPISODE_PAUSED', actor, {}, cid);
        return;
      }

      case 'RESUME_EPISODE': {
        this.transition('LIVE');
        this.ledger.append('EPISODE_RESUMED', actor, {}, cid);
        return;
      }

      case 'CONCLUDE_EPISODE': {
        this.transition('CONCLUDED');
        this.episode.concluded_at = this.now();
        this.episode.floor = null;
        this.ledger.append('EPISODE_CONCLUDED', actor, {}, cid);
        return;
      }

      case 'ABORT_EPISODE': {
        this.transition('ABORTED');
        this.episode.floor = null;
        this.ledger.append('EPISODE_ABORTED', actor, { reason: payload.reason ?? '' }, cid);
        return;
      }

      case 'JOIN_PARTICIPANT': {
        const participantId = String(payload.participant_id ?? actor.actor_id);
        const existing = this.episode.participants.find(
          (p) => p.participant_id === participantId,
        );
        if (existing) {
          existing.present = true;
        } else {
          this.episode.participants.push({
            participant_id: participantId,
            actor,
            seat_id: typeof payload.seat_id === 'string' ? payload.seat_id : undefined,
            present: true,
            joined_at: this.now(),
            channel: typeof payload.channel === 'string' ? payload.channel : 'web',
          });
        }
        this.ledger.append('PARTICIPANT_JOINED', actor, { participant_id: participantId }, cid);
        return;
      }

      case 'LEAVE_PARTICIPANT': {
        const participantId = String(payload.participant_id ?? actor.actor_id);
        const participant = this.episode.participants.find(
          (p) => p.participant_id === participantId,
        );
        if (!participant) {
          throw new ArenaError('NOT_FOUND', `unknown participant ${participantId}`, MODULE_ID);
        }
        participant.present = false;
        // Presence loss must not fork reality: the episode and its ledger are
        // untouched, so a reconnect rejoins the same authoritative state.
        this.ledger.append('PARTICIPANT_LEFT', actor, { participant_id: participantId }, cid);
        return;
      }

      case 'ASSIGN_SEAT': {
        const seat = payload.seat as Seat | undefined;
        if (!seat || typeof seat.seat_id !== 'string') {
          throw new ArenaError('CONTRACT_VIOLATION', 'seat payload is required', MODULE_ID);
        }
        if (this.episode.seats.some((s) => s.seat_id === seat.seat_id)) {
          throw new ArenaError('CONTRACT_VIOLATION', `seat ${seat.seat_id} exists`, MODULE_ID);
        }
        this.episode.seats.push(seat);
        // The full record rides on the event so replay never needs an external
        // roster to reconstruct the seat.
        this.ledger.append('SEAT_ASSIGNED', actor, { seat_id: seat.seat_id, seat }, cid);
        return;
      }

      case 'MARK_SEAT_READY': {
        const seat = this.requireSeat(payload.seat_id);
        if (seat.status === 'BLOCKED') {
          throw new ArenaError(
            'MODEL_BINDING_UNAVAILABLE',
            `seat ${seat.seat_id} is blocked: ${seat.blocked_reason ?? 'unknown'}`,
            MODULE_ID,
          );
        }
        seat.status = 'READY';
        this.ledger.append('SEAT_READY', actor, { seat_id: seat.seat_id }, cid);
        return;
      }

      case 'BLOCK_SEAT': {
        const seat = this.requireSeat(payload.seat_id);
        const reason = String(payload.reason ?? 'unspecified');
        seat.status = 'BLOCKED';
        seat.blocked_reason = reason;
        if (this.episode.floor?.seat_id === seat.seat_id) {
          this.revokeFloor(actor, 'MODERATOR', cid);
        }
        this.ledger.append('SEAT_BLOCKED', actor, { seat_id: seat.seat_id, reason }, cid);
        return;
      }

      case 'OPEN_ROUND': {
        this.assertLive();
        const topic = String(payload.topic ?? '').trim();
        if (!topic) {
          throw new ArenaError('CONTRACT_VIOLATION', 'round topic is required', MODULE_ID);
        }
        if (this.episode.rounds.length >= this.episode.stop_conditions.max_rounds) {
          throw new ArenaError(
            'BUDGET_EXCEEDED',
            `max_rounds ${this.episode.stop_conditions.max_rounds} reached`,
            MODULE_ID,
          );
        }
        const open = this.episode.rounds.find((r) => !r.closed_at);
        if (open) {
          throw new ArenaError(
            'ILLEGAL_STATE_TRANSITION',
            `round ${open.round_id} is still open`,
            MODULE_ID,
          );
        }
        const round: Round = {
          round_id: `${this.episode.episode_id}-r${this.episode.rounds.length + 1}`,
          index: this.episode.rounds.length,
          topic,
          phase: 'INTAKE',
          opened_at: this.now(),
        };
        this.episode.rounds.push(round);
        this.episode.current_round_id = round.round_id;
        this.ledger.append('ROUND_OPENED', actor, { round_id: round.round_id, topic }, cid);
        return;
      }

      case 'ADVANCE_PHASE': {
        this.assertLive();
        const round = this.requireCurrentRound();
        const index = ROUND_PHASE_ORDER.indexOf(round.phase);
        const next = ROUND_PHASE_ORDER[index + 1];
        if (!next) {
          throw new ArenaError(
            'ILLEGAL_STATE_TRANSITION',
            `round ${round.round_id} is already at the final phase`,
            MODULE_ID,
          );
        }
        // Phases only move forward, which is what makes the seal irreversible.
        round.phase = next;
        this.ledger.append(
          'ROUND_PHASE_ADVANCED',
          actor,
          { round_id: round.round_id, phase: next },
          cid,
        );
        return;
      }

      case 'CLOSE_ROUND': {
        const round = this.requireCurrentRound();
        round.closed_at = this.now();
        this.episode.current_round_id = undefined;
        this.ledger.append('ROUND_CLOSED', actor, { round_id: round.round_id }, cid);
        return;
      }

      case 'REQUEST_FLOOR': {
        this.assertLive();
        const seat = this.requireSeat(payload.seat_id);
        this.ledger.append('FLOOR_REQUESTED', actor, { seat_id: seat.seat_id }, cid);
        return;
      }

      case 'GRANT_FLOOR': {
        this.assertLive();
        const seat = this.requireSeat(payload.seat_id);
        if (seat.status === 'BLOCKED' || seat.status === 'WITHDRAWN') {
          throw new ArenaError(
            'SEAT_NOT_SEATED',
            `seat ${seat.seat_id} is ${seat.status}`,
            MODULE_ID,
          );
        }
        if (this.episode.kill_switches.seats.includes(seat.seat_id)) {
          throw new ArenaError('KILL_SWITCH_ENGAGED', `seat ${seat.seat_id} is killed`, MODULE_ID);
        }
        const current = this.liveFloor();
        if (current) {
          throw new ArenaError(
            'FLOOR_ALREADY_HELD',
            `floor is held by ${current.seat_id}`,
            MODULE_ID,
            { holder: current.seat_id },
          );
        }
        const seconds = Number(payload.lease_seconds ?? DEFAULT_LEASE_SECONDS);
        const lease: FloorLease = {
          lease_id: `${this.episode.episode_id}-l${this.ledger.length + 1}`,
          seat_id: seat.seat_id,
          granted_at: this.now(),
          expires_at: new Date(Date.now() + seconds * 1000).toISOString(),
          purpose: String(payload.purpose ?? 'turn'),
        };
        this.episode.floor = lease;
        this.ledger.append('FLOOR_GRANTED', actor, { ...lease }, cid);
        return;
      }

      case 'YIELD_FLOOR': {
        const current = this.liveFloor();
        if (!current) {
          throw new ArenaError('FLOOR_NOT_HELD', 'no live floor lease', MODULE_ID);
        }
        current.revoked_at = this.now();
        current.revoke_reason = 'YIELDED';
        this.episode.floor = null;
        this.ledger.append('FLOOR_YIELDED', actor, { seat_id: current.seat_id }, cid);
        return;
      }

      case 'REVOKE_FLOOR': {
        const reason =
          payload.reason === 'HUMAN_BARGE_IN' ? 'HUMAN_BARGE_IN' : 'MODERATOR';
        this.revokeFloor(actor, reason, cid);
        return;
      }

      case 'PUBLISH_TURN': {
        this.assertLive();
        const seat = this.requireSeat(payload.seat_id);
        const current = this.liveFloor();
        if (!current) {
          throw new ArenaError('FLOOR_NOT_HELD', 'no live floor lease', MODULE_ID);
        }
        // The gate: only the lease holder may publish an authoritative turn.
        if (current.seat_id !== seat.seat_id) {
          throw new ArenaError(
            'FLOOR_NOT_HELD',
            `seat ${seat.seat_id} does not hold the floor (${current.seat_id} does)`,
            MODULE_ID,
            { holder: current.seat_id },
          );
        }
        const round = this.requireCurrentRound();
        if (SEALED_PHASES.includes(round.phase)) {
          throw new ArenaError(
            'SEALED_ROUND_VIOLATION',
            `phase ${round.phase} does not permit public turns`,
            MODULE_ID,
          );
        }
        const text = String(payload.text ?? '').trim();
        if (!text) {
          throw new ArenaError('CONTRACT_VIOLATION', 'turn text is required', MODULE_ID);
        }
        this.ledger.append(
          'TURN_PUBLISHED',
          actor,
          {
            seat_id: seat.seat_id,
            round_id: round.round_id,
            text,
            // Telemetry is recorded only when real. Absent provider means
            // absent numbers, never zeros dressed up as measurements.
            provider: seat.provider_binding?.provider ?? null,
            model_id: seat.provider_binding?.model_id ?? null,
          },
          cid,
        );
        return;
      }

      case 'SUBMIT_SEALED_ANSWER': {
        this.assertLive();
        const seat = this.requireSeat(payload.seat_id);
        const round = this.requireCurrentRound();
        if (round.phase !== 'SEALED_ANSWERS') {
          throw new ArenaError(
            'SEALED_ROUND_VIOLATION',
            `sealed answers are only accepted in SEALED_ANSWERS (now ${round.phase})`,
            MODULE_ID,
          );
        }
        const text = String(payload.text ?? '').trim();
        if (!text) {
          throw new ArenaError('CONTRACT_VIOLATION', 'answer text is required', MODULE_ID);
        }
        this.sealedAnswers.set(`${round.round_id}:${seat.seat_id}`, {
          seat_id: seat.seat_id,
          text,
          sealed: true,
        });
        // The event records that an answer exists, not what it says. The text
        // stays out of the readable stream until reveal.
        this.ledger.append(
          'SEALED_ANSWER_SUBMITTED',
          actor,
          { seat_id: seat.seat_id, round_id: round.round_id, sealed: true },
          cid,
        );
        return;
      }

      case 'REVEAL_SEALED_ANSWERS': {
        const round = this.requireCurrentRound();
        const revealIndex = ROUND_PHASE_ORDER.indexOf('CLAIM_EXTRACTION');
        if (ROUND_PHASE_ORDER.indexOf(round.phase) < revealIndex) {
          throw new ArenaError(
            'SEALED_ROUND_VIOLATION',
            `cannot reveal during ${round.phase}`,
            MODULE_ID,
          );
        }
        const revealed: Array<{ seat_id: string; text: string }> = [];
        for (const [key, value] of this.sealedAnswers) {
          if (!key.startsWith(`${round.round_id}:`)) continue;
          value.sealed = false;
          revealed.push({ seat_id: value.seat_id, text: value.text });
        }
        this.ledger.append(
          'SEALED_ANSWERS_REVEALED',
          actor,
          { round_id: round.round_id, answers: revealed },
          cid,
        );
        return;
      }

      case 'RECORD_CLAIM': {
        const seat = this.requireSeat(payload.seat_id);
        this.ledger.append(
          'CLAIM_RECORDED',
          actor,
          {
            seat_id: seat.seat_id,
            text: String(payload.text ?? ''),
            source_sequence: Number(payload.source_sequence ?? 0),
          },
          cid,
        );
        return;
      }

      case 'LINK_EVIDENCE': {
        this.ledger.append(
          'EVIDENCE_LINKED',
          actor,
          {
            claim_id: String(payload.claim_id ?? ''),
            stance: String(payload.stance ?? 'UNRESOLVED'),
            source_uri: payload.source_uri ?? null,
          },
          cid,
        );
        return;
      }

      case 'RAISE_CHALLENGE': {
        this.ledger.append(
          'CHALLENGE_RAISED',
          actor,
          { claim_id: String(payload.claim_id ?? ''), reason: String(payload.reason ?? '') },
          cid,
        );
        return;
      }

      case 'CAST_VOTE': {
        // Weight class is mandatory: an imported reaction is an attributed
        // signal, never a verified one-person-one-vote.
        const weightClass = String(payload.weight_class ?? '');
        if (!['VERIFIED_HUMAN', 'EXTERNAL_SIGNAL', 'PANEL_JUDGE'].includes(weightClass)) {
          throw new ArenaError('CONTRACT_VIOLATION', 'weight_class is required', MODULE_ID);
        }
        this.ledger.append(
          'VOTE_CAST',
          actor,
          {
            choice_seat_id: String(payload.choice_seat_id ?? ''),
            weight_class: weightClass,
            channel: String(payload.channel ?? 'web'),
          },
          cid,
        );
        return;
      }

      case 'RECORD_MINORITY_REPORT': {
        const seat = this.requireSeat(payload.seat_id);
        const record = {
          seat_id: seat.seat_id,
          round_id: this.episode.current_round_id ?? null,
          position: String(payload.position ?? ''),
        };
        this.minorityReports.push(record);
        this.ledger.append('MINORITY_REPORT_RECORDED', actor, record, cid);
        return;
      }

      case 'ENGAGE_KILL_SWITCH': {
        const scope = String(payload.scope ?? 'episode');
        const target = payload.target ? String(payload.target) : undefined;
        if (scope === 'episode') this.episode.kill_switches.episode = true;
        if (scope === 'seat' && target) this.episode.kill_switches.seats.push(target);
        if (scope === 'provider' && target) this.episode.kill_switches.providers.push(target);
        if (scope === 'tool' && target) this.episode.kill_switches.tools.push(target);
        this.ledger.append('KILL_SWITCH_ENGAGED', actor, { scope, target: target ?? null }, cid);
        return;
      }

      case 'RELEASE_KILL_SWITCH': {
        const scope = String(payload.scope ?? 'episode');
        const target = payload.target ? String(payload.target) : undefined;
        if (scope === 'episode') this.episode.kill_switches.episode = false;
        if (scope === 'seat' && target) {
          this.episode.kill_switches.seats = this.episode.kill_switches.seats.filter(
            (s) => s !== target,
          );
        }
        if (scope === 'provider' && target) {
          this.episode.kill_switches.providers = this.episode.kill_switches.providers.filter(
            (p) => p !== target,
          );
        }
        this.ledger.append('KILL_SWITCH_RELEASED', actor, { scope, target: target ?? null }, cid);
        return;
      }

      case 'ISSUE_CORRECTION': {
        const supersedes = Number(payload.supersedes);
        if (!Number.isInteger(supersedes) || supersedes < 1 || supersedes > this.ledger.length) {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            'supersedes must reference an existing sequence',
            MODULE_ID,
          );
        }
        this.ledger.append(
          'CORRECTION_ISSUED',
          actor,
          { note: String(payload.note ?? '') },
          cid,
          supersedes,
        );
        return;
      }

      default: {
        const exhaustive: never = command.type;
        throw new ArenaError(
          'MODULE_NOT_IMPLEMENTED',
          `command ${String(exhaustive)} is not implemented`,
          MODULE_ID,
        );
      }
    }
  }

  private revokeFloor(
    actor: Actor,
    reason: 'HUMAN_BARGE_IN' | 'MODERATOR' | 'TIMEOUT',
    commandId?: string,
  ): void {
    const current = this.liveFloor();
    if (!current) {
      throw new ArenaError('FLOOR_NOT_HELD', 'no live floor lease to revoke', MODULE_ID);
    }
    current.revoked_at = this.now();
    current.revoked_by = actor.actor_id;
    current.revoke_reason = reason;
    this.episode.floor = null;
    this.ledger.append(
      'FLOOR_REVOKED',
      actor,
      { seat_id: current.seat_id, reason },
      commandId,
    );
  }

  /** Visible timeline for replay, with superseded entries marked, not removed. */
  replay(): Array<EpisodeEvent & { superseded: boolean }> {
    const superseded = this.ledger.supersededSequences();
    return this.ledger.all().map((e) => ({ ...e, superseded: superseded.has(e.sequence) }));
  }

  minorityReportRecords(): ReadonlyArray<Record<string, unknown>> {
    return this.minorityReports;
  }
}

/**
 * Rebuild a materialized episode from its event log alone.
 *
 * M01's gate: "Event replay from a recorded event stream recreates identical
 * derived episode state." This is the function the replay test exercises.
 */
export function materialize(seed: Episode, events: readonly EpisodeEvent[]): Episode {
  const episode: Episode = JSON.parse(JSON.stringify(seed));
  episode.seats = [];
  episode.participants = [];
  episode.rounds = [];
  episode.status = 'DRAFT';
  episode.floor = null;
  episode.current_round_id = undefined;

  for (const event of events) {
    const p = event.payload as Record<string, unknown>;
    switch (event.type) {
      case 'EPISODE_STARTED':
        episode.status = 'LIVE';
        break;
      case 'EPISODE_PAUSED':
        episode.status = 'PAUSED';
        break;
      case 'EPISODE_RESUMED':
        episode.status = 'LIVE';
        break;
      case 'EPISODE_CONCLUDED':
        episode.status = 'CONCLUDED';
        episode.floor = null;
        break;
      case 'EPISODE_ABORTED':
        episode.status = 'ABORTED';
        episode.floor = null;
        break;
      case 'SEAT_ASSIGNED': {
        // Reconstructed purely from the event payload — no seed roster lookup,
        // so the log alone is sufficient to rebuild the roster.
        const seat = p.seat as Seat | undefined;
        if (seat) episode.seats.push(JSON.parse(JSON.stringify(seat)) as Seat);
        break;
      }
      case 'SEAT_READY': {
        const seat = episode.seats.find((s) => s.seat_id === p.seat_id);
        if (seat) seat.status = 'READY';
        break;
      }
      case 'SEAT_BLOCKED': {
        const seat = episode.seats.find((s) => s.seat_id === p.seat_id);
        if (seat) {
          seat.status = 'BLOCKED';
          seat.blocked_reason = String(p.reason ?? '');
        }
        break;
      }
      case 'PARTICIPANT_JOINED': {
        const id = String(p.participant_id);
        const existing = episode.participants.find((x) => x.participant_id === id);
        if (existing) existing.present = true;
        else
          episode.participants.push({
            participant_id: id,
            actor: event.actor,
            present: true,
            joined_at: event.occurred_at,
            channel: 'web',
          });
        break;
      }
      case 'PARTICIPANT_LEFT': {
        const participant = episode.participants.find(
          (x) => x.participant_id === String(p.participant_id),
        );
        if (participant) participant.present = false;
        break;
      }
      case 'ROUND_OPENED':
        episode.rounds.push({
          round_id: String(p.round_id),
          index: episode.rounds.length,
          topic: String(p.topic),
          phase: 'INTAKE',
          opened_at: event.occurred_at,
        });
        episode.current_round_id = String(p.round_id);
        break;
      case 'ROUND_PHASE_ADVANCED': {
        const round = episode.rounds.find((r) => r.round_id === String(p.round_id));
        if (round) round.phase = p.phase as RoundPhase;
        break;
      }
      case 'ROUND_CLOSED': {
        const round = episode.rounds.find((r) => r.round_id === String(p.round_id));
        if (round) round.closed_at = event.occurred_at;
        episode.current_round_id = undefined;
        break;
      }
      case 'FLOOR_GRANTED':
        episode.floor = {
          lease_id: String(p.lease_id),
          seat_id: String(p.seat_id),
          granted_at: String(p.granted_at),
          expires_at: String(p.expires_at),
          purpose: String(p.purpose ?? 'turn'),
        };
        break;
      case 'FLOOR_YIELDED':
      case 'FLOOR_REVOKED':
        episode.floor = null;
        break;
      case 'KILL_SWITCH_ENGAGED':
        if (p.scope === 'episode') episode.kill_switches.episode = true;
        if (p.scope === 'seat' && p.target) episode.kill_switches.seats.push(String(p.target));
        break;
      case 'KILL_SWITCH_RELEASED':
        if (p.scope === 'episode') episode.kill_switches.episode = false;
        if (p.scope === 'seat' && p.target)
          episode.kill_switches.seats = episode.kill_switches.seats.filter(
            (s) => s !== String(p.target),
          );
        break;
      default:
        break;
    }
    episode.derived_from_sequence = event.sequence;
  }
  return episode;
}
