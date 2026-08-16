import { createHash, randomInt } from 'node:crypto';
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
  type A2AAgentRecord,
  type AgentCard,
  type ToolDescriptor,
  type ToolInvocation,
  isDangerousClass,
  type ChannelBinding,
  type ChannelIdentity,
  type ChannelSignal,
  type DisclosureRecord,
  type HandoffRecord,
  type BlindedCandidate,
  type CandidateAssignment,
  type JudgeBallot,
  type JudgingRoundRecord,
  candidateLabel,
} from '@/lib/contracts';

const MODULE_ID = 'M02_ARENA_CONTROL_PLANE';
const M10 = 'M10_PLATFORMULA_TOOL_SKILL_LAYER';
const M08 = 'M08_REALTIME_MEDIA_PHONE';
const M09 = 'M09_EXTERNAL_CHANNEL_ADAPTERS';
const M07 = 'M07_DEBATE_JUDGING';

type ErrorCodeName = ConstructorParameters<typeof ArenaError>[0];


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
    tools: [],
    tool_invocations: [],
    a2a_agents: [],
    channel_bindings: [],
    channel_signals: [],
    disclosures: [],
    handoffs: [],
    judging: [],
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

      case 'TOOL_REGISTERED': {
        episode.tools.push(p.tool as ToolDescriptor);
        break;
      }
      case 'TOOL_INVOCATION_REQUESTED': {
        episode.tool_invocations.push({
          invocation_id: String(p.invocation_id),
          tool_id: String(p.tool_id),
          seat_id: String(p.seat_id),
          requested_by: event.actor,
          requested_at: event.occurred_at,
          requested_sequence: event.sequence,
          args_hash: String(p.args_hash),
          status: p.awaiting_confirmation ? 'AWAITING_CONFIRMATION' : 'APPROVED',
          denied_reason: null,
          confirmed_by: null,
          confirmed_at: null,
          result_hash: null,
          result_summary: null,
          recorded_at: null,
        });
        break;
      }
      case 'TOOL_INVOCATION_DENIED': {
        // A denial is a first-class record, not an absence. Auditors need to
        // see what was attempted and refused, not infer it from a gap.
        episode.tool_invocations.push({
          invocation_id: String(p.invocation_id),
          tool_id: String(p.tool_id),
          seat_id: String(p.seat_id),
          requested_by: event.actor,
          requested_at: event.occurred_at,
          requested_sequence: event.sequence,
          args_hash: String(p.args_hash ?? ''),
          status: 'DENIED',
          denied_reason: String(p.reason),
          confirmed_by: null,
          confirmed_at: null,
          result_hash: null,
          result_summary: null,
          recorded_at: null,
        });
        break;
      }
      case 'TOOL_INVOCATION_CONFIRMED': {
        const inv = episode.tool_invocations.find(
          (i) => i.invocation_id === String(p.invocation_id),
        );
        if (inv) {
          inv.status = 'APPROVED';
          inv.confirmed_by = event.actor;
          inv.confirmed_at = event.occurred_at;
        }
        break;
      }
      case 'TOOL_RESULT_RECORDED': {
        const inv = episode.tool_invocations.find(
          (i) => i.invocation_id === String(p.invocation_id),
        );
        if (inv) {
          inv.status = 'RECORDED';
          inv.result_hash = String(p.result_hash);
          inv.result_summary = p.result_summary ? String(p.result_summary) : null;
          inv.recorded_at = event.occurred_at;
        }
        break;
      }
      case 'A2A_AGENT_INTAKE': {
        // Intake can only ever produce an observer.
        episode.a2a_agents.push({
          card: p.card as AgentCard,
          role: 'OBSERVER',
          intake_at: event.occurred_at,
          intake_sequence: event.sequence,
          elevated_by: null,
          elevated_at: null,
          seat_id: null,
          demoted_reason: null,
        });
        break;
      }
      case 'A2A_AGENT_ELEVATED': {
        const agent = episode.a2a_agents.find(
          (a) => a.card.agent_id === String(p.agent_id),
        );
        if (agent) {
          agent.role = 'PARTICIPANT';
          agent.elevated_by = event.actor;
          agent.elevated_at = event.occurred_at;
          agent.seat_id = p.seat_id ? String(p.seat_id) : null;
          agent.demoted_reason = null;
        }
        break;
      }
      case 'A2A_AGENT_DEMOTED': {
        const agent = episode.a2a_agents.find(
          (a) => a.card.agent_id === String(p.agent_id),
        );
        if (agent) {
          agent.role = 'OBSERVER';
          agent.seat_id = null;
          agent.demoted_reason = String(p.reason ?? '');
        }
        break;
      }

      case 'CHANNEL_PARTICIPANT_INGRESSED': {
        const identity = p.identity as ChannelIdentity;
        episode.channel_bindings.push({
          identity,
          participant_id: String(p.participant_id),
          first_seen_at: event.occurred_at,
          first_seen_sequence: event.sequence,
          ingress_count: 1,
          connected: true,
          last_disconnect_reason: null,
        });
        break;
      }
      case 'CHANNEL_PARTICIPANT_RECONNECTED': {
        // A reconnect increments a counter on the existing binding. It never
        // creates a second one — that is what stops an episode forking.
        const binding = episode.channel_bindings.find(
          (b) =>
            b.identity.channel === p.channel &&
            b.identity.external_id_hash === p.external_id_hash,
        );
        if (binding) {
          binding.ingress_count += 1;
          binding.connected = true;
          binding.last_disconnect_reason = null;
        }
        break;
      }
      case 'CHANNEL_DISCONNECTED': {
        const binding = episode.channel_bindings.find(
          (b) =>
            b.identity.channel === p.channel &&
            b.identity.external_id_hash === p.external_id_hash,
        );
        if (binding) {
          binding.connected = false;
          binding.last_disconnect_reason = String(p.reason ?? '');
        }
        break;
      }
      case 'CHANNEL_SIGNAL_IMPORTED': {
        episode.channel_signals.push({
          signal_id: String(p.signal_id),
          channel: p.channel as ChannelSignal['channel'],
          participant_id: String(p.participant_id),
          kind: p.kind as ChannelSignal['kind'],
          value: String(p.value ?? ''),
          weight_class: p.weight_class as ChannelSignal['weight_class'],
          imported_at: event.occurred_at,
          imported_sequence: event.sequence,
        });
        break;
      }
      case 'RECORDING_DISCLOSURE_RECORDED': {
        episode.disclosures.push({
          disclosure_id: String(p.disclosure_id),
          participant_id: String(p.participant_id),
          channel: p.channel as DisclosureRecord['channel'],
          disclosure_text: String(p.disclosure_text),
          recording: Boolean(p.recording),
          consent: p.consent as DisclosureRecord['consent'],
          recorded_at: event.occurred_at,
          recorded_sequence: event.sequence,
        });
        break;
      }
      case 'PARTICIPANT_HANDOFF_STARTED': {
        episode.handoffs.push({
          handoff_id: String(p.handoff_id),
          from_participant_id: String(p.from_participant_id),
          to_participant_id: String(p.to_participant_id),
          reason: String(p.reason ?? ''),
          context_from_sequence: Number(p.context_from_sequence),
          handed_off_at: event.occurred_at,
          handed_off_by: event.actor,
          accepted: false,
        });
        break;
      }
      case 'PARTICIPANT_HANDOFF_ACCEPTED': {
        const handoff = episode.handoffs.find(
          (h) => h.handoff_id === String(p.handoff_id),
        );
        if (handoff) handoff.accepted = true;
        break;
      }

      case 'JUDGING_OPENED': {
        episode.judging.push({
          judging_id: String(p.judging_id),
          round_id: String(p.round_id),
          blinded: Boolean(p.blinded),
          status: 'OPEN',
          judge_ids: (p.judge_ids ?? []) as string[],
          candidates: (p.candidates ?? []) as BlindedCandidate[],
          sealed_assignment: p.sealed_assignment as JudgingRoundRecord['sealed_assignment'],
          assignment_commitment: String(p.assignment_commitment),
          opened_at: event.occurred_at,
          opened_sequence: event.sequence,
          opened_by: event.actor,
          closed_at: null,
          revealed_at: null,
          assignments: [],
          ballots: [],
        });
        break;
      }
      case 'BALLOT_CAST': {
        const judging = episode.judging.find((j) => j.judging_id === String(p.judging_id));
        if (judging) {
          judging.ballots.push({
            ballot_id: String(p.ballot_id),
            round_id: judging.round_id,
            judge_id: String(p.judge_id),
            candidate_ref: String(p.candidate_ref),
            factual: Number(p.factual),
            deliberation: Number(p.deliberation),
            entertainment: Number(p.entertainment),
            rationale: String(p.rationale ?? ''),
            cast_at: event.occurred_at,
            cast_sequence: event.sequence,
          });
        }
        break;
      }
      case 'JUDGING_CLOSED': {
        const judging = episode.judging.find((j) => j.judging_id === String(p.judging_id));
        if (judging) {
          judging.status = 'CLOSED';
          judging.closed_at = event.occurred_at;
        }
        break;
      }
      case 'JUDGING_REVEALED': {
        const judging = episode.judging.find((j) => j.judging_id === String(p.judging_id));
        if (judging) {
          judging.status = 'REVEALED';
          judging.revealed_at = event.occurred_at;
          judging.assignments = (p.assignments ?? []) as CandidateAssignment[];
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
  /**
   * Events that must survive a refusal.
   *
   * `execute` discards `pending` when a command is refused, so no half-applied
   * transition can reach the log. But a *denial record* is not a partial
   * transition — it is the audit trail the M10 gate requires ("permission-
   * scoped and auditable"), and dropping it would make refused tool calls
   * invisible. These are kept and appended alongside FAILURE_SURFACED.
   */
  private auditPending: PendingEvent[] = [];
  private readonly commandIndex = new Map<string, EpisodeEvent[]>();
  private readonly commandFingerprints = new Map<string, string>();
  /**
   * Provenance of every tool-scope grant: which actor granted what, to which
   * seat. Needed because a grant's *existence* is not the same as a grant's
   * *authority* — see dangerousGrantIsAuthorized.
   */
  private readonly scopeGrants: Array<{ seatId: string; actorId: string; allowed: string[] }> = [];
  readonly headSequence: number;

  private constructor(events: readonly EpisodeEvent[]) {
    this.episode = materialize(events);
    this.headSequence = events.length;
    for (const event of events) {
      if (event.type === 'SEAT_SCOPE_CHANGED') {
        const payload = event.payload as Record<string, unknown>;
        const toolScope = payload.tool_scope as { allowed?: string[] } | null | undefined;
        if (toolScope?.allowed) {
          this.scopeGrants.push({
            seatId: String(payload.seat_id),
            actorId: event.actor.actor_id,
            allowed: toolScope.allowed,
          });
        }
      }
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
    this.auditPending = [];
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
      // Discard partial work, but keep deliberate audit records.
      this.pending = [...this.auditPending];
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

      case 'OPEN_JUDGING': {
        this.assertAuthorizedModerator(actor);
        const round = this.requireCurrentRound();
        if (this.episode.judging.some((j) => j.round_id === round.round_id)) {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            `round ${round.round_id} already has a judging panel`,
            M07,
          );
        }

        // Candidates come from what each seat actually said this round. A seat
        // with nothing published has nothing to judge.
        const sources = this.episode.turns
          .filter((t) => t.round_id === round.round_id && !t.superseded)
          .reduce<Map<string, string>>((acc, turn) => {
            acc.set(turn.seat_id, turn.text);
            return acc;
          }, new Map());

        if (sources.size < 2) {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            `judging needs at least two candidates, found ${sources.size}`,
            M07,
          );
        }

        // Shuffle. The permutation is generated once here and sealed, so replay
        // reads it rather than regenerating it — a reducer that called an RNG
        // would not be deterministic.
        const entries = [...sources.entries()];
        for (let i = entries.length - 1; i > 0; i -= 1) {
          const j = randomInt(i + 1);
          [entries[i], entries[j]] = [entries[j], entries[i]];
        }

        const candidates: BlindedCandidate[] = [];
        const assignments: CandidateAssignment[] = [];
        entries.forEach(([seatId, text], index) => {
          const ref = candidateLabel(index);
          // Note what is NOT constructed here: no object carrying both the ref
          // and the seat ever enters `candidates`.
          candidates.push({ candidate_ref: ref, text });
          assignments.push({ candidate_ref: ref, seat_id: seatId });
        });

        const { envelope, commitment } = seal(JSON.stringify(assignments));

        this.emit(
          'JUDGING_OPENED',
          actor,
          {
            judging_id: String(
              payload.judging_id ?? `${this.episode.episode_id}-judging-${round.round_id}`,
            ),
            round_id: round.round_id,
            blinded: payload.blinded === false ? false : true,
            judge_ids: (payload.judge_ids ?? []) as string[],
            candidates,
            sealed_assignment: envelope,
            assignment_commitment: commitment,
          },
          cid,
        );
        return;
      }

      case 'CAST_BALLOT': {
        const judging = this.requireJudging(payload.judging_id);
        if (judging.status !== 'OPEN') {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            `judging ${judging.judging_id} is ${judging.status}`,
            M07,
          );
        }
        // A ballot naming a seat would defeat the blind, so it is refused
        // rather than quietly ignored.
        if (payload.seat_id !== undefined) {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            'a ballot must score a candidate_ref, never a seat_id; naming a seat would defeat the blind',
            M07,
          );
        }
        const candidateRef = String(payload.candidate_ref ?? '');
        if (!judging.candidates.some((c) => c.candidate_ref === candidateRef)) {
          throw new ArenaError(
            'NOT_FOUND',
            `unknown candidate ${candidateRef}`,
            M07,
          );
        }
        const judgeId = String(payload.judge_id ?? actor.actor_id);
        if (judging.judge_ids.length > 0 && !judging.judge_ids.includes(judgeId)) {
          throw new ArenaError(
            'NOT_AUTHORIZED',
            `${judgeId} is not on the panel for ${judging.judging_id}`,
            M07,
          );
        }
        if (
          judging.ballots.some(
            (b) => b.judge_id === judgeId && b.candidate_ref === candidateRef,
          )
        ) {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            `${judgeId} already scored ${candidateRef}`,
            M07,
          );
        }
        const score = (name: 'factual' | 'deliberation' | 'entertainment'): number => {
          const value = Number(payload[name]);
          if (!Number.isFinite(value) || value < 0 || value > 10) {
            throw new ArenaError(
              'CONTRACT_VIOLATION',
              `${name} must be a number between 0 and 10`,
              M07,
            );
          }
          return value;
        };

        this.emit(
          'BALLOT_CAST',
          actor,
          {
            ballot_id: String(
              payload.ballot_id ?? `${judging.judging_id}-b${judging.ballots.length + 1}`,
            ),
            judging_id: judging.judging_id,
            judge_id: judgeId,
            candidate_ref: candidateRef,
            factual: score('factual'),
            deliberation: score('deliberation'),
            entertainment: score('entertainment'),
            rationale: String(payload.rationale ?? ''),
          },
          cid,
        );
        return;
      }

      case 'CLOSE_JUDGING': {
        this.assertAuthorizedModerator(actor);
        const judging = this.requireJudging(payload.judging_id);
        if (judging.status !== 'OPEN') {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            `judging ${judging.judging_id} is already ${judging.status}`,
            M07,
          );
        }
        this.emit('JUDGING_CLOSED', actor, { judging_id: judging.judging_id }, cid);
        return;
      }

      case 'REVEAL_JUDGING': {
        this.assertAuthorizedModerator(actor);
        const judging = this.requireJudging(payload.judging_id);
        // Reveal only after close: unblinding while ballots can still be cast
        // would let a judge score with identities in hand.
        if (judging.status === 'OPEN') {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            `cannot reveal ${judging.judging_id} while judging is still OPEN; close it first`,
            M07,
          );
        }
        if (judging.status === 'REVEALED') {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            `judging ${judging.judging_id} is already revealed`,
            M07,
          );
        }
        const assignments = JSON.parse(
          unseal(judging.sealed_assignment as SealedEnvelope, judging.assignment_commitment),
        ) as CandidateAssignment[];
        this.emit(
          'JUDGING_REVEALED',
          actor,
          { judging_id: judging.judging_id, assignments },
          cid,
        );
        return;
      }

      case 'INGRESS_CHANNEL_PARTICIPANT': {
        // M09 gate 1. An adapter asserts an identity; the Arena decides whether
        // that is a new Participant or one it already knows. The adapter never
        // gets to mint a second participant for the same identity.
        const identity = payload.identity as ChannelIdentity | undefined;
        if (!identity?.external_id_hash || !identity.channel) {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            'channel identity with external_id_hash and channel is required',
            M09,
          );
        }
        if (!/^[0-9a-f]{64}$/.test(identity.external_id_hash)) {
          // A raw identifier would sit in the append-only ledger forever.
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            'external_id_hash must be a sha256 hex digest; raw channel identifiers must never enter the Arena',
            M09,
          );
        }

        const existing = this.episode.channel_bindings.find(
          (b) =>
            b.identity.channel === identity.channel &&
            b.identity.external_id_hash === identity.external_id_hash,
        );

        if (existing) {
          // Reconnect. Same participant, no new PARTICIPANT_JOINED identity.
          this.emit(
            'CHANNEL_PARTICIPANT_RECONNECTED',
            actor,
            {
              channel: identity.channel,
              external_id_hash: identity.external_id_hash,
              participant_id: existing.participant_id,
            },
            cid,
          );
          this.emit('PARTICIPANT_JOINED', actor, {
            participant_id: existing.participant_id,
            seat_id: null,
            channel: identity.channel,
          });
          return;
        }

        const participantId = String(
          payload.participant_id ??
            `${this.episode.episode_id}-p-${identity.channel}-${identity.external_id_hash.slice(0, 12)}`,
        );
        this.emit(
          'CHANNEL_PARTICIPANT_INGRESSED',
          actor,
          { identity, participant_id: participantId },
          cid,
        );
        this.emit('PARTICIPANT_JOINED', actor, {
          participant_id: participantId,
          seat_id: payload.seat_id ?? null,
          channel: identity.channel,
        });
        return;
      }

      case 'DISCONNECT_CHANNEL_PARTICIPANT': {
        // M09 gate 3. A disconnect marks presence, and nothing else. The
        // episode, its ledger and the binding all survive, so a reconnect
        // rejoins the same reality rather than starting a second one.
        const binding = this.requireBinding(payload.channel, payload.external_id_hash);
        this.emit(
          'CHANNEL_DISCONNECTED',
          actor,
          {
            channel: binding.identity.channel,
            external_id_hash: binding.identity.external_id_hash,
            participant_id: binding.participant_id,
            reason: String(payload.reason ?? 'disconnected'),
          },
          cid,
        );
        this.emit('PARTICIPANT_LEFT', actor, { participant_id: binding.participant_id });
        return;
      }

      case 'IMPORT_CHANNEL_SIGNAL': {
        // M09 gate 4. Weight is derived from whether the adapter verified the
        // identity, not chosen by the caller — an unverified reaction cannot be
        // imported as a verified human vote however it is labelled.
        const binding = this.requireBinding(payload.channel, payload.external_id_hash);
        const kind = String(payload.kind ?? 'REACTION');
        if (!['REACTION', 'MESSAGE', 'VOTE_LIKE'].includes(kind)) {
          throw new ArenaError('CONTRACT_VIOLATION', `invalid signal kind ${kind}`, M09);
        }
        const weightClass = binding.identity.verified ? 'VERIFIED_HUMAN' : 'EXTERNAL_SIGNAL';
        this.emit(
          'CHANNEL_SIGNAL_IMPORTED',
          actor,
          {
            signal_id: String(
              payload.signal_id ?? `${this.episode.episode_id}-sig-${this.headSequence + 1}`,
            ),
            channel: binding.identity.channel,
            participant_id: binding.participant_id,
            kind,
            value: String(payload.value ?? ''),
            weight_class: weightClass,
          },
          cid,
        );
        return;
      }

      case 'RECORD_DISCLOSURE': {
        // M08 gate 6.
        const text = String(payload.disclosure_text ?? '').trim();
        if (!text) {
          throw new ArenaError('CONTRACT_VIOLATION', 'disclosure_text is required', M08);
        }
        const consent = String(payload.consent ?? 'NOT_ASKED');
        if (!['GRANTED', 'DECLINED', 'NOT_ASKED'].includes(consent)) {
          throw new ArenaError('CONTRACT_VIOLATION', `invalid consent ${consent}`, M08);
        }
        // Recording without granted consent is refused here rather than logged
        // as an after-the-fact regret.
        if (payload.recording === true && consent !== 'GRANTED') {
          throw new ArenaError(
            'CAPABILITY_NOT_GRANTED',
            `cannot record: consent is ${consent}`,
            M08,
          );
        }
        this.emit(
          'RECORDING_DISCLOSURE_RECORDED',
          actor,
          {
            disclosure_id: String(
              payload.disclosure_id ?? `${this.episode.episode_id}-disc-${this.headSequence + 1}`,
            ),
            participant_id: String(payload.participant_id ?? ''),
            channel: String(payload.channel ?? 'web'),
            disclosure_text: text,
            recording: Boolean(payload.recording),
            consent,
          },
          cid,
        );
        return;
      }

      case 'START_PARTICIPANT_HANDOFF': {
        // M08 gate 4, Arena side. Context transfers by reference to the ledger
        // position, so the receiver reads authoritative state rather than being
        // told a summary of it.
        const from = String(payload.from_participant_id ?? '');
        const to = String(payload.to_participant_id ?? '');
        for (const id of [from, to]) {
          if (!this.episode.participants.some((x) => x.participant_id === id)) {
            throw new ArenaError('NOT_FOUND', `unknown participant ${id}`, M08);
          }
        }
        if (from === to) {
          throw new ArenaError('CONTRACT_VIOLATION', 'cannot hand off to self', M08);
        }
        this.emit(
          'PARTICIPANT_HANDOFF_STARTED',
          actor,
          {
            handoff_id: String(
              payload.handoff_id ?? `${this.episode.episode_id}-ho-${this.headSequence + 1}`,
            ),
            from_participant_id: from,
            to_participant_id: to,
            reason: String(payload.reason ?? ''),
            context_from_sequence: this.headSequence,
          },
          cid,
        );
        return;
      }

      case 'ACCEPT_PARTICIPANT_HANDOFF': {
        const handoffId = String(payload.handoff_id ?? '');
        const handoff = this.episode.handoffs.find((h) => h.handoff_id === handoffId);
        if (!handoff) {
          throw new ArenaError('NOT_FOUND', `unknown handoff ${handoffId}`, M08);
        }
        if (handoff.accepted) {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            `handoff ${handoffId} was already accepted`,
            M08,
          );
        }
        this.emit('PARTICIPANT_HANDOFF_ACCEPTED', actor, { handoff_id: handoffId }, cid);
        return;
      }

      case 'REGISTER_TOOL': {
        // Only an authorized moderator may put a tool into the registry, and a
        // dangerous class always carries mandatory confirmation regardless of
        // what the caller asked for.
        this.assertAuthorizedModerator(actor);
        const toolId = String(payload.tool_id ?? '').trim();
        const capabilityClass = String(payload.capability_class ?? '').trim();
        if (!toolId || !capabilityClass) {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            'tool_id and capability_class are required',
            M10,
          );
        }
        if (this.episode.tools.some((t) => t.tool_id === toolId)) {
          throw new ArenaError('CONTRACT_VIOLATION', `tool ${toolId} already registered`, M10);
        }
        const dangerous = isDangerousClass(capabilityClass);
        const tool: ToolDescriptor = {
          tool_id: toolId,
          title: String(payload.title ?? toolId),
          description: String(payload.description ?? ''),
          capability_class: capabilityClass as ToolDescriptor['capability_class'],
          side_effect: (payload.side_effect ?? 'READ_ONLY') as ToolDescriptor['side_effect'],
          // Forced, not requested: a dangerous tool cannot opt out.
          requires_confirmation: dangerous ? true : Boolean(payload.requires_confirmation),
          mcp_server_ref: payload.mcp_server_ref ? String(payload.mcp_server_ref) : null,
          registered_at: this.now(),
          registered_by: actor,
        };
        this.emit('TOOL_REGISTERED', actor, { tool_id: toolId, tool }, cid);
        return;
      }

      case 'REQUEST_TOOL_INVOCATION': {
        this.assertLive();
        const seat = this.requireSeat(payload.seat_id);
        const toolId = String(payload.tool_id ?? '');
        const invocationId = String(
          payload.invocation_id ?? `${this.episode.episode_id}-inv-${this.headSequence + 1}`,
        );
        const argsHash = hashJson(payload.args ?? {});

        // Every refusal below is recorded as a DENIED invocation, so the audit
        // trail shows what was attempted, not merely what succeeded.
        const deny = (code: ErrorCodeName, reason: string): never => {
          this.auditPending.push({
            type: 'TOOL_INVOCATION_DENIED',
            actor,
            payload: {
              invocation_id: invocationId,
              tool_id: toolId,
              seat_id: seat.snapshot.seat_id,
              args_hash: argsHash,
              reason,
            },
            command_id: null,
            supersedes: null,
          });
          throw new ArenaError(code, reason, M10, { tool_id: toolId, invocation_id: invocationId });
        };

        const tool = this.episode.tools.find((t) => t.tool_id === toolId);
        if (!tool) deny('NOT_FOUND', `tool ${toolId} is not registered for this episode`);

        // An A2A agent bound to this seat must have been elevated first.
        const agent = this.episode.a2a_agents.find((a) => a.seat_id === seat.snapshot.seat_id);
        const observerAgent = this.episode.a2a_agents.find(
          (a) => a.card.agent_id === String(payload.agent_id ?? '') && a.role === 'OBSERVER',
        );
        if (observerAgent || (agent && agent.role !== 'PARTICIPANT')) {
          deny(
            'OBSERVER_NOT_ELEVATED',
            'a remote agent is an observer until explicitly elevated and may not invoke tools',
          );
        }

        if (this.episode.kill_switches.tools.includes(toolId)) {
          deny('KILL_SWITCH_ENGAGED', `tool ${toolId} is killed for this episode`);
        }

        // Gate 1: permission-scoped. Absence of a grant is a refusal.
        if (!seat.tool_scope.allowed.includes(toolId)) {
          deny(
            'CAPABILITY_NOT_GRANTED',
            `seat ${seat.snapshot.seat_id} has no grant for tool ${toolId}`,
          );
        }

        // Gate 3: dangerous classes are never available to a generic seat.
        // A scope grant alone is insufficient — the grant must have been made
        // by an authorized moderator, recorded in the ledger.
        if (tool && isDangerousClass(tool.capability_class)) {
          if (!this.dangerousGrantIsAuthorized(seat.snapshot.seat_id, toolId)) {
            deny(
              'DANGEROUS_CAPABILITY_REFUSED',
              `tool ${toolId} is class ${tool.capability_class}; it requires a scope grant issued by an authorized moderator`,
            );
          }
        }

        const needsConfirmation = Boolean(
          tool?.requires_confirmation || seat.tool_scope.confirm_required.includes(toolId),
        );

        this.emit(
          'TOOL_INVOCATION_REQUESTED',
          actor,
          {
            invocation_id: invocationId,
            tool_id: toolId,
            seat_id: seat.snapshot.seat_id,
            args_hash: argsHash,
            awaiting_confirmation: needsConfirmation,
          },
          cid,
        );
        return;
      }

      case 'CONFIRM_TOOL_INVOCATION': {
        this.assertAuthorizedModerator(actor);
        const invocation = this.requireInvocation(payload.invocation_id);
        if (invocation.status !== 'AWAITING_CONFIRMATION') {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            `invocation ${invocation.invocation_id} is ${invocation.status}, not awaiting confirmation`,
            M10,
          );
        }
        this.emit(
          'TOOL_INVOCATION_CONFIRMED',
          actor,
          { invocation_id: invocation.invocation_id, tool_id: invocation.tool_id },
          cid,
        );
        return;
      }

      case 'RECORD_TOOL_RESULT': {
        const invocation = this.requireInvocation(payload.invocation_id);
        if (invocation.status === 'AWAITING_CONFIRMATION') {
          throw new ArenaError(
            'TOOL_CONFIRMATION_REQUIRED',
            `invocation ${invocation.invocation_id} needs moderator confirmation before it may run`,
            M10,
          );
        }
        if (invocation.status !== 'APPROVED') {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            `invocation ${invocation.invocation_id} is ${invocation.status} and cannot record a result`,
            M10,
          );
        }
        this.emit(
          'TOOL_RESULT_RECORDED',
          actor,
          {
            invocation_id: invocation.invocation_id,
            tool_id: invocation.tool_id,
            result_hash: hashJson(payload.result ?? {}),
            result_summary: payload.result_summary ? String(payload.result_summary) : null,
          },
          cid,
        );
        return;
      }

      case 'INTAKE_A2A_AGENT': {
        // Gate 2: intake yields an observer, full stop. There is no payload
        // field that can make this produce a participant.
        const card = payload.card as AgentCard | undefined;
        if (!card || typeof card.agent_id !== 'string' || !card.agent_id) {
          throw new ArenaError('CONTRACT_VIOLATION', 'a2a agent card is required', M10);
        }
        if (this.episode.a2a_agents.some((a) => a.card.agent_id === card.agent_id)) {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            `agent ${card.agent_id} already taken in`,
            M10,
          );
        }
        this.emit('A2A_AGENT_INTAKE', actor, { agent_id: card.agent_id, card }, cid);
        return;
      }

      case 'ELEVATE_A2A_AGENT': {
        this.assertAuthorizedModerator(actor);
        const agentId = String(payload.agent_id ?? '');
        const agent = this.episode.a2a_agents.find((a) => a.card.agent_id === agentId);
        if (!agent) {
          throw new ArenaError('NOT_FOUND', `unknown agent ${agentId}`, M10);
        }
        if (agent.role === 'PARTICIPANT') {
          throw new ArenaError(
            'CONTRACT_VIOLATION',
            `agent ${agentId} is already a participant`,
            M10,
          );
        }
        // Elevation must name the seat the agent will occupy, so its actions
        // are attributable to a seat like every other participant's.
        const seat = this.requireSeat(payload.seat_id);
        this.emit(
          'A2A_AGENT_ELEVATED',
          actor,
          { agent_id: agentId, seat_id: seat.snapshot.seat_id, reason: String(payload.reason ?? '') },
          cid,
        );
        return;
      }

      case 'DEMOTE_A2A_AGENT': {
        this.assertAuthorizedModerator(actor);
        const agentId = String(payload.agent_id ?? '');
        const agent = this.episode.a2a_agents.find((a) => a.card.agent_id === agentId);
        if (!agent) {
          throw new ArenaError('NOT_FOUND', `unknown agent ${agentId}`, M10);
        }
        this.emit(
          'A2A_AGENT_DEMOTED',
          actor,
          { agent_id: agentId, reason: String(payload.reason ?? '') },
          cid,
        );
        return;
      }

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

  private requireJudging(judgingId: unknown): JudgingRoundRecord {
    const id = String(judgingId ?? '');
    const judging = this.episode.judging.find((j) => j.judging_id === id);
    if (!judging) {
      throw new ArenaError('NOT_FOUND', `unknown judging round ${id}`, M07);
    }
    return judging;
  }

  private requireBinding(channel: unknown, externalIdHash: unknown): ChannelBinding {
    const binding = this.episode.channel_bindings.find(
      (b) =>
        b.identity.channel === String(channel) &&
        b.identity.external_id_hash === String(externalIdHash),
    );
    if (!binding) {
      throw new ArenaError(
        'NOT_FOUND',
        `no channel binding for ${String(channel)}:${String(externalIdHash).slice(0, 12)}…`,
        M09,
      );
    }
    return binding;
  }

  private requireInvocation(invocationId: unknown): ToolInvocation {
    const id = String(invocationId ?? '');
    const invocation = this.episode.tool_invocations.find((i) => i.invocation_id === id);
    if (!invocation) {
      throw new ArenaError('NOT_FOUND', `unknown tool invocation ${id}`, M10);
    }
    return invocation;
  }

  /**
   * Whether a dangerous-class grant for this seat came from an authorized
   * moderator.
   *
   * Gate 3's "by default" is the load-bearing phrase: a seat can hold a tool in
   * its scope without that scope having been granted by anyone entitled to
   * grant it — a seat snapshot is written at assignment time by the system. So
   * for dangerous classes we require an explicit SEAT_SCOPE_CHANGED event whose
   * actor was an authorized moderator at the time.
   */
  private dangerousGrantIsAuthorized(seatId: string, toolId: string): boolean {
    return this.scopeGrants.some(
      (grant) =>
        grant.seatId === seatId &&
        grant.allowed.includes(toolId) &&
        this.episode.authorized_moderators.includes(grant.actorId),
    );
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
 * Stable hash of a JSON value, for tool argument and result provenance.
 *
 * Keys are sorted so the hash depends on content rather than serialisation
 * order. Storing the hash rather than the payload keeps the ledger auditable
 * without turning it into a copy of every tool argument — which could itself
 * carry secrets.
 */
export function hashJson(value: unknown): string {
  const stable = (v: unknown): string => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
    if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
    const rec = v as Record<string, unknown>;
    return `{${Object.keys(rec)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(rec[k])}`)
      .join(',')}}`;
  };
  return createHash('sha256').update(stable(value)).digest('hex');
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

