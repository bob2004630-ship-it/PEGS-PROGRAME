/**
 * PEGS · Sync status (V0.6.1)
 *
 * One small state machine shared by the sync layer and the UI badge:
 *
 *   local    → the write is safe in this tab's cache, the server copy is next
 *   syncing  → a server write is in flight
 *   synced   → the server copy matches this tab
 *   error    → the server write failed; the change is still only local
 *   conflict → another tab wrote first and the automatic merge needs attention
 *
 * The UI stays quiet in `synced`; the other states are briefly visible, and
 * `error`/`conflict` stay visible until a later write succeeds.
 */

export type PegsSyncState = 'local' | 'syncing' | 'synced' | 'error' | 'conflict';

export interface PegsSyncStatus {
  state: PegsSyncState;
  /** Writes still waiting for the server. */
  pending: number;
  /** Short, non-technical explanation for `error`/`conflict`. */
  detail?: string;
  at: string;
}

export const PEGS_SYNC_STATUS_EVENT = 'pegs:sync-status';

export class PegsSyncStatusTracker {
  private status: PegsSyncStatus;

  private listeners = new Set<(status: PegsSyncStatus) => void>();

  constructor(private readonly now: () => string = () => new Date().toISOString()) {
    this.status = { state: 'synced', pending: 0, at: this.now() };
  }

  get current(): PegsSyncStatus {
    return this.status;
  }

  set(state: PegsSyncState, options: { pending?: number; detail?: string } = {}): PegsSyncStatus {
    const pending = Math.max(0, Math.floor(options.pending ?? this.status.pending));
    const next: PegsSyncStatus = {
      state,
      pending,
      at: this.now()
    };
    // `local` and `syncing` describe a transient moment; keep the previous
    // explanation only while a problem is still unresolved.
    if (options.detail) next.detail = options.detail;
    else if (state === 'error' || state === 'conflict') next.detail = this.status.detail;
    this.status = next;
    for (const listener of this.listeners) listener(next);
    return next;
  }

  subscribe(listener: (status: PegsSyncStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/** Quiet when everything is fine; problems stay on screen. */
export function syncStatusVisible(state: PegsSyncState): boolean {
  return state !== 'synced';
}

/** Badge tone: pending is neutral, error/conflict is red, local/synced is green. */
export function syncStatusTone(state: PegsSyncState): 'ok' | 'pending' | 'bad' {
  if (state === 'error' || state === 'conflict') return 'bad';
  if (state === 'local' || state === 'syncing') return 'pending';
  return 'ok';
}
