import { NextResponse } from 'next/server';
import { BUILD_CONTRACT_SHA256, BUILD_CONTRACT_VERSION, MODULE_MATRIX } from '@/lib/contracts';

export const dynamic = 'force-dynamic';

/** M14 module status matrix, served as the machine-readable handoff artifact. */
export function GET() {
  return NextResponse.json({
    ok: true,
    build_contract_version: BUILD_CONTRACT_VERSION,
    build_contract_sha256: BUILD_CONTRACT_SHA256,
    master_review_passed: false,
    master_review_blockers: [
      'No cloud provider credentials configured (needs at least two).',
      'No local model endpoint registered.',
      'No realtime media substrate — no phone caller can join.',
      'No external channel adapter connected.',
      'Episode state is not durable across instances.',
    ],
    modules: MODULE_MATRIX,
  });
}
