import Link from 'next/link';
import { MODULE_MATRIX } from '@/lib/contracts';
import { providerHealth } from '@/lib/arena/gateway';
import { PERSONA_ROSTER } from '@/lib/arena/personas';
import { NewEpisodeButton } from './new-episode';

export const dynamic = 'force-dynamic';

export default function HomePage() {
  const providers = providerHealth();
  const configured = providers.filter((p) => p.configured);
  const inProgress = MODULE_MATRIX.filter((m) => m.status === 'IN_PROGRESS').length;

  return (
    <main>
      <div className="notice">
        <strong>Deployment posture.</strong> No model provider credentials are configured
        {configured.length === 0 ? '' : ` beyond ${configured.map((p) => p.provider).join(', ')}`}
        , so every model seat starts <code>BLOCKED</code> and no turn can be generated. That is
        the contract-correct behavior — the gateway fails closed rather than substituting a
        provider. Floor control, the phase machine, sealed answers and the append-only ledger
        all run without providers, and are exercisable below.
      </div>

      <div className="grid">
        <section className="panel">
          <h2>Open an episode</h2>
          <p style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.6, marginTop: 0 }}>
            Creates an authoritative episode seeded with the roster below plus a human
            moderator seat, then hands you the floor-control console.
          </p>
          <NewEpisodeButton />
        </section>

        <section className="panel">
          <h2>Roster · M05</h2>
          {PERSONA_ROSTER.map((persona) => (
            <div className="seat" key={persona.persona_id}>
              <span
                className="dot"
                style={{ background: persona.identity_refs.accent_color ?? undefined }}
              />
              <div>
                <div className="seat-name">{persona.display_name}</div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>{persona.tagline}</div>
              </div>
              <span className="seat-meta">{persona.team}</span>
            </div>
          ))}
          <p style={{ fontSize: 12, color: 'var(--muted)', margin: '10px 0 0', lineHeight: 1.5 }}>
            No persona names a model or provider. Rebinding a persona to a different vendor
            touches only its seat.
          </p>
        </section>

        <section className="panel">
          <h2>Provider health · M04</h2>
          {providers.map((p) => (
            <div className="seat" key={p.provider}>
              <span className={`dot ${p.configured ? 'ready' : 'blocked'}`} />
              <span className="seat-name">{p.provider}</span>
              <span className="seat-meta">{p.status}</span>
            </div>
          ))}
        </section>

        <section className="panel">
          <h2>Build state · M14</h2>
          <p style={{ fontSize: 13, lineHeight: 1.6, marginTop: 0 }}>
            Master review does <strong>not</strong> pass. {inProgress} of 14 modules are in
            progress; the rest need credentials, a phone trunk, or a channel token that this
            deployment does not have.
          </p>
          <Link href="/status">See the full module status matrix →</Link>
        </section>
      </div>
    </main>
  );
}
