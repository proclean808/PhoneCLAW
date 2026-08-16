import { NextResponse } from 'next/server';
import {
  BUILD_CONTRACT_SHA256,
  BUILD_CONTRACT_VERSION,
  CommandType,
  ErrorCode,
  EventType,
  ROUND_PHASE_ORDER,
  SEALED_PHASES,
} from '@/lib/contracts';
import { PROVIDER_REGISTRY } from '@/lib/arena/gateway';
import { PERSONA_ROSTER } from '@/lib/arena/personas';

export const dynamic = 'force-dynamic';

/**
 * M01 handoff payload: the taxonomies downstream modules consume.
 *
 * The persona list here is a current-state registry query. It is explicitly not
 * what replay uses — historical reconstruction reads each seat's immutable
 * snapshot instead.
 */
export function GET() {
  return NextResponse.json({
    ok: true,
    module_id: 'M01_CANONICAL_CONTRACTS',
    build_contract_version: BUILD_CONTRACT_VERSION,
    build_contract_sha256: BUILD_CONTRACT_SHA256,
    event_taxonomy: EventType.options,
    command_surface: CommandType.options,
    error_taxonomy: ErrorCode.options,
    round_phase_order: ROUND_PHASE_ORDER,
    sealed_phases: SEALED_PHASES,
    seat_assigned_required_payload: [
      'seat_id',
      'episode_id',
      'persona_id',
      'persona_version',
      'participant_id',
      'provider_id',
      'model_id',
      'model_version',
      'provider_account_ref',
      'memory_scope',
      'tool_scope',
      'channel_presence',
      'voice_profile_ref',
      'visual_identity_ref',
      'capabilities',
      'policy_version',
      'created_at',
    ],
    seat_follow_on_events: [
      'SEAT_REBOUND',
      'SEAT_SCOPE_CHANGED',
      'SEAT_DEACTIVATED',
      'SEAT_REPLACED',
    ],
    forbidden_replay_dependencies: [
      'seed roster',
      'current mutable Seat registry',
      'current provider registry state',
      'current Persona definition when a historical Persona version was recorded',
    ],
    provider_registry: PROVIDER_REGISTRY.map((p) => ({
      provider: p.provider,
      protocol: p.protocol,
      capabilities: p.capabilities,
      credential_env: p.credential_env,
    })),
    personas_current_registry: PERSONA_ROSTER.map((p) => ({
      persona_id: p.persona_id,
      version: p.version,
      display_name: p.display_name,
      team: p.team,
      disclosure_text: p.disclosure_text,
    })),
  });
}
