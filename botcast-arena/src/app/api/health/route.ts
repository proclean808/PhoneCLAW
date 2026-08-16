import { NextResponse } from 'next/server';
import { BUILD_CONTRACT_VERSION, MODULE_MATRIX } from '@/lib/contracts';
import { providerHealth } from '@/lib/arena/gateway';
import { describeStore, isDeployedEnvironment } from '@/lib/arena/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * M12 health.
 *
 * Reports DEGRADED when no provider is configured and UNAVAILABLE when there is
 * no durable store. Describing a system that cannot persist an episode as
 * healthy would be exactly the inferred success the principles forbid.
 */
export function GET() {
  const providers = providerHealth();
  const configured = providers.filter((p) => p.configured);
  const store = describeStore();

  const status = !store.configured
    ? 'UNAVAILABLE_NO_DURABLE_STORE'
    : configured.length === 0
      ? 'DEGRADED_NO_PROVIDERS'
      : 'OPERATIONAL';

  return NextResponse.json(
    {
      ok: store.configured,
      service: 'botcast-arena',
      build_contract_version: BUILD_CONTRACT_VERSION,
      status,
      deployed_environment: isDeployedEnvironment(),
      persistence: {
        ...store,
        note: store.configured
          ? `Authoritative episode state is the ${store.kind} event log.`
          : 'No durable store configured. The Arena refuses to serve episodes rather than hold state in volatile memory.',
      },
      providers,
      providers_configured: configured.length,
      blocked_modules: MODULE_MATRIX.filter(
        (m) => m.status === 'BLOCKED' || m.status === 'FAIL',
      ).map((m) => m.module_id),
      checked_at: new Date().toISOString(),
    },
    { status: store.configured ? 200 : 503 },
  );
}
