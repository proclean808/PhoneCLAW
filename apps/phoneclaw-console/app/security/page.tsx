export default function Security() {
  const prohibited = [
    "Authoritative ledger on the web surface",
    "Remote job controls",
    "Capability approval",
    "Android command execution",
    "Termux bridge",
    "Device secrets or provider credentials",
    "Raw private audit payloads",
    "Fabricated node status or simulated online devices",
  ];
  return (
    <main>
      <h1>D0 security invariants</h1>
      <h2>Read-only by construction</h2>
      <ul>
        <li>ShellIntent is sealed in :core — the UI module cannot add an execution intent.</li>
        <li>EventLedger exposes no write method, so the binder cannot append events.</li>
        <li>Preview fixtures live in the debug source set and are absent from release.</li>
        <li>No INTERNET permission is declared.</li>
        <li>Unknown enums and incompatible schema majors fail closed.</li>
      </ul>
      <h2>Prohibited on this companion</h2>
      <ul>{prohibited.map((p) => <li key={p}>{p}</li>)}</ul>
      <p><strong>NOT_CONNECTED</strong> — this site observes no devices.</p>
    </main>
  );
}
