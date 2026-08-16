import { NextResponse } from 'next/server';
import { ArenaError } from '@/lib/contracts';

/**
 * Every API failure returns the fail-closed error contract, so a caller can
 * never read a refusal as a success.
 */
export function respondToError(error: unknown): NextResponse {
  if (error instanceof ArenaError) {
    return NextResponse.json(
      { ok: false, error: error.toContract() },
      { status: error.httpStatus },
    );
  }
  const message = error instanceof Error ? error.message : 'unexpected failure';
  return NextResponse.json(
    {
      ok: false,
      error: {
        code: 'CONTRACT_VIOLATION',
        message,
        module_id: 'M12_DEPLOYMENT_OBSERVABILITY',
        fail_closed: true,
      },
    },
    { status: 500 },
  );
}
