'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ROUND_PHASE_ORDER } from '@/lib/contracts';
import type { Episode, EpisodeEvent, PersonaPack } from '@/lib/contracts';

const MODERATOR = {
  actor_id: 'moderator-1',
  kind: 'MODERATOR' as const,
  display_name: 'Moderator',
};

interface Snapshot {
  episode: Episode;
  personas: PersonaPack[];
}

/**
 * M03 arena console.
 *
 * Every button issues a command to M02 and then re-reads authoritative state.
 * The client never advances its own view optimistically — the UI gate requires
 * that it reflect server floor state rather than local guesswork.
 */
export function ArenaConsole({ episodeId }: { episodeId: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [events, setEvents] = useState<EpisodeEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const commandSeq = useRef(0);

  const refresh = useCallback(async () => {
    const [stateResponse, eventsResponse] = await Promise.all([
      fetch(`/api/episodes/${episodeId}`, { cache: 'no-store' }),
      fetch(`/api/episodes/${episodeId}/events?since=0`, { cache: 'no-store' }),
    ]);
    if (stateResponse.status === 404) {
      setMissing(true);
      return;
    }
    const stateData = await stateResponse.json();
    const eventData = await eventsResponse.json();
    if (stateData.ok) {
      setSnapshot({ episode: stateData.episode, personas: stateData.personas });
      setMissing(false);
    }
    if (eventData.ok) setEvents(eventData.events);
  }, [episodeId]);

  useEffect(() => {
    void refresh();
    // Polling stands in for the websocket transport M03 still owes.
    const timer = setInterval(() => void refresh(), 3000);
    return () => clearInterval(timer);
  }, [refresh]);

  const send = useCallback(
    async (type: string, payload: Record<string, unknown> = {}) => {
      setError(null);
      commandSeq.current += 1;
      const response = await fetch(`/api/episodes/${episodeId}/commands`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          command_id: `ui-${Date.now()}-${commandSeq.current}`,
          type,
          actor: MODERATOR,
          payload,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        // Refusals are surfaced verbatim, including the module that refused.
        setError(`${data?.error?.code ?? response.status}: ${data?.error?.message ?? 'failed'}`);
      }
      await refresh();
    },
    [episodeId, refresh],
  );

  const personaBySeat = useMemo(() => {
    const map = new Map<string, PersonaPack>();
    if (!snapshot) return map;
    for (const seat of snapshot.episode.seats) {
      const persona = snapshot.personas.find((p) => p.persona_id === seat.persona_id);
      if (persona) map.set(seat.seat_id, persona);
    }
    return map;
  }, [snapshot]);

  if (missing) {
    return (
      <main>
        <div className="notice">
          <strong>Episode not found in this instance.</strong> Episode state is held in process
          memory, so a serverless cold start or a different instance loses it. This is the known
          M02 durability limitation, not a transient error — it resolves only when a
          Postgres-backed store is wired in. <a href="/">Create a new episode →</a>
        </div>
      </main>
    );
  }

  if (!snapshot) {
    return (
      <main>
        <p style={{ color: 'var(--muted)' }}>Loading episode…</p>
      </main>
    );
  }

  const { episode } = snapshot;
  const round = episode.rounds.find((r) => r.round_id === episode.current_round_id);
  const floorSeat = episode.floor?.seat_id;
  const superseded = new Set(
    events.filter((e) => e.supersedes !== undefined).map((e) => e.supersedes as number),
  );

  return (
    <main>
      <div className="masthead" style={{ borderBottom: 'none', marginBottom: 12 }}>
        <h1 style={{ fontSize: 18 }}>{episode.title}</h1>
        <span className={`badge ${episode.status === 'LIVE' ? 'live' : ''}`}>
          {episode.status}
        </span>
        <span className="badge">{episode.series}</span>
        <span className="badge">seq {episode.derived_from_sequence}</span>
      </div>

      {error ? <div className="error-bar">{error}</div> : null}

      <div className="grid">
        <section className="panel">
          <h2>Seats · floor state from M02</h2>
          {episode.seats.map((seat) => {
            const persona = personaBySeat.get(seat.seat_id);
            const speaking = floorSeat === seat.seat_id;
            return (
              <div key={seat.seat_id} className={`seat ${speaking ? 'speaking' : ''}`}>
                <span
                  className={`dot ${
                    speaking
                      ? 'speaking'
                      : seat.status === 'READY'
                        ? 'ready'
                        : seat.status === 'BLOCKED'
                          ? 'blocked'
                          : ''
                  }`}
                />
                <div>
                  <div className="seat-name">
                    {persona?.display_name ?? seat.participant_kind}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {speaking
                      ? `holds the floor · ${episode.floor?.purpose}`
                      : (seat.blocked_reason ?? seat.status.toLowerCase())}
                  </div>
                </div>
                <div className="seat-meta">
                  <button
                    onClick={() => void send('GRANT_FLOOR', { seat_id: seat.seat_id })}
                    disabled={seat.status === 'BLOCKED' || episode.status !== 'LIVE'}
                  >
                    Grant floor
                  </button>
                </div>
              </div>
            );
          })}
          <p style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.5 }}>
            Granting the floor while another seat holds it returns
            <code> FLOOR_ALREADY_HELD</code>. Only the lease holder may publish a turn.
          </p>
        </section>

        <section className="panel">
          <h2>Control · M02 commands</h2>
          <div className="controls" style={{ marginBottom: 12 }}>
            <button
              className="primary"
              onClick={() => void send('START_EPISODE')}
              disabled={episode.status !== 'DRAFT'}
            >
              Start episode
            </button>
            <button
              onClick={() =>
                void send('OPEN_ROUND', { topic: 'Opening question' })
              }
              disabled={episode.status !== 'LIVE' || Boolean(round)}
            >
              Open round
            </button>
            <button onClick={() => void send('ADVANCE_PHASE')} disabled={!round}>
              Advance phase
            </button>
            <button
              onClick={() => void send('REVOKE_FLOOR', { reason: 'HUMAN_BARGE_IN' })}
              disabled={!episode.floor}
            >
              Human barge-in
            </button>
            <button onClick={() => void send('YIELD_FLOOR')} disabled={!episode.floor}>
              Yield floor
            </button>
            <button
              onClick={() =>
                void send('PUBLISH_TURN', {
                  seat_id: floorSeat ?? episode.seats[0]?.seat_id,
                  text: 'Moderator statement from the console.',
                })
              }
              disabled={!floorSeat}
            >
              Publish turn
            </button>
            <button
              onClick={() => void send('CLOSE_ROUND')}
              disabled={!round}
            >
              Close round
            </button>
            <button
              onClick={() => void send('CONCLUDE_EPISODE')}
              disabled={episode.status !== 'LIVE' && episode.status !== 'PAUSED'}
            >
              Conclude
            </button>
          </div>

          {round ? (
            <>
              <h2 style={{ marginTop: 16 }}>Round {round.index + 1} · {round.topic}</h2>
              <div className="phase-track">
                {ROUND_PHASE_ORDER.map((phase, index) => {
                  const current = ROUND_PHASE_ORDER.indexOf(round.phase);
                  return (
                    <span
                      key={phase}
                      className={index === current ? 'now' : index < current ? 'done' : ''}
                    >
                      {phase}
                    </span>
                  );
                })}
              </div>
              <p style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.5 }}>
                Phases only advance forward. Publishing a public turn during INTAKE,
                EVIDENCE_RETRIEVAL or SEALED_ANSWERS returns
                <code> SEALED_ROUND_VIOLATION</code>.
              </p>
            </>
          ) : (
            <p style={{ fontSize: 13, color: 'var(--muted)' }}>No open round.</p>
          )}
        </section>

        <section className="panel" style={{ gridColumn: '1 / -1' }}>
          <h2>Append-only ledger · M06 ({events.length} events)</h2>
          <div className="ledger">
            {events.map((event) => (
              <div
                key={event.event_id}
                className={`ledger-row ${superseded.has(event.sequence) ? 'superseded' : ''} ${
                  event.type === 'FAILURE_SURFACED' ? 'failure' : ''
                }`}
              >
                <span className="seq">{event.sequence}</span>
                <span>
                  <span className="type">{event.type}</span>{' '}
                  <span className="payload">{summarize(event)}</span>
                </span>
              </div>
            ))}
          </div>
          <p style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 0 }}>
            Refused commands append <code>FAILURE_SURFACED</code> rather than vanishing.{' '}
            <a href={`/api/episodes/${episodeId}/replay`}>Export replay →</a>
          </p>
        </section>
      </div>
    </main>
  );
}

/** Compact one-line payload rendering; sealed answer text is never included. */
function summarize(event: EpisodeEvent): string {
  const payload = event.payload as Record<string, unknown>;
  const keys = Object.keys(payload);
  if (keys.length === 0) return '';
  return keys
    .map((key) => {
      const value = payload[key];
      const rendered =
        typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
      return `${key}=${rendered.length > 80 ? `${rendered.slice(0, 80)}…` : rendered}`;
    })
    .join(' ');
}
