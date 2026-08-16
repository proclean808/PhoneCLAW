import { createHash } from 'node:crypto';
import { seal, unseal, type SealedEnvelope } from './seal';
import {
  ArenaError,
  ROUND_PHASE_ORDER,
  SEALED_PHASES,
  deriveSeatFromSnapshot,
  type Actor,
  type Command,
  type CorrectionRecord,
  type DerivedSeat,
  type Episode,
  type EpisodeEvent,
  type EpisodeStatus,
  type FloorLease,
  type PendingEvent,
  type PublishedTurn,
  type Round,
  type RoundPhase,
  type SeatSnapshot,
} from '@/lib/contracts';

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

/** Result of executing a command. Events are persisted in both outcomes. */
export type ExecuteResult =
  | { ok: true; events: PendingEvent[] }
  | { ok: false; error: ArenaError; events: PendingEvent[] };

/**
 * Deterministic reducer: ordered event stream → authoritative episode state.
 *
 * Build contract v1.0.1 architecture principle:
 *
 *   "Event replay must reconstruct authoritative episode state from the ordered
 *    event log alone; no seed roster, mutable registry, or external lookup may
 *    be required for historical state reconstruction."
 *
 * This function therefore takes events and nothing else. There is no seed
 * parameter, by design — DEFECT-001 was exactly a seed-roster dependency here.
 */
