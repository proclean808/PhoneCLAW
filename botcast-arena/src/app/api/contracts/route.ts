import { NextResponse } from 'next/server';
import {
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
 * M01 handoff payload: the event taxonomy, command surface and error taxonomy
 * downstream modules are expected to consume.
 */
export function GET() {
  return NextResponse.json({
    ok: true,
    module_id: 'M01_CANONICAL_CONTRACTS',
    event_taxonomy: EventType.options,
    command_surface: CommandType.options,
    error_taxonomy: ErrorCode.options,
    round_phase_order: ROUND_PHASE_ORDER,
    sealed_phases: SEALED_PHASES,
    provider_registry: PROVIDER_REGISTRY.map((p) => ({
      provider: p.provider,
      capabilities: p.capabilities,
      credential_env: p.credential_env,
    })),
    personas: PERSONA_ROSTER.map((p) => ({
      persona_id: p.persona_id,
      version: p.version,
      display_name: p.display_name,
      team: p.team,
      disclosure_text: p.disclosure_text,
    })),
  });
}
