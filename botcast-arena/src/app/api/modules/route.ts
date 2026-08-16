import { NextResponse } from 'next/server';
import {
  BUILD_CONTRACT_PATH,
  BUILD_CONTRACT_SHA256,
  BUILD_CONTRACT_VERSION,
  MASTER_REVIEW_BLOCKERS,
  MODULE_MATRIX,
} from '@/lib/contracts';

export const dynamic = 'force-dynamic';

/** M14 module status matrix, served as the machine-readable handoff artifact. */
export function GET() {
  const gates = MODULE_MATRIX.flatMap((m) => m.acceptance_results);
  return NextResponse.json({
    ok: true,
    build_contract_version: BUILD_CONTRACT_VERSION,
    build_contract_sha256: BUILD_CONTRACT_SHA256,
    build_contract_path: BUILD_CONTRACT_PATH,
    master_review_passed: false,
    master_review_blockers: MASTER_REVIEW_BLOCKERS,
    gate_summary: {
      total: gates.length,
      pass: gates.filter((g) => g.status === 'PASS').length,
      blocked: gates.filter((g) => g.status === 'BLOCKED').length,
      not_started: gates.filter((g) => g.status === 'NOT_STARTED').length,
      fail: gates.filter((g) => g.status === 'FAIL').length,
    },
    open_objections: MODULE_MATRIX.flatMap((m) =>
      m.open_objections.map((objection) => ({ module_id: m.module_id, objection })),
    ),
    modules: MODULE_MATRIX,
  });
}
