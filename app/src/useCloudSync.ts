import { useEffect, useRef, useState } from 'react';
import { canonicalJson, type ConflictExport, type ConflictSummary } from '../../core/sync-client';
import { authConfigured, getAuthClient } from './auth';
import { CloudSyncEngine, type SyncStatus } from './sync';
import type { AppState } from './store';

const IDLE: SyncStatus = { phase: 'idle', pending: 0, conflicts: 0 };

export interface CloudSyncView extends SyncStatus {
  enabled: boolean;
  flush: (state: AppState) => void;
  syncNow: () => Promise<void>;
  /** Another round after the automatic attempts stopped. */
  retry: () => void;
  conflictList: ConflictSummary[];
  resolveConflict: (id: string, choice: 'local' | 'remote') => void;
  exportConflict: (id: string) => ConflictExport | null;
  purgeConflicts: () => Promise<number>;
}

/**
 * Owns the engine lifecycle. Local mode passes enabled=false and never creates
 * an engine, so it cannot read, write or transmit cloud sync keys.
 */
export function useCloudSync(options: {
  enabled: boolean;
  userId: string;
  state: AppState;
  onRemoteState: (state: AppState) => void;
  onRestoreLocal: (state: AppState) => void;
}): CloudSyncView {
  const { enabled, userId, state, onRemoteState, onRestoreLocal } = options;
  const active = enabled && authConfigured;
  const [status, setStatus] = useState<SyncStatus>(IDLE);
  const [conflictList, setConflictList] = useState<ConflictSummary[]>([]);
  const [ready, setReady] = useState(false);
  const engineRef = useRef<CloudSyncEngine | null>(null);
  const awaitingRemoteRef = useRef<string | null>(null);
  const stateRef = useRef(state);
  const remoteHandlerRef = useRef(onRemoteState);
  const restoreHandlerRef = useRef(onRestoreLocal);
  stateRef.current = state;
  remoteHandlerRef.current = onRemoteState;
  restoreHandlerRef.current = onRestoreLocal;

  useEffect(() => {
    if (!active) {
      setReady(false);
      setStatus(IDLE);
      return;
    }

    let disposed = false;
    awaitingRemoteRef.current = null;
    let engine: CloudSyncEngine | null = null;
    let unsubscribe: (() => void) | null = null;

    void getAuthClient().then(async (client) => {
      if (disposed || !client) {
        if (!disposed) setStatus(IDLE);
        return;
      }
      const created = await CloudSyncEngine.create(userId, client, (remote) => {
        awaitingRemoteRef.current = canonicalJson(remote);
        remoteHandlerRef.current(remote);
      });
      if (disposed) {
        created.dispose();
        return;
      }
      engine = created;
      engineRef.current = created;
      unsubscribe = created.subscribe((next) => {
        setStatus(next);
        setConflictList(created.getConflictSummaries());
      });
      setReady(false);
      setStatus(created.getStatus());
      setConflictList(created.getConflictSummaries());
      await created.initialize(stateRef.current);
      if (disposed || engineRef.current !== created) return;
      setReady(true);
      setStatus(created.getStatus());
    }).catch(() => {
      if (!disposed) setStatus({ ...IDLE, phase: 'error', message: 'Cloud sync could not start on this device.' });
    });

    return () => {
      disposed = true;
      unsubscribe?.();
      engine?.dispose();
      engineRef.current = null;
      awaitingRemoteRef.current = null;
      setReady(false);
      setStatus(IDLE);
      setConflictList([]);
    };
  }, [active, userId]);

  useEffect(() => {
    if (!active) return;
    const wake = () => engineRef.current?.wake();
    window.addEventListener('online', wake);
    window.addEventListener('focus', wake);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') wake();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', wake);
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active]);

  useEffect(() => {
    if (!active || !ready) return;
    const engine = engineRef.current;
    if (!engine) return;

    // A remote state was applied during this render cycle. Do not enqueue the
    // previous local state back into the outbox while React renders it.
    if (awaitingRemoteRef.current) {
      if (canonicalJson(state) === awaitingRemoteRef.current) awaitingRemoteRef.current = null;
      return;
    }

    void engine.setLocalState(state);
  }, [active, ready, state]);

  return {
    ...status,
    enabled: active,
    flush: (nextState) => { void engineRef.current?.flush(nextState); },
    syncNow: async () => { await engineRef.current?.syncNow(); },
    retry: () => { engineRef.current?.retry(); },
    conflictList,
    resolveConflict: (id, choice) => {
      const engine = engineRef.current;
      if (!engine) return;
      void engine.resolveConflict(id, choice).then((restored) => {
        if (engineRef.current !== engine) return;
        setConflictList(engine.getConflictSummaries());
        if (restored) restoreHandlerRef.current?.(restored);
      });
    },
    exportConflict: (id) => engineRef.current?.exportConflict(id) ?? null,
    purgeConflicts: async () => {
      const engine = engineRef.current;
      if (!engine) return 0;
      const purged = await engine.purgeConflicts();
      setConflictList(engine.getConflictSummaries());
      return purged;
    },
  };
}
