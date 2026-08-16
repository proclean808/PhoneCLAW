import { NextResponse } from 'next/server';
import { BUILD_CONTRACT_VERSION, MODULE_MATRIX } from '@/lib/contracts';
import { providerHealth } from '@/lib/arena/gateway';
import { listEngines } from '@/lib/arena/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * M12 health endpoint.
 *
 * `status` is degraded whenever no provider is configured. Reporting "healthy"
 * for a system that cannot run a model turn would be exactly the inferred
 * success the architecture principles forbid.
 */
export function GET() {
  const providers = providerHealth();
  const configured = providers.filter((p) => p.configured);
  const blockedModules = MODULE_MATRIX.filter(
    (m) => m.status === 'BLOCKED' || m.status === 'FAIL',
  ).map((m) => m.module_id);

  return NextResponse.json({
    ok: true,
    service: 'botcast-arena',
    build_contract_version: BUILD_CONTRACT_VERSION,
    status: configured.length > 0 ? 'OPERATIONAL' : 'DEGRADED_NO_PROVIDERS',
    providers,
    providers_configured: configured.length,
    blocked_modules: blockedModules,
    episodes_in_memory: listEngines().length,
    persistence: {
      kind: 'IN_PROCESS_MEMORY',
      durable: false,
      note: 'Episode state does not survive instance recycling. Postgres required before the M02 durability gate can pass.',
    },
    checked_at: new Date().toISOString(),
  });
}
