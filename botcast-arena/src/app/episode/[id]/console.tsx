'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ROUND_PHASE_ORDER } from '@/lib/contracts';
import type { Episode, EpisodeEvent } from '@/lib/contracts';

const MODERATOR = {
  actor_id: 'moderator-1',
  kind: 'MODERATOR' as const,
  display_name: 'Moderator',
};

/**
 * M03 arena console.
 *
 * Every button issues a command to M02 and then re-reads authoritative state.
 * The client never advances its own view optimistically — the UI gate requires
 * it to reflect server floor state rather than local guesswork.
 */
export function ArenaConsole({ episodeId }: { episodeId: string }) {
  const [episode, setEpisode] = useState<Episode | null>(null);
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
      setEpisode(stateData.episode);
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

  if (missing) {
    return (
      <main>
        <div className="notice">
          <strong>Episode not found.</strong> No event stream exists for this id in the
          configured store. <a href="/">Create a new episode →</a>
        </div>
      </main>
    );
  }

  if (!episode) {
    return (
      <main>
        <p style={{ color: 'var(--muted)' }}>Loading episode…</p>
      </main>
    );
  }

  const round = episode.rounds.find((r) => r.round_id === episode.current_round_id);
  const floorSeat = episode.floor?.seat_id;
  const pendingCorrections = episode.corrections.filter((c) => c.status === 'PROPOSED');
  const supersededSequences = new Set(
    episode.corrections.filter((c) => c.status === 'APPROVED').map((c) => c.target_sequence),
  );
  const lastTurn = episode.turns.at(-1);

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
            const speaking = floorSeat === seat.snapshot.seat_id;
            return (
              <div
                key={seat.snapshot.seat_id}
                className={`seat ${speaking ? 'speaking' : ''}`}
                style={{ opacity: seat.active ? 1 : 0.5 }}
              >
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
                <div style={{ minWidth: 0 }}>
                  <div className="seat-name">{seat.snapshot.display_name}</div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {speaking
                      ? `holds the floor · ${episode.floor?.purpose}`
                      : (seat.blocked_reason ?? seat.status.toLowerCase())}
                  </div>
                  <div className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                    {seat.provider_id}/{seat.model_id}
                    {seat.binding_history.length > 1
                      ? ` · rebound ${seat.binding_history.length - 1}×`
                      : ''}
                  </div>
                </div>
                <div className="seat-meta">
                  <button
                    onClick={() => void send('GRANT_FLOOR', { seat_id: seat.snapshot.seat_id })}
                    disabled={!seat.active || seat.status === 'BLOCKED' || episode.status !== 'LIVE'}
                  >
                    Grant floor
                  </button>
                </div>
              </div>
            );
          })}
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
              onClick={() => void send('OPEN_ROUND', { topic: 'Opening question' })}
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
                  seat_id: floorSeat,
                  text: 'Moderator statement from the console.',
                })
              }
              disabled={!floorSeat}
            >
              Publish turn
            </button>
            <button onClick={() => void send('CLOSE_ROUND')} disabled={!round}>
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
              <h2 style={{ marginTop: 16 }}>
                Round {round.index + 1} · {round.topic}
              </h2>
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
                Phases only advance forward. Publishing during INTAKE, EVIDENCE_RETRIEVAL or
                SEALED_ANSWERS returns <code>SEALED_ROUND_VIOLATION</code>.
              </p>
            </>
          ) : (
            <p style={{ fontSize: 13, color: 'var(--muted)' }}>No open round.</p>
          )}
        </section>

        <section className="panel">
          <h2>Corrections · M06 authority chain</h2>
          <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: 0, lineHeight: 1.5 }}>
            A proposal changes nothing. Only an authorized moderator’s approval supersedes
            the target, and the original event is never edited.
          </p>
          <button
            onClick={() =>
              void send('PROPOSE_CORRECTION', {
                correction_id: `corr-${Date.now()}`,
                target_sequence: lastTurn?.sequence,
                note: 'Proposed from the console.',
              })
            }
            disabled={!lastTurn}
          >
            Propose correction on last turn
          </button>

          {episode.corrections.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--muted)' }}>No corrections raised.</p>
          ) : (
            <div style={{ marginTop: 12 }}>
              {episode.corrections.map((correction) => (
                <div className="seat" key={correction.correction_id}>
                  <span
                    className={`dot ${
                      correction.status === 'APPROVED'
                        ? 'ready'
                        : correction.status === 'REJECTED'
                          ? 'blocked'
                          : ''
                    }`}
                  />
                  <div style={{ minWidth: 0 }}>
                    <div className="seat-name">
                      seq {correction.target_sequence} · {correction.status}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--muted)' }}>{correction.note}</div>
                  </div>
                  {correction.status === 'PROPOSED' ? (
                    <div className="seat-meta" style={{ display: 'flex', gap: 6 }}>
                      <button
                        onClick={() =>
                          void send('APPROVE_CORRECTION', {
                            correction_id: correction.correction_id,
                          })
                        }
                      >
                        Approve
                      </button>
                      <button
                        onClick={() =>
                          void send('REJECT_CORRECTION', {
                            correction_id: correction.correction_id,
                          })
                        }
                      >
                        Reject
                      </button>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
          {pendingCorrections.length > 0 ? (
            <p style={{ fontSize: 12, color: 'var(--warn)' }}>
              {pendingCorrections.length} awaiting moderator decision.
            </p>
          ) : null}
        </section>

        <section className="panel" style={{ gridColumn: '1 / -1' }}>
          <h2>Append-only ledger · M06 ({events.length} events)</h2>
          <div className="ledger">
            {events.map((event) => (
              <div
                key={event.event_id}
                className={`ledger-row ${
                  supersededSequences.has(event.sequence) ? 'superseded' : ''
                } ${event.type === 'FAILURE_SURFACED' ? 'failure' : ''}`}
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

/** Compact one-line payload rendering. Sealed text is already redacted server-side. */
function summarize(event: EpisodeEvent): string {
  const payload = event.payload as Record<string, unknown>;
  return Object.keys(payload)
    .filter((key) => key !== '__cmd_fingerprint')
    .map((key) => {
      const value = payload[key];
      const rendered =
        typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
      return `${key}=${rendered.length > 70 ? `${rendered.slice(0, 70)}…` : rendered}`;
    })
    .join(' ');
}
