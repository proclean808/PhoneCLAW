'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function NewEpisodeButton({ disabled = false }: { disabled?: boolean }) {
  const router = useRouter();
  const [title, setTitle] = useState('Opening Night');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setPending(true);
    setError(null);
    try {
      const response = await fetch('/api/episodes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        throw new Error(data?.error?.message ?? `request failed (${response.status})`);
      }
      router.push(`/episode/${data.episode.episode_id}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'failed to create episode');
      setPending(false);
    }
  }

  return (
    <div>
      {error ? <div className="error-bar">{error}</div> : null}
      <div className="controls">
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Episode title"
          disabled={disabled}
          style={{
            flex: 1,
            minWidth: 160,
            background: 'var(--panel-2)',
            border: '1px solid var(--line)',
            borderRadius: 7,
            color: 'var(--text)',
            padding: '7px 10px',
            font: 'inherit',
            fontSize: 13,
          }}
        />
        <button className="primary" onClick={create} disabled={pending || disabled}>
          {pending ? 'Creating…' : 'Create episode'}
        </button>
      </div>
    </div>
  );
}
