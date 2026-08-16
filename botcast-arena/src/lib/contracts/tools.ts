import { z } from 'zod';
import { Actor, Id, Iso8601, Sequence } from './primitives';

/**
 * M10_PLATFORMULA_TOOL_SKILL_LAYER contracts.
 *
 * Scope note, per the build-integrity directive: these are BotCast's own
 * schemas. Nothing here imports or wraps an MCP SDK, an A2A library, or any
 * other substrate — none is installed. `mcp_server_ref` and `AgentCard` are
 * *our* records describing an external thing; they are not evidence that any
 * external thing is connected.
 */

/**
 * Capability classes that grant real-world reach.
 *
 * Gate 3: "Unrestricted filesystem/shell/payment/broker tools are never exposed
 * to generic seats by default." These four are refused unless an authorized
 * moderator granted the scope AND the invocation is explicitly confirmed.
 */
export const DANGEROUS_CAPABILITY_CLASSES = [
  'filesystem',
  'shell',
  'payment',
  'broker',
] as const;

export const CapabilityClass = z.enum([
  'read_only',
  'network_read',
  'write',
  'filesystem',
  'shell',
  'payment',
  'broker',
]);
export type CapabilityClass = z.infer<typeof CapabilityClass>;

export function isDangerousClass(capabilityClass: string): boolean {
  return (DANGEROUS_CAPABILITY_CLASSES as readonly string[]).includes(capabilityClass);
}

/** Read/write axis, kept separate from the danger axis. */
export const SideEffect = z.enum(['READ_ONLY', 'WRITE', 'EXTERNAL_EFFECT']);
export type SideEffect = z.infer<typeof SideEffect>;

/**
 * A registered tool.
 *
 * `mcp_server_ref` names an external MCP server when one is the source. It is a
 * label recorded in the ledger, not a live connection — connector health is not
 * implemented, and no gate claims it is.
 */
export const ToolDescriptor = z.object({
  tool_id: Id,
  title: z.string().min(1).max(160),
  description: z.string().max(1000).default(''),
  capability_class: CapabilityClass,
  side_effect: SideEffect,
  /** Forced true for dangerous classes by the engine, regardless of input. */
  requires_confirmation: z.boolean().default(false),
  /** Provenance label, e.g. "mcp:filesystem" or "builtin". Never a connection. */
  mcp_server_ref: z.string().max(200).nullable().default(null),
  registered_at: Iso8601,
  registered_by: Actor,
});
export type ToolDescriptor = z.infer<typeof ToolDescriptor>;

export const InvocationStatus = z.enum([
  'REQUESTED',
  'AWAITING_CONFIRMATION',
  'DENIED',
  'APPROVED',
  'RECORDED',
]);
export type InvocationStatus = z.infer<typeof InvocationStatus>;

/**
 * One tool call, from request to result.
 *
 * Gate 1 is "permission-scoped and auditable": every state this record passes
 * through is a ledger event, including denials. Arguments and results are
 * stored as hashes so an auditor can prove what was sent and returned without
 * the ledger becoming a copy of every payload.
 */
export const ToolInvocation = z.object({
  invocation_id: Id,
  tool_id: Id,
  seat_id: Id,
  requested_by: Actor,
  requested_at: Iso8601,
  requested_sequence: Sequence,
  args_hash: z.string(),
  status: InvocationStatus,
  /** Set on DENIED. Always names why, never blank. */
  denied_reason: z.string().nullable().default(null),
  confirmed_by: Actor.nullable().default(null),
  confirmed_at: Iso8601.nullable().default(null),
  result_hash: z.string().nullable().default(null),
  result_summary: z.string().max(2000).nullable().default(null),
  recorded_at: Iso8601.nullable().default(null),
});
export type ToolInvocation = z.infer<typeof ToolInvocation>;

/**
 * A2A agent card.
 *
 * Our own intake record for a remote agent that claims capabilities. Recording
 * a card asserts nothing about reachability — an intake is a claim, and the
 * agent stays an observer until a moderator elevates it.
 */
export const AgentCard = z.object({
  agent_id: Id,
  name: z.string().min(1).max(160),
  /** Where the agent claims to live. Not dialled during intake. */
  url: z.string().max(2048).nullable().default(null),
  version: z.string().max(64).default('unknown'),
  /** Self-declared. Claims, not verified capabilities. */
  declared_capabilities: z.array(z.string()).default([]),
  provided_by: z.string().max(160).default('unknown'),
});
export type AgentCard = z.infer<typeof AgentCard>;

/**
 * Gate 2: "Remote A2A agent begins as observer until explicitly elevated."
 *
 * OBSERVER is the only role intake can produce. Elevation is a separate,
 * authorized command, and demotion returns the agent here.
 */
export const AgentRole = z.enum(['OBSERVER', 'PARTICIPANT']);
export type AgentRole = z.infer<typeof AgentRole>;

export const A2AAgentRecord = z.object({
  card: AgentCard,
  role: AgentRole,
  intake_at: Iso8601,
  intake_sequence: Sequence,
  elevated_by: Actor.nullable().default(null),
  elevated_at: Iso8601.nullable().default(null),
  /** Seat the agent occupies once elevated; observers hold none. */
  seat_id: Id.nullable().default(null),
  demoted_reason: z.string().nullable().default(null),
});
export type A2AAgentRecord = z.infer<typeof A2AAgentRecord>;

/** Actions an observer may never take, enforced in the engine. */
export const OBSERVER_FORBIDDEN_ACTIONS = [
  'REQUEST_TOOL_INVOCATION',
  'GRANT_FLOOR',
  'REQUEST_FLOOR',
  'PUBLISH_TURN',
  'SUBMIT_SEALED_ANSWER',
] as const;
