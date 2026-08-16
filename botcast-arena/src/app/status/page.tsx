import {
  BUILD_CONTRACT_PATH,
  BUILD_CONTRACT_SHA256,
  BUILD_CONTRACT_VERSION,
  MASTER_REVIEW_BLOCKERS,
  MODULE_MATRIX,
} from '@/lib/contracts';

export const dynamic = 'force-dynamic';

const STATUS_CLASS: Record<string, string> = {
  PASS: 'live',
  IN_PROGRESS: 'warn',
  REVIEW_REQUIRED: 'warn',
  BLOCKED: 'blocked',
  FAIL: 'blocked',
  NOT_STARTED: '',
  DEFERRED: '',
};

export default function StatusPage() {
  const passing = MODULE_MATRIX.filter((m) => m.status === 'PASS').length;

  return (
    <main>
      <div className="notice">
        <strong>Master review does not pass.</strong> {passing} of {MODULE_MATRIX.length}{' '}
        modules are at PASS. Every PASS below cites a named test that runs in CI; gates
        without executable evidence are marked BLOCKED or NOT_STARTED rather than assumed.
        Contract {BUILD_CONTRACT_VERSION} · sha256 {BUILD_CONTRACT_SHA256.slice(0, 16)}… ·
        vendored at <code>{BUILD_CONTRACT_PATH}</code>.
      </div>

      <section className="panel" style={{ marginBottom: 16 }}>
        <h2>Unmet master-review requirements</h2>
        <ul className="limits" style={{ fontSize: 13 }}>
          {MASTER_REVIEW_BLOCKERS.map((blocker) => (
            <li key={blocker}>{blocker}</li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <h2>Module status matrix</h2>
        <table>
          <thead>
            <tr>
              <th>Module</th>
              <th>Status</th>
              <th>Acceptance gates</th>
              <th>Limitations &amp; objections</th>
            </tr>
          </thead>
          <tbody>
            {MODULE_MATRIX.map((module) => (
              <tr key={module.module_id}>
                <td>
                  <div style={{ fontWeight: 600 }}>{module.name}</div>
                  <div className="mono" style={{ color: 'var(--muted)', fontSize: 11 }}>
                    {module.module_id} · v{module.version}
                  </div>
                  {module.artifact_refs.length > 0 ? (
                    <div className="mono" style={{ color: 'var(--muted)', fontSize: 10, marginTop: 4 }}>
                      {module.artifact_refs.map((ref) => (
                        <div key={ref}>{ref}</div>
                      ))}
                    </div>
                  ) : null}
                </td>
                <td>
                  <span className={`badge ${STATUS_CLASS[module.status] ?? ''}`}>
                    {module.status}
                  </span>
                </td>
                <td>
                  {module.acceptance_results.length === 0 ? (
                    <span style={{ color: 'var(--muted)' }}>—</span>
                  ) : (
                    <ul className="limits" style={{ listStyle: 'none', paddingLeft: 0 }}>
                      {module.acceptance_results.map((result) => (
                        <li key={result.gate} style={{ marginBottom: 6 }}>
                          <span className={`badge ${STATUS_CLASS[result.status] ?? ''}`}>
                            {result.status}
                          </span>{' '}
                          <span style={{ color: 'var(--text)' }}>{result.gate}</span>
                          <div className="mono" style={{ fontSize: 10, marginTop: 2 }}>
                            {result.evidence}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
                <td>
                  {module.known_limitations.length === 0 && module.open_objections.length === 0 ? (
                    <span style={{ color: 'var(--muted)' }}>—</span>
                  ) : (
                    <>
                      <ul className="limits">
                        {module.known_limitations.map((limitation) => (
                          <li key={limitation}>{limitation}</li>
                        ))}
                      </ul>
                      {module.open_objections.length > 0 ? (
                        <ul className="limits" style={{ color: 'var(--bad)' }}>
                          {module.open_objections.map((objection) => (
                            <li key={objection}>{objection}</li>
                          ))}
                        </ul>
                      ) : null}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}
