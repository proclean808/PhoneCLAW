import { z } from 'zod';
import { Actor, Id, Iso8601, Sequence } from './primitives';

/**
 * M08 / M09 Arena-side participant ingress.
 *
 * Scope, stated plainly: this is the Arena side of the boundary only. There is
 * no SIP trunk, no LiveKit room, no Discord gateway, and no adapter of any kind
 * in this repository. What is here is the contract an adapter would call, plus
 * the invariants the Arena enforces no matter which adapter calls it.
 *
 * The build contract's rule is what shapes the design: "External platforms are
 * adapters, never alternate realities." So an adapter may assert an identity
 * and deliver events; it may not create a second source of truth, and it cannot
 * cause a participant to fork by reconnecting.
 */

export const ChannelKind = z.enum([
  'web',
  'phone',
  'discord',
  'slack',
  'telegram',
  'whatsapp',
  'x',
  'linkedin',
  'a2a',
]);
export type ChannelKind = z.infer<typeof ChannelKind>;

/**
 * An identity as some external channel knows it.
 *
 * `external_id_hash`, never a raw identifier. A phone caller's number, a
 * Discord snowflake, a handle — all are personal data that would otherwise sit
 * in the append-only ledger forever, readable by anyone with a psql prompt.
 * DEFECT-003 taught that lesson about sealed answers; the same reasoning
 * applies to caller identity, so the raw value never enters the Arena.
 *
 * `display_label` is what a human sees, and is expected to be already
 * redacted by the adapter — "Caller ••4604", not the number.
 */
export const ChannelIdentity = z.object({
  channel: ChannelKind,
  /** SHA-256 of the channel-scoped external identifier. Never the raw value. */
  external_id_hash: z.string().regex(/^[0-9a-f]{64}$/),
  display_label: z.string().min(1).max(120),
  /**
   * Whether the adapter verified this identity (e.g. an authenticated session)
   * or merely received it. Drives vote weighting; never assumed true.
   */
  verified: z.boolean().default(false),
});
export type ChannelIdentity = z.infer<typeof ChannelIdentity>;

/**
 * The canonical mapping: one external identity resolves to exactly one
 * Participant, for the lifetime of the episode.
 *
 * M09 gate 1 is exactly this. Re-ingress of the same identity must return the
 * same participant rather than minting a second one — that is what stops a
 * reconnect from forking the episode.
 */
export const ChannelBinding = z.object({
  identity: ChannelIdentity,
  participant_id: Id,
  first_seen_at: Iso8601,
  first_seen_sequence: Sequence,
  /** Bumped on every re-ingress; a reconnect is a visit, not a new person. */
  ingress_count: z.number().int().positive(),
  connected: z.boolean(),
  last_disconnect_reason: z.string().nullable().default(null),
});
export type ChannelBinding = z.infer<typeof ChannelBinding>;

/**
 * An imported reaction, vote-like signal, or message from a channel.
 *
 * M09 gate 4: these are attributed signals, never verified one-person-one-vote.
 * The type has no field that could promote one — weighting is derived from
 * `identity.verified` at import time and recorded, not chosen by the caller.
 */
export const ChannelSignal = z.object({
  signal_id: Id,
  channel: ChannelKind,
  participant_id: Id,
  kind: z.enum(['REACTION', 'MESSAGE', 'VOTE_LIKE']),
  value: z.string().max(400),
  /** Always EXTERNAL_SIGNAL unless the adapter verified the identity. */
  weight_class: z.enum(['VERIFIED_HUMAN', 'EXTERNAL_SIGNAL']),
  imported_at: Iso8601,
  imported_sequence: Sequence,
});
export type ChannelSignal = z.infer<typeof ChannelSignal>;

/**
 * M08 gate 6: recording and disclosure state is logged.
 *
 * Disclosure is recorded separately from recording so the pair can be audited:
 * a recording that started without a disclosure event before it is visible as
 * an ordering violation in the ledger rather than hidden in a boolean.
 */
export const DisclosureRecord = z.object({
  disclosure_id: Id,
  participant_id: Id,
  channel: ChannelKind,
  /** What the participant was told, verbatim. */
  disclosure_text: z.string().min(1).max(1000),
  recording: z.boolean(),
  consent: z.enum(['GRANTED', 'DECLINED', 'NOT_ASKED']),
  recorded_at: Iso8601,
  recorded_sequence: Sequence,
});
export type DisclosureRecord = z.infer<typeof DisclosureRecord>;

/**
 * Warm transfer between participants.
 *
 * The Arena side of M08 gate 4. It records who handed off to whom and the
 * ledger position the receiver should read from, so context is transferred by
 * reference to authoritative state rather than by re-narrating it.
 *
 * This does not move any media. Without a real call there is no audio to warm-
 * transfer, and the gate stays unproven until there is.
 */
export const HandoffRecord = z.object({
  handoff_id: Id,
  from_participant_id: Id,
  to_participant_id: Id,
  reason: z.string().max(600),
  /** Ledger position marking the context the receiver inherits. */
  context_from_sequence: Sequence,
  handed_off_at: Iso8601,
  handed_off_by: Actor,
  accepted: z.boolean(),
});
export type HandoffRecord = z.infer<typeof HandoffRecord>;

/**
 * Hash a channel-scoped external identifier.
 *
 * Channel-scoped on purpose: the same string in two channels is two different
 * people, so the channel is part of the preimage.
 */
export const CHANNEL_ID_HASH_NOTE =
  'sha256(channel + ":" + external_id); raw identifiers never enter the Arena';
