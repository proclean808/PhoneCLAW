import type { EpisodeEvent, PendingEvent } from '@/lib/contracts';

export type StoreKind = 'postgres' | 'file';

export interface EpisodeSummary {
  episode_id: string;
  title: string;
  series: string;
  head_sequence: number;
  created_at: string;
}

/**
 * The durable append-only event log.
 *
 * `append` takes the sequence the caller believes is current. If another writer
 * got there first the store must reject rather than renumber — otherwise two
 * concurrent commands could both "succeed" against stale state.
 */
export interface EventStore {
  readonly kind: StoreKind;
  /** True only for a store whose contents survive process restart. */
  readonly durable: boolean;
  /**
   * Whether this store may serve a deployed environment. The file adapter sets
   * this false so it can never quietly become production persistence.
   */
  readonly productionApproved: boolean;

  init(): Promise<void>;
  append(
    episodeId: string,
    expectedHead: number,
    events: PendingEvent[],
  ): Promise<EpisodeEvent[]>;
  read(episodeId: string, since?: number): Promise<EpisodeEvent[]>;
  list(): Promise<EpisodeSummary[]>;
  close(): Promise<void>;
}

/**
 * True when this process is serving a deployed environment.
 *
 * Vercel sets VERCEL_ENV for production, preview and development deployments
 * alike — all three are "deployed" for our purposes, because none of them has a
 * durable local filesystem.
 */
export function isDeployedEnvironment(): boolean {
  return (
    process.env.NODE_ENV === 'production' ||
    Boolean(process.env.VERCEL_ENV) ||
    Boolean(process.env.VERCEL)
  );
}
