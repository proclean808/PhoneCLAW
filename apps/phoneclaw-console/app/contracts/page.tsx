import { readSchemas } from "@/lib/verification";

export default function Contracts() {
  const schemas = readSchemas();
  return (
    <main>
      <h1>Contracts</h1>
      <p>Sanitized JSON Schema inspection. Read-only.</p>
      {schemas.length === 0 && <p><strong>NOT_VERIFIED</strong> — no schema artifacts in this build.</p>}
      {schemas.map((s) => (
        <section key={s.name}>
          <h2><code>{s.name}</code></h2>
          <pre style={{ overflowX: "auto", background: "#1113", padding: "1rem" }}>{s.body}</pre>
        </section>
      ))}
    </main>
  );
}
