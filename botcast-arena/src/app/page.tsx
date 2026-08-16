import Link from 'next/link';
import { MODULE_MATRIX } from '@/lib/contracts';
import { providerHealth } from '@/lib/arena/gateway';
import { PERSONA_ROSTER } from '@/lib/arena/personas';
import { describeStore } from '@/lib/arena/store';
import { NewEpisodeButton } from './new-episode';

export const dynamic = 'force-dynamic';

export default function HomePage() {
  const providers = providerHealth();
  const configured = providers.filter((p) => p.configured);
  const store = describeStore();
  const passing = MODULE_MATRIX.filter((m) => m.status === 'PASS').length;

  return (
    <main>
      {!store.configured ? (
        <div className="error-bar" style={{ fontFamily: 'inherit', fontSize: 13 }}>
          <strong>No durable store configured.</strong> {store.reason} The Arena refuses to
          serve episodes rather than hold authoritative state in volatile memory.
        </div>
      ) : null}

      <div className="notice">
        <strong>Deployment posture.</strong> Authoritative episode state is a
        {store.configured ? ` ${store.kind}` : 'n unconfigured'} event log
        {store.configured && !store.production_approved
          ? ' (local development adapter — not valid for a deployed environment)'
          : ''}
        . {configured.length === 0
          ? 'No model provider credentials are configured, so every model seat starts BLOCKED and no turn can be generated — the gateway fails closed rather than substituting a provider.'
          : `Configured providers: ${configured.map((p) => p.provider).join(', ')}.`}{' '}
        Floor control, the phase machine, sealed answers, the correction-approval chain and
        replay all run without providers.
      </div>

      <div className="grid">
        <section className="panel">
          <h2>Open an episode</h2>
          <p style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.6, marginTop: 0 }}>
            Creates an authoritative episode seeded with the roster below plus a human
            moderator seat, then hands you the floor-control console.
          </p>
          <NewEpisodeButton disabled={!store.configured} />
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
            No persona names a model or provider. Rebinding a persona to another vendor
            emits a new event and never edits its seat’s original snapshot.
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
          <p style={{ fontSize: 12, color: 'var(--muted)', margin: '10px 0 0', lineHeight: 1.5 }}>
            No successful provider completion has been observed in this build. The call path
            is implemented and unit-tested against a stubbed transport.
          </p>
        </section>

        <section className="panel">
          <h2>Build state · M14</h2>
          <p style={{ fontSize: 13, lineHeight: 1.6, marginTop: 0 }}>
            Master review does <strong>not</strong> pass. {passing} of {MODULE_MATRIX.length}{' '}
            modules are at PASS; each cites a named test. The rest need credentials, a phone
            trunk, or a channel token that this deployment does not have.
          </p>
          <Link href="/status">See the full module status matrix →</Link>
        </section>
      </div>
    </main>
  );
}
