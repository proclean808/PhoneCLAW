import { ArenaError } from '@/lib/contracts';
import { PostgresEventStore } from './postgres';
import { FileEventStore } from './file';
import { isDeployedEnvironment, type EventStore } from './types';

export * from './types';
export { PostgresEventStore } from './postgres';
export { FileEventStore } from './file';

const MODULE_ID = 'M11_PERSISTENCE_AND_PROJECT_MEMORY';

const globalStore = globalThis as unknown as { __botcastStore?: EventStore };

/**
 * Resolve the event store, failing closed.
 *
 * The ordering here is the whole point, so it is written to be read:
 *
 *   1. DATABASE_URL present  → Postgres. Always, in every environment.
 *   2. Deployed, no DATABASE_URL → refuse. Never silently downgrade to a
 *      volatile or local store just to keep serving requests.
 *   3. Local, BOTCAST_DEV_STORE=file → the labeled dev adapter, opt-in only.
 *   4. Otherwise → refuse, with instructions.
 *
 * Step 2 is the one that matters. "Keep going somehow" is exactly how a
 * fail-closed architecture turns back into a best-effort one.
 */
export function resolveStore(): EventStore {
  if (globalStore.__botcastStore) return globalStore.__botcastStore;

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl) {
    const store = new PostgresEventStore(databaseUrl);
    globalStore.__botcastStore = store;
    return store;
  }

  if (isDeployedEnvironment()) {
    throw new ArenaError(
      'PERSISTENCE_UNAVAILABLE',
      'DATABASE_URL is not set. A deployed BotCast Arena requires Postgres as the authoritative store; it will not fall back to local or volatile persistence.',
      MODULE_ID,
      { required_env: 'DATABASE_URL' },
    );
  }

  if (process.env.BOTCAST_DEV_STORE === 'file') {
    const directory = process.env.BOTCAST_DEV_STORE_DIR?.trim() || '.botcast-dev-store';
    const store = new FileEventStore(directory);
    globalStore.__botcastStore = store;
    return store;
  }

  throw new ArenaError(
    'PERSISTENCE_UNAVAILABLE',
    'No event store configured. Set DATABASE_URL to a Postgres instance, or BOTCAST_DEV_STORE=file for local development only.',
    MODULE_ID,
    { required_env: 'DATABASE_URL' },
  );
}

/** Store description for health reporting, without throwing when unconfigured. */
export function describeStore(): {
  configured: boolean;
  kind: string | null;
  durable: boolean;
  production_approved: boolean;
  reason: string | null;
} {
  try {
    const store = resolveStore();
    return {
      configured: true,
      kind: store.kind,
      durable: store.durable,
      production_approved: store.productionApproved,
      reason: null,
    };
  } catch (error) {
    return {
      configured: false,
      kind: null,
      durable: false,
      production_approved: false,
      reason: error instanceof ArenaError ? error.message : 'store unavailable',
    };
  }
}

/** Test seam: swap the process-wide store. */
export function setStoreForTesting(store: EventStore | undefined): void {
  globalStore.__botcastStore = store;
}
