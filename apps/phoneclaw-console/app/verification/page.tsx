import { readVerification } from "@/lib/verification";

export default function Verification() {
  const report = readVerification();
  if (!report) {
    return (
      <main>
        <h1>Verification</h1>
        <p><strong>NOT_VERIFIED</strong> — no report artifact in this build.</p>
      </main>
    );
  }
  return (
    <main>
      <h1>Verification</h1>
      <h2>Invariants</h2>
      <table cellPadding={6}>
        <tbody>
          {Object.entries(report.invariants).map(([k, v]) => (
            <tr key={k}>
              <td><code>{k}</code></td>
              <td><strong>{v}</strong></td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>Vercel</h2>
      <p>Build: <strong>{report.vercel.build}</strong></p>
      <p>Preview: {report.vercel.preview_url ?? "NOT_DEPLOYED"}</p>
      <p>Production: {report.vercel.production_url ?? "NOT_PROMOTED"}</p>
      <h2>Runtime telemetry</h2>
      <p><strong>NO_RUNTIME_TELEMETRY</strong> — the console observes no live devices by design.</p>
    </main>
  );
}
