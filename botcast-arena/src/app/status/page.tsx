import { BUILD_CONTRACT_SHA256, BUILD_CONTRACT_VERSION, MODULE_MATRIX } from '@/lib/contracts';

export const dynamic = 'force-dynamic';

const STATUS_CLASS: Record<string, string> = {
  PASS: 'live',
  IN_PROGRESS: 'warn',
  REVIEW_REQUIRED: 'warn',
  BLOCKED: 'blocked',
  FAIL: 'blocked',
};

export default function StatusPage() {
  return (
    <main>
      <div className="notice">
        <strong>Master review does not pass.</strong> The build contract requires two cloud
        providers, at least one local model, a real phone caller, and a real external channel
        adapter before M14 can clear. None are present in this deployment, so the matrix below
        reports what is actually built rather than what is planned.
      </div>

      <section className="panel">
        <h2>
          Module status matrix · contract {BUILD_CONTRACT_VERSION} ·{' '}
          {BUILD_CONTRACT_SHA256.slice(0, 12)}
        </h2>
        <table>
          <thead>
            <tr>
              <th>Module</th>
              <th>Status</th>
              <th>Artifacts</th>
              <th>Known limitations</th>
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
                </td>
                <td>
                  <span className={`badge ${STATUS_CLASS[module.status] ?? ''}`}>
                    {module.status}
                  </span>
                </td>
                <td className="mono">
                  {module.artifact_refs.length === 0
                    ? '—'
                    : module.artifact_refs.map((ref) => <div key={ref}>{ref}</div>)}
                </td>
                <td>
                  {module.known_limitations.length === 0 ? (
                    <span style={{ color: 'var(--muted)' }}>—</span>
                  ) : (
                    <ul className="limits">
                      {module.known_limitations.map((limitation) => (
                        <li key={limitation}>{limitation}</li>
                      ))}
                    </ul>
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
