import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Actor, Command, SeatSnapshot } from '../src/lib/contracts';
import { FileEventStore, setStoreForTesting } from '../src/lib/arena/store';
import { createEpisode, executeCommand, loadEpisode } from '../src/lib/arena/service';

export const MOD: Actor = {
  actor_id: 'moderator-1',
  kind: 'MODERATOR',
  display_name: 'Moderator',
};

export const OUTSIDER: Actor = {
  actor_id: 'random-actor',
  kind: 'HUMAN',
  display_name: 'Someone Else',
};

let n = 0;
export function nextId(prefix = 'cmd'): string {
  n += 1;
  return `${prefix}-${n}-${Math.random().toString(36).slice(2, 8)}`;
}

const tempDirs: string[] = [];
let activeDir: string | null = null;

/** Directory backing the current test store, for on-disk leak sweeps. */
export function currentStoreDir(): string {
  if (!activeDir) throw new Error('no temp store active');
  return activeDir;
}

/**
 * Point the store at a fresh temp directory.
 *
 * Uses the real FileEventStore rather than a bespoke test double, so tests
 * exercise the same append/read/concurrency code the dev server uses.
 */
export function useTempStore(): void {
  const dir = mkdtempSync(join(tmpdir(), 'botcast-test-'));
  tempDirs.push(dir);
  activeDir = dir;
  setStoreForTesting(new FileEventStore(dir));
}

export function cleanupTempStores(): void {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs.length = 0;
  activeDir = null;
  setStoreForTesting(undefined);
}

export function cmd(
  type: Command['type'],
  payload: Record<string, unknown> = {},
  actor: Actor = MOD,
): Command {
  return { command_id: nextId(), type, actor, payload };
}

/** Create an episode and return its id plus the seat ids by kind. */
export async function newEpisode(title = 'Acceptance Episode'): Promise<{
  episodeId: string;
  modelSeats: string[];
  moderatorSeat: string;
}> {
  const episode = await createEpisode({ title, moderator_id: MOD.actor_id });
  return {
    episodeId: episode.episode_id,
    modelSeats: episode.seats
      .filter((s) => s.snapshot.participant_kind === 'MODEL')
      .map((s) => s.snapshot.seat_id),
    moderatorSeat: `${episode.episode_id}-moderator`,
  };
}

/** Drive an episode to CROSS_EXAMINATION, where public turns are permitted. */
export async function openRoundAtCrossExam(
  episodeId: string,
  topic = 'Is the floor deterministic?',
): Promise<void> {
  await executeCommand(episodeId, cmd('START_EPISODE'));
  await executeCommand(episodeId, cmd('OPEN_ROUND', { topic }));
  for (let i = 0; i < 5; i += 1) {
    await executeCommand(episodeId, cmd('ADVANCE_PHASE'));
  }
}

/** Unblock a model seat by binding it to a pinned model, then marking ready. */
export async function pinAndReady(episodeId: string, seatId: string): Promise<void> {
  await executeCommand(
    episodeId,
    cmd('REBIND_SEAT', {
      seat_id: seatId,
      provider_id: 'anthropic',
      model_id: 'claude-test-pinned',
      model_version: null,
      capabilities: {
        streaming: true,
        tools: true,
        vision: false,
        audio: false,
        context_tokens: 1000,
      },
      reason: 'test pin',
    }),
  );
  await executeCommand(episodeId, cmd('MARK_SEAT_READY', { seat_id: seatId }));
}

export async function stateOf(episodeId: string) {
  const { engine } = await loadEpisode(episodeId);
  return engine.state();
}

export async function eventsOf(episodeId: string) {
  const { events } = await loadEpisode(episodeId);
  return events;
}

export function seatSnapshotOf(
  events: Awaited<ReturnType<typeof eventsOf>>,
  seatId: string,
): SeatSnapshot {
  const assigned = events.find(
    (e) => e.type === 'SEAT_ASSIGNED' && (e.payload as { seat_id?: string }).seat_id === seatId,
  );
  if (!assigned) throw new Error(`no SEAT_ASSIGNED for ${seatId}`);
  return (assigned.payload as { seat: SeatSnapshot }).seat;
}
