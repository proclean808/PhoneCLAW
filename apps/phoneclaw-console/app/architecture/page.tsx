export default function Architecture() {
  return (
    <main>
      <h1>Architecture</h1>
      <pre style={{ overflowX: "auto" }}>{`SQLite event ledger    authoritative persisted state
  -> Ledger projection   deterministic read model
  -> ControlPlaneService local projection mediator
  -> DexShellViewModel   lifecycle-aware state holder
  -> Jetpack Compose     disposable presentation
  -> Vercel companion    documentation only (this site)`}</pre>
      <p>
        No UI component, Vercel function, browser client, preview fixture, Binder client or
        Activity lifecycle callback may become an authoritative state source.
      </p>
      <p>
        This site is outside the authority hierarchy entirely. Layout previews shown here are
        <strong> non-authoritative browser approximations</strong>, not the Android shell.
      </p>
    </main>
  );
}