export function materialize(events: readonly EpisodeEvent[]): Episode {
  const created = events.find((e) => e.type === 'EPISODE_CREATED');
  if (!created) {
    throw new ArenaError(
      'CONTRACT_VIOLATION',
      'event stream does not begin with EPISODE_CREATED',
      'M06_EVIDENCE_LEDGER',
    );
  }
  const shell = created.payload as Record<string, unknown>;

  const episode: Episode = {
    episode_id: String(shell.episode_id),
    title: String(shell.title),
    series: String(shell.series ?? 'BotCast Arena'),
    status: 'DRAFT',
    created_at: String(shell.created_at ?? created.occurred_at),
    authorized_moderators: Array.isArray(shell.authorized_moderators)
      ? (shell.authorized_moderators as string[])
      : [],
    seats: [],
    participants: [],
    rounds: [],
    floor: null,
    turns: [],
    corrections: [],
    sealed_answers: [],
    stop_conditions: (shell.stop_conditions as Episode['stop_conditions']) ?? {
      max_rounds: 3,
      max_wall_clock_seconds: 3600,
      max_cost_usd: 0,
    },
    kill_switches: { episode: false, seats: [], providers: [], tools: [] },
    derived_from_sequence: 0,
  };

  const seatOf = (id: unknown): DerivedSeat | undefined =>
    episode.seats.find((s) => s.snapshot.seat_id === String(id));

  for (const event of events) {
    const p = event.payload as Record<string, unknown>;

    switch (event.type) {
      case 'EPISODE_CREATED':
        break;
      case 'EPISODE_STARTED':
        episode.status = 'LIVE';
        episode.started_at = event.occurred_at;
        break;
      case 'EPISODE_PAUSED':
        episode.status = 'PAUSED';
        break;
      case 'EPISODE_RESUMED':
        episode.status = 'LIVE';
        break;
      case 'EPISODE_CONCLUDED':
        episode.status = 'CONCLUDED';
        episode.concluded_at = event.occurred_at;
        episode.floor = null;
        break;
      case 'EPISODE_ABORTED':
        episode.status = 'ABORTED';
        episode.floor = null;
        break;

      case 'SEAT_ASSIGNED': {
        // Reconstructed purely from the embedded immutable snapshot.
        const snapshot = p.seat as SeatSnapshot | undefined;
        if (snapshot) episode.seats.push(deriveSeatFromSnapshot(structuredClone(snapshot)));
        break;
      }
      case 'SEAT_READY': {
        const seat = seatOf(p.seat_id);
        if (seat && seat.active) {
          seat.status = 'READY';
          seat.blocked_reason = null;
        }
        break;
      }
      case 'SEAT_BLOCKED': {
        const seat = seatOf(p.seat_id);
        if (seat) {
          seat.status = 'BLOCKED';
          seat.blocked_reason = String(p.reason ?? '');
        }
        break;
      }
      case 'SEAT_WITHDRAWN': {
        const seat = seatOf(p.seat_id);
        if (seat) {
          seat.status = 'WITHDRAWN';
          seat.active = false;
        }
        break;
      }
      case 'SEAT_REBOUND': {
        // The original SEAT_ASSIGNED snapshot is untouched; only the derived
        // effective binding moves, and the prior binding is kept in history.
        const seat = seatOf(p.seat_id);
        if (seat) {
          seat.provider_id = String(p.provider_id);
          seat.model_id = String(p.model_id);
          seat.model_version = p.model_version === null ? null : String(p.model_version ?? '') || null;
          seat.provider_account_ref =
            p.provider_account_ref === null || p.provider_account_ref === undefined
              ? null
              : String(p.provider_account_ref);
          seat.capabilities = p.capabilities as DerivedSeat['capabilities'];
          seat.binding_history.push({
            provider_id: seat.provider_id,
            model_id: seat.model_id,
            model_version: seat.model_version,
            provider_account_ref: seat.provider_account_ref,
            capabilities: seat.capabilities,
            bound_at: event.occurred_at,
            reason: String(p.reason ?? 'rebind'),
          });
          // A rebind clears a binding-related block but does not auto-ready.
          if (seat.status === 'BLOCKED') {
            seat.status = 'SEATED';
            seat.blocked_reason = null;
          }
        }
        break;
      }
      case 'SEAT_SCOPE_CHANGED': {
        const seat = seatOf(p.seat_id);
        if (seat) {
          if (p.memory_scope) seat.memory_scope = p.memory_scope as DerivedSeat['memory_scope'];
          if (p.tool_scope) seat.tool_scope = p.tool_scope as DerivedSeat['tool_scope'];
          if (p.channel_presence)
            seat.channel_presence = p.channel_presence as DerivedSeat['channel_presence'];
        }
        break;
      }
      case 'SEAT_DEACTIVATED': {
        const seat = seatOf(p.seat_id);
        if (seat) {
          seat.active = false;
          seat.status = 'WITHDRAWN';
          seat.blocked_reason = String(p.reason ?? '');
        }
        break;
      }
      case 'SEAT_REPLACED': {
        const seat = seatOf(p.seat_id);
        if (seat) {
          seat.active = false;
          seat.status = 'REPLACED';
          seat.replaced_by_seat_id = String(p.replaced_by_seat_id);
        }
        break;
      }

      case 'PARTICIPANT_JOINED': {
        const id = String(p.participant_id);
        const existing = episode.participants.find((x) => x.participant_id === id);
        if (existing) {
          existing.present = true;
        } else {
          episode.participants.push({
            participant_id: id,
            actor: event.actor,
            seat_id: p.seat_id ? String(p.seat_id) : null,
            present: true,
            joined_at: event.occurred_at,
            channel: String(p.channel ?? 'web'),
          });
        }
        break;
      }
      case 'PARTICIPANT_LEFT': {
        const participant = episode.participants.find(
          (x) => x.participant_id === String(p.participant_id),
        );
        // Presence loss never destroys the episode — reconnect rejoins the
        // same authoritative state.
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

      case 'TURN_PUBLISHED': {
        const t = p.telemetry as Record<string, unknown> | undefined;
        const num = (v: unknown): number | null =>
          v === null || v === undefined ? null : Number(v);
        episode.turns.push({
          sequence: event.sequence,
          seat_id: String(p.seat_id),
          round_id: String(p.round_id),
          text: String(p.text),
          published_at: event.occurred_at,
          provider_id: t?.provider_id ? String(t.provider_id) : null,
          model_id: t?.model_id ? String(t.model_id) : null,
          model_version: t?.model_version ? String(t.model_version) : null,
          provider_request_id: t?.provider_request_id ? String(t.provider_request_id) : null,
          latency_ms: num(t?.latency_ms),
          input_tokens: num(t?.input_tokens),
          output_tokens: num(t?.output_tokens),
          cost_usd: num(t?.cost_usd),
          attempts: Number(t?.attempts ?? 1),
          superseded: false,
        });
        break;
      }

      case 'SEALED_ANSWER_SUBMITTED': {
        // Only the commitment and the envelope. No plaintext exists here.
        episode.sealed_answers.push({
          seat_id: String(p.seat_id),
          round_id: String(p.round_id),
          commitment: String(p.commitment),
          envelope: p.envelope as SealedEnvelope,
          submitted_sequence: event.sequence,
          revealed: false,
          text: null,
        });
        break;
      }
      case 'SEALED_ANSWERS_REVEALED': {
        const answers = (p.answers ?? []) as Array<{ seat_id: string; text: string }>;
        for (const answer of answers) {
          const record = episode.sealed_answers.find(
            (a) => a.round_id === String(p.round_id) && a.seat_id === answer.seat_id,
          );
          if (record) {
            record.revealed = true;
            record.text = answer.text;
          }
        }
        break;
      }

      case 'CORRECTION_PROPOSED': {
        // Deliberately changes no derived authoritative state.
        episode.corrections.push({
          correction_id: String(p.correction_id),
          target_sequence: Number(p.target_sequence),
          proposed_by: event.actor,
          proposed_at: event.occurred_at,
          proposed_sequence: event.sequence,
          note: String(p.note ?? ''),
          replacement_text:
            p.replacement_text === null || p.replacement_text === undefined
              ? null
              : String(p.replacement_text),
          status: 'PROPOSED',
          decided_by: null,
          decided_at: null,
          decided_sequence: null,
          decision_reason: null,
        });
        break;
      }
      case 'CORRECTION_APPROVED': {
        const record = episode.corrections.find(
          (c) => c.correction_id === String(p.correction_id),
        );
        if (record) {
          record.status = 'APPROVED';
          record.decided_by = event.actor;
          record.decided_at = event.occurred_at;
          record.decided_sequence = event.sequence;
          record.decision_reason = p.reason ? String(p.reason) : null;
          // Approval is the only thing that supersedes derived state.
          const turn = episode.turns.find((t) => t.sequence === record.target_sequence);
          if (turn) turn.superseded = true;
        }
        break;
      }
      case 'CORRECTION_REJECTED': {
        const record = episode.corrections.find(
          (c) => c.correction_id === String(p.correction_id),
        );
        if (record) {
          record.status = 'REJECTED';
          record.decided_by = event.actor;
          record.decided_at = event.occurred_at;
          record.decided_sequence = event.sequence;
          record.decision_reason = p.reason ? String(p.reason) : null;
        }
        break;
      }

      case 'KILL_SWITCH_ENGAGED':
        if (p.scope === 'episode') episode.kill_switches.episode = true;
        if (p.scope === 'seat' && p.target) episode.kill_switches.seats.push(String(p.target));
        if (p.scope === 'provider' && p.target)
          episode.kill_switches.providers.push(String(p.target));
        if (p.scope === 'tool' && p.target) episode.kill_switches.tools.push(String(p.target));
        break;
      case 'KILL_SWITCH_RELEASED':
        if (p.scope === 'episode') episode.kill_switches.episode = false;
        if (p.scope === 'seat' && p.target)
          episode.kill_switches.seats = episode.kill_switches.seats.filter(
            (s) => s !== String(p.target),
          );
        if (p.scope === 'provider' && p.target)
          episode.kill_switches.providers = episode.kill_switches.providers.filter(
            (s) => s !== String(p.target),
          );
        break;

      default:
        // Informational events (requests, claims, votes, failures) do not move
        // authoritative state; they remain readable in the ledger.
        break;
    }

    episode.derived_from_sequence = event.sequence;
  }

  return episode;
}

/**
 * The authoritative episode, loaded from its event log.
 *
 * The engine holds no durable state of its own: it is constructed per request
 * from the ledger, produces pending events, and is discarded. That is what
 * makes the store the single source of truth.
 */
export class ArenaEngine {
  private episode: Episode;
  private pending: PendingEvent[] = [];
  private readonly commandIndex = new Map<string, EpisodeEvent[]>();
  private readonly commandFingerprints = new Map<string, string>();
  readonly headSequence: number;

  private constructor(events: readonly EpisodeEvent[]) {
    this.episode = materialize(events);
    this.headSequence = events.length;
    for (const event of events) {
      if (!event.command_id) continue;
      const list = this.commandIndex.get(event.command_id) ?? [];
      list.push(event);
      this.commandIndex.set(event.command_id, list);
      if (event.payload && typeof event.payload === 'object') {
        const fingerprint = (event.payload as Record<string, unknown>).__cmd_fingerprint;
        if (typeof fingerprint === 'string') {
          this.commandFingerprints.set(event.command_id, fingerprint);
        }
      }
    }
  }

  static fromEvents(events: readonly EpisodeEvent[]): ArenaEngine {
    return new ArenaEngine(events);
  }

  /** Materialized view, with lease expiry evaluated lazily on read. */
  state(): Episode {
    return { ...this.episode, floor: this.liveFloor() };
  }

  /** Events a command already produced, or null if it is new. */
  findCommandEvents(commandId: string): EpisodeEvent[] | null {
    return this.commandIndex.get(commandId) ?? null;
  }

  /**
   * Detect a reused command_id carrying different intent. Idempotency protects
   * against duplicate delivery, not against two different commands sharing an
   * identity.
   */
  conflictsWith(command: Command): boolean {
    const previous = this.commandFingerprints.get(command.command_id);
    if (previous === undefined) return false;
    return previous !== fingerprintOf(command);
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

  private emit(
    type: PendingEvent['type'],
    actor: Actor,
    payload: Record<string, unknown>,
    commandId?: string | null,
    supersedes?: number | null,
  ): void {
    this.pending.push({
      type,
      actor,
      payload,
      command_id: commandId ?? null,
      supersedes: supersedes ?? null,
    });
  }

  private requireSeat(seatId: unknown): DerivedSeat {
    if (typeof seatId !== 'string' || !seatId) {
      throw new ArenaError('CONTRACT_VIOLATION', 'seat_id is required', MODULE_ID);
    }
    const seat = this.episode.seats.find((s) => s.snapshot.seat_id === seatId);
    if (!seat) {
      throw new ArenaError('SEAT_NOT_SEATED', `unknown seat ${seatId}`, MODULE_ID, { seatId });
    }
    return seat;
  }

  private requireCurrentRound(): Round {
    const round = this.episode.rounds.find(
      (r) => r.round_id === this.episode.current_round_id,
    );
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

  /**
   * Authority check for corrections.
   *
   * The authorized set is recorded on EPISODE_CREATED, so it is itself part of
   * replayable history and cannot be widened by editing config afterwards.
   */
  private assertAuthorizedModerator(actor: Actor): void {
    if (!this.episode.authorized_moderators.includes(actor.actor_id)) {
      throw new ArenaError(
        'NOT_AUTHORIZED',
        `actor ${actor.actor_id} is not an authorized moderator for this episode`,
        'M06_EVIDENCE_LEDGER',
        { authorized: this.episode.authorized_moderators },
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
   * Execute a command, returning the events to append.
   *
   * On refusal the only event returned is FAILURE_SURFACED — any partial events
   * the command had produced are discarded, so a refused command never leaves a
   * half-applied transition in the log.
   */
  execute(command: Command): ExecuteResult {
    this.pending = [];
    const fingerprint = fingerprintOf(command);
    try {
      if (this.conflictsWith(command)) {
        throw new ArenaError(
          'IDEMPOTENCY_CONFLICT',
          `command_id ${command.command_id} was already used with a different payload`,
          MODULE_ID,
          { command_id: command.command_id },
        );
      }
      this.apply(command);
      // Stamp the fingerprint so a later reuse with different intent conflicts.
      if (this.pending.length > 0) {
        this.pending[0].payload = {
          ...this.pending[0].payload,
          __cmd_fingerprint: fingerprint,
        };
      }
      return { ok: true, events: this.pending };
    } catch (error) {
      const arenaError =
        error instanceof ArenaError
          ? error
          : new ArenaError(
              'CONTRACT_VIOLATION',
              error instanceof Error ? error.message : 'unexpected failure',
              MODULE_ID,
            );
      // Discard partial work; record only that the command was refused.
      this.pending = [];
      this.emit('FAILURE_SURFACED', command.actor, {
        attempted: command.type,
        command_id: command.command_id,
        error: arenaError.toContract(),
      });
      return { ok: false, error: arenaError, events: this.pending };
    }
  }

  private apply(command: Command): void {
    const { actor, payload, command_id: cid } = command;

    switch (command.type) {
      case 'START_EPISODE':
        this.transition('LIVE');
        this.emit('EPISODE_STARTED', actor, {}, cid);
        return;

      case 'PAUSE_EPISODE':
        this.transition('PAUSED');
        this.emit('EPISODE_PAUSED', actor, {}, cid);
        return;

      case 'RESUME_EPISODE':
        this.transition('LIVE');
        this.emit('EPISODE_RESUMED', actor, {}, cid);
        return;

      case 'CONCLUDE_EPISODE':
        this.transition('CONCLUDED');
        this.emit('EPISODE_CONCLUDED', actor, {}, cid);
        return;

      case 'ABORT_EPISODE':
        this.transition('ABORTED');
        this.emit('EPISODE_ABORTED', actor, { reason: payload.reason ?? '' }, cid);
        return;

      case 'JOIN_PARTICIPANT': {
        const participantId = String(payload.participant_id ?? actor.actor_id);
        this.emit(
          'PARTICIPANT_JOINED',
          actor,
          {
            participant_id: participantId,
            seat_id: payload.seat_id ?? null,
            channel: payload.channel ?? 'web',
          },
          cid,
        );
        return;
      }

      case 'LEAVE_PARTICIPANT': {
        const participantId = String(payload.participant_id ?? actor.actor_id);
        if (!this.episode.participants.some((p) => p.participant_id === participantId)) {
          throw new ArenaError('NOT_FOUND', `unknown participant ${participantId}`, MODULE_ID);
        }
        this.emit('PARTICIPANT_LEFT', actor, { participant_id: participantId }, cid);
        return;
      }

      case 'ASSIGN_SEAT': {
        const snapshot = payload.seat as SeatSnapshot | undefined;
        if (!snapshot || typeof snapshot.seat_id !== 'string') {
          throw new ArenaError('CONTRACT_VIOLATION', 'seat snapshot is required', MODULE_ID);
        }
        if (this.episode.seats.some((s) => s.snapshot.seat_id === snapshot.seat_id)) {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            `seat ${snapshot.seat_id} exists`,
            MODULE_ID,
          );
        }
        this.emit('SEAT_ASSIGNED', actor, { seat_id: snapshot.seat_id, seat: snapshot }, cid);
        return;
      }

      case 'MARK_SEAT_READY': {
        const seat = this.requireSeat(payload.seat_id);
        if (!seat.active) {
          throw new ArenaError('SEAT_NOT_SEATED', `seat ${seat.snapshot.seat_id} is inactive`, MODULE_ID);
        }
        if (seat.status === 'BLOCKED') {
          throw new ArenaError(
            'MODEL_BINDING_UNAVAILABLE',
            `seat ${seat.snapshot.seat_id} is blocked: ${seat.blocked_reason ?? 'unknown'}`,
            MODULE_ID,
          );
        }
        this.emit('SEAT_READY', actor, { seat_id: seat.snapshot.seat_id }, cid);
        return;
      }

      case 'BLOCK_SEAT': {
        const seat = this.requireSeat(payload.seat_id);
        const reason = String(payload.reason ?? 'unspecified');
        this.emit('SEAT_BLOCKED', actor, { seat_id: seat.snapshot.seat_id, reason }, cid);
        const current = this.liveFloor();
        if (current?.seat_id === seat.snapshot.seat_id) {
          this.emit('FLOOR_REVOKED', actor, {
            seat_id: seat.snapshot.seat_id,
            reason: 'MODERATOR',
          });
        }
        return;
      }

      case 'REBIND_SEAT': {
        // M05 gate: a persona moves to another provider without changing its
        // public identity. The SEAT_ASSIGNED snapshot is never touched.
        const seat = this.requireSeat(payload.seat_id);
        const providerId = String(payload.provider_id ?? '').trim();
        const modelId = String(payload.model_id ?? '').trim();
        if (!providerId || !modelId) {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            'provider_id and model_id are required to rebind',
            'M05_PERSONA_SEAT_REGISTRY',
          );
        }
        if (!payload.capabilities) {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            'capabilities snapshot is required to rebind (replay must not consult the registry)',
            'M05_PERSONA_SEAT_REGISTRY',
          );
        }
        this.emit(
          'SEAT_REBOUND',
          actor,
          {
            seat_id: seat.snapshot.seat_id,
            provider_id: providerId,
            model_id: modelId,
            model_version: payload.model_version ?? null,
            provider_account_ref: payload.provider_account_ref ?? null,
            capabilities: payload.capabilities,
            reason: String(payload.reason ?? 'rebind'),
          },
          cid,
        );
        return;
      }

      case 'CHANGE_SEAT_SCOPE': {
        const seat = this.requireSeat(payload.seat_id);
        if (!payload.memory_scope && !payload.tool_scope && !payload.channel_presence) {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            'at least one scope must be supplied',
            'M05_PERSONA_SEAT_REGISTRY',
          );
        }
        this.emit(
          'SEAT_SCOPE_CHANGED',
          actor,
          {
            seat_id: seat.snapshot.seat_id,
            memory_scope: payload.memory_scope ?? null,
            tool_scope: payload.tool_scope ?? null,
            channel_presence: payload.channel_presence ?? null,
            reason: String(payload.reason ?? 'scope change'),
          },
          cid,
        );
        return;
      }

      case 'DEACTIVATE_SEAT': {
        const seat = this.requireSeat(payload.seat_id);
        this.emit(
          'SEAT_DEACTIVATED',
          actor,
          { seat_id: seat.snapshot.seat_id, reason: String(payload.reason ?? '') },
          cid,
        );
        const current = this.liveFloor();
        if (current?.seat_id === seat.snapshot.seat_id) {
          this.emit('FLOOR_REVOKED', actor, {
            seat_id: seat.snapshot.seat_id,
            reason: 'MODERATOR',
          });
        }
        return;
      }

      case 'REPLACE_SEAT': {
        const seat = this.requireSeat(payload.seat_id);
        const replacement = payload.replacement as SeatSnapshot | undefined;
        if (!replacement || typeof replacement.seat_id !== 'string') {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            'replacement seat snapshot is required',
            'M05_PERSONA_SEAT_REGISTRY',
          );
        }
        this.emit('SEAT_ASSIGNED', actor, {
          seat_id: replacement.seat_id,
          seat: replacement,
        }, cid);
        this.emit('SEAT_REPLACED', actor, {
          seat_id: seat.snapshot.seat_id,
          replaced_by_seat_id: replacement.seat_id,
          reason: String(payload.reason ?? ''),
        });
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
        this.emit(
          'ROUND_OPENED',
          actor,
          {
            round_id: `${this.episode.episode_id}-r${this.episode.rounds.length + 1}`,
            topic,
          },
          cid,
        );
        return;
      }

      case 'ADVANCE_PHASE': {
        this.assertLive();
        const round = this.requireCurrentRound();
        const next = ROUND_PHASE_ORDER[ROUND_PHASE_ORDER.indexOf(round.phase) + 1];
        if (!next) {
          throw new ArenaError(
            'ILLEGAL_STATE_TRANSITION',
            `round ${round.round_id} is already at the final phase`,
            MODULE_ID,
          );
        }
        // Phases only move forward, which is what makes the seal irreversible.
        this.emit('ROUND_PHASE_ADVANCED', actor, { round_id: round.round_id, phase: next }, cid);
        return;
      }

      case 'CLOSE_ROUND': {
        const round = this.requireCurrentRound();
        this.emit('ROUND_CLOSED', actor, { round_id: round.round_id }, cid);
        return;
      }

      case 'REQUEST_FLOOR': {
        this.assertLive();
        const seat = this.requireSeat(payload.seat_id);
        this.emit('FLOOR_REQUESTED', actor, { seat_id: seat.snapshot.seat_id }, cid);
        return;
      }

      case 'GRANT_FLOOR': {
        this.assertLive();
        const seat = this.requireSeat(payload.seat_id);
        if (!seat.active) {
          throw new ArenaError(
            'SEAT_NOT_SEATED',
            `seat ${seat.snapshot.seat_id} is ${seat.status}`,
            MODULE_ID,
          );
        }
        if (seat.status === 'BLOCKED' || seat.status === 'WITHDRAWN') {
          throw new ArenaError(
            'SEAT_NOT_SEATED',
            `seat ${seat.snapshot.seat_id} is ${seat.status}`,
            MODULE_ID,
          );
        }
        if (this.episode.kill_switches.seats.includes(seat.snapshot.seat_id)) {
          throw new ArenaError(
            'KILL_SWITCH_ENGAGED',
            `seat ${seat.snapshot.seat_id} is killed`,
            MODULE_ID,
          );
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
        this.emit(
          'FLOOR_GRANTED',
          actor,
          {
            lease_id: `${this.episode.episode_id}-l${this.headSequence + this.pending.length + 1}`,
            seat_id: seat.snapshot.seat_id,
            granted_at: this.now(),
            expires_at: new Date(Date.now() + seconds * 1000).toISOString(),
            purpose: String(payload.purpose ?? 'turn'),
          },
          cid,
        );
        return;
      }

      case 'YIELD_FLOOR': {
        const current = this.liveFloor();
        if (!current) {
          throw new ArenaError('FLOOR_NOT_HELD', 'no live floor lease', MODULE_ID);
        }
        this.emit('FLOOR_YIELDED', actor, { seat_id: current.seat_id, reason: 'YIELDED' }, cid);
        return;
      }

      case 'REVOKE_FLOOR': {
        const current = this.liveFloor();
        if (!current) {
          throw new ArenaError('FLOOR_NOT_HELD', 'no live floor lease to revoke', MODULE_ID);
        }
        const reason = payload.reason === 'HUMAN_BARGE_IN' ? 'HUMAN_BARGE_IN' : 'MODERATOR';
        this.emit(
          'FLOOR_REVOKED',
          actor,
          { seat_id: current.seat_id, reason, revoked_by: actor.actor_id },
          cid,
        );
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
        if (current.seat_id !== seat.snapshot.seat_id) {
          throw new ArenaError(
            'FLOOR_NOT_HELD',
            `seat ${seat.snapshot.seat_id} does not hold the floor (${current.seat_id} does)`,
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
        this.emit(
          'TURN_PUBLISHED',
          actor,
          {
            seat_id: seat.snapshot.seat_id,
            round_id: round.round_id,
            text,
            // Telemetry is recorded only when measured. A human turn carries
            // nulls rather than zeros dressed up as measurements.
            telemetry: payload.telemetry ?? null,
          },
          cid,
        );
        return;
      }

      case 'GENERATE_TURN':
        // Async I/O; routed through the model gateway service, which performs
        // the provider call and then issues PUBLISH_TURN with real telemetry.
        throw new ArenaError(
          'CONTRACT_VIOLATION',
          'GENERATE_TURN must be issued via POST /api/episodes/:id/turns',
          'M04_MODEL_GATEWAY',
        );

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
        // The plaintext never enters the ledger. `seal()` raises when no key is
        // configured, so a sealed round cannot silently degrade to clear text.
        const { envelope, commitment } = seal(text);
        this.emit(
          'SEALED_ANSWER_SUBMITTED',
          actor,
          {
            seat_id: seat.snapshot.seat_id,
            round_id: round.round_id,
            sealed: true,
            commitment,
            envelope,
          },
          cid,
        );
        return;
      }

      case 'REVEAL_SEALED_ANSWERS': {
        const round = this.requireCurrentRound();
        if (
          ROUND_PHASE_ORDER.indexOf(round.phase) <
          ROUND_PHASE_ORDER.indexOf('CLAIM_EXTRACTION')
        ) {
          throw new ArenaError(
            'SEALED_ROUND_VIOLATION',
            `cannot reveal during ${round.phase}`,
            MODULE_ID,
          );
        }
        // Decrypt here, at the moment the protocol permits it, and write the
        // plaintext into the reveal event — so replay after a reveal needs no
        // key, while replay before one still sees only commitments.
        const answers = this.episode.sealed_answers
          .filter((a) => a.round_id === round.round_id && !a.revealed)
          .map((a) => ({
            seat_id: a.seat_id,
            commitment: a.commitment,
            text: unseal(a.envelope as SealedEnvelope, a.commitment),
          }));
        this.emit(
          'SEALED_ANSWERS_REVEALED',
          actor,
          { round_id: round.round_id, answers },
          cid,
        );
        return;
      }

      case 'RECORD_CLAIM': {
        const seat = this.requireSeat(payload.seat_id);
        this.emit(
          'CLAIM_RECORDED',
          actor,
          {
            claim_id: String(payload.claim_id ?? `${this.episode.episode_id}-claim-${this.headSequence + 1}`),
            seat_id: seat.snapshot.seat_id,
            text: String(payload.text ?? ''),
            source_sequence: Number(payload.source_sequence ?? 0),
          },
          cid,
        );
        return;
      }

      case 'LINK_EVIDENCE': {
        const stance = String(payload.stance ?? 'UNRESOLVED');
        if (!['SUPPORTS', 'CONTRADICTS', 'UNRESOLVED'].includes(stance)) {
          throw new ArenaError('CONTRACT_VIOLATION', `invalid stance ${stance}`, MODULE_ID);
        }
        this.emit(
          'EVIDENCE_LINKED',
          actor,
          {
            claim_id: String(payload.claim_id ?? ''),
            stance,
            source_uri: payload.source_uri ?? null,
            content_hash: payload.content_hash ?? null,
          },
          cid,
        );
        return;
      }

      case 'RAISE_CHALLENGE':
        this.emit(
          'CHALLENGE_RAISED',
          actor,
          { claim_id: String(payload.claim_id ?? ''), reason: String(payload.reason ?? '') },
          cid,
        );
        return;

      case 'CAST_VOTE': {
        // Weight class is mandatory: an imported reaction is an attributed
        // signal, never a verified one-person-one-vote.
        const weightClass = String(payload.weight_class ?? '');
        if (!['VERIFIED_HUMAN', 'EXTERNAL_SIGNAL', 'PANEL_JUDGE'].includes(weightClass)) {
          throw new ArenaError('CONTRACT_VIOLATION', 'weight_class is required', MODULE_ID);
        }
        this.emit(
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
        this.emit(
          'MINORITY_REPORT_RECORDED',
          actor,
          {
            seat_id: seat.snapshot.seat_id,
            round_id: this.episode.current_round_id ?? null,
            position: String(payload.position ?? ''),
          },
          cid,
        );
        return;
      }

      case 'ENGAGE_KILL_SWITCH':
        this.emit(
          'KILL_SWITCH_ENGAGED',
          actor,
          { scope: String(payload.scope ?? 'episode'), target: payload.target ?? null },
          cid,
        );
        return;

      case 'RELEASE_KILL_SWITCH':
        this.emit(
          'KILL_SWITCH_RELEASED',
          actor,
          { scope: String(payload.scope ?? 'episode'), target: payload.target ?? null },
          cid,
        );
        return;

      case 'PROPOSE_CORRECTION': {
        // A proposal is a request, not a change. Anyone may raise one; it moves
        // no derived state until an authorized moderator approves it.
        const target = Number(payload.target_sequence);
        if (!Number.isInteger(target) || target < 1 || target > this.headSequence) {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            'target_sequence must reference an existing sequence',
            'M06_EVIDENCE_LEDGER',
          );
        }
        this.emit(
          'CORRECTION_PROPOSED',
          actor,
          {
            correction_id: String(
              payload.correction_id ?? `${this.episode.episode_id}-corr-${this.headSequence + 1}`,
            ),
            target_sequence: target,
            note: String(payload.note ?? ''),
            replacement_text: payload.replacement_text ?? null,
          },
          cid,
        );
        return;
      }

      case 'APPROVE_CORRECTION': {
        this.assertAuthorizedModerator(actor);
        const record = this.findPendingCorrection(payload.correction_id);
        // `supersedes` is carried on the approval, never on the proposal —
        // approval is the only event that supersedes derived truth.
        this.emit(
          'CORRECTION_APPROVED',
          actor,
          {
            correction_id: record.correction_id,
            target_sequence: record.target_sequence,
            reason: String(payload.reason ?? ''),
          },
          cid,
          record.target_sequence,
        );
        return;
      }

      case 'REJECT_CORRECTION': {
        this.assertAuthorizedModerator(actor);
        const record = this.findPendingCorrection(payload.correction_id);
        this.emit(
          'CORRECTION_REJECTED',
          actor,
          {
            correction_id: record.correction_id,
            target_sequence: record.target_sequence,
            reason: String(payload.reason ?? ''),
          },
          cid,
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

  private findPendingCorrection(correctionId: unknown): CorrectionRecord {
    const id = String(correctionId ?? '');
    const record = this.episode.corrections.find((c) => c.correction_id === id);
    if (!record) {
      throw new ArenaError('NOT_FOUND', `unknown correction ${id}`, 'M06_EVIDENCE_LEDGER');
    }
    if (record.status !== 'PROPOSED') {
      throw new ArenaError(
        'CORRECTION_NOT_PENDING',
        `correction ${id} is already ${record.status}`,
        'M06_EVIDENCE_LEDGER',
      );
    }
    return record;
  }
}

/**
 * Stable fingerprint of a command's intent, for idempotency conflict checks.
 *
 * Hashed, not stored raw. The fingerprint rides on an event payload, and a raw
 * one would echo the whole command — which for SUBMIT_SEALED_ANSWER means the
 * sealed text would be readable in the ledger before the round reveals. A
 * digest detects a changed intent just as well without republishing the input.
 */
function fingerprintOf(command: Command): string {
  return createHash('sha256')
    .update(JSON.stringify({ type: command.type, payload: command.payload }))
    .digest('hex');
}

