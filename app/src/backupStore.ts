import type { EncryptedBackup } from './backupArchive';
import { readPersistedValue, writePersistedValue } from './store';
import { MAX_AUTOMATIC_RESTORE_POINTS, MAX_RESTORE_POINTS, pruneRestorePoints, trimRestorePoints } from '../../core/backupRetention';
import { randomId } from '../../core/ids.ts';

export { MAX_AUTOMATIC_RESTORE_POINTS, MAX_RESTORE_POINTS, pruneRestorePoints, trimRestorePoints };

export interface RestorePointMeta {
  id: string;
  createdAt: string;
  label: string;
  bytes: number;
  automatic?: boolean;
}

interface StoredPoint extends RestorePointMeta {
  backup: EncryptedBackup;
}

const keyFor = (ownerId: string) => `financehub.restore-points.v1:${ownerId}`;
const exportKeyFor = (ownerId: string) => `financehub.last-backup-export.v1:${ownerId}`;
const autoKeyFor = (ownerId: string) => `financehub.auto-backup-key.v1:${ownerId}`;

function parsePoints(raw: string | null): StoredPoint[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter((entry): entry is StoredPoint =>
      Boolean(entry)
      && typeof entry.id === 'string'
      && typeof entry.createdAt === 'string'
      && typeof entry.label === 'string'
      && typeof entry.bytes === 'number'
      && (entry.automatic === undefined || typeof entry.automatic === 'boolean')
      && Boolean(entry.backup),
    );
  } catch {
    return [];
  }
}

export async function listRestorePoints(ownerId: string): Promise<RestorePointMeta[]> {
  return parsePoints(await readPersistedValue(keyFor(ownerId))).map(({ backup: _backup, ...meta }) => meta);
}

export async function readRestorePoint(ownerId: string, id: string): Promise<EncryptedBackup | null> {
  return parsePoints(await readPersistedValue(keyFor(ownerId))).find((entry) => entry.id === id)?.backup ?? null;
}

export async function saveRestorePoint(ownerId: string, backup: EncryptedBackup, label: string, automatic = false): Promise<RestorePointMeta | null> {
  const points = parsePoints(await readPersistedValue(keyFor(ownerId)));
  const point: StoredPoint = {
    id: randomId('restore'),
    createdAt: backup.createdAt,
    label: label.trim().slice(0, 80) || 'Manual restore point',
    bytes: JSON.stringify(backup).length,
    automatic,
    backup,
  };
  const all = [point, ...points];
  // A small-quota device cannot hold a month of encrypted points, so shrink the
  // automatic pool and retry rather than losing the newest point entirely.
  let automaticLimit = MAX_AUTOMATIC_RESTORE_POINTS;
  for (;;) {
    const next = pruneRestorePoints(all, { automatic: automaticLimit });
    if (!next.some((entry) => entry.id === point.id)) return null;
    if (await writePersistedValue(keyFor(ownerId), JSON.stringify(next))) return point;
    if (automaticLimit <= MAX_RESTORE_POINTS) return null;
    automaticLimit = Math.max(MAX_RESTORE_POINTS, Math.floor(automaticLimit / 2));
  }
}

export async function removeRestorePoint(ownerId: string, id: string): Promise<boolean> {
  const points = parsePoints(await readPersistedValue(keyFor(ownerId)));
  return writePersistedValue(keyFor(ownerId), JSON.stringify(points.filter((entry) => entry.id !== id)));
}

export interface TrimRestorePointsResult {
  removed: number;
  kept: number;
  freedBytes: number;
}

/**
 * Remove older restore points, keeping the newest `keep` points. Saves the
 * shortened list in one write so a failed trim leaves every point in place.
 */
export async function trimStoredRestorePoints(ownerId: string, keep = 1): Promise<TrimRestorePointsResult | null> {
  const points = parsePoints(await readPersistedValue(keyFor(ownerId)));
  const kept = trimRestorePoints(points, keep);
  if (kept.length === points.length) return { removed: 0, kept: kept.length, freedBytes: 0 };
  if (!(await writePersistedValue(keyFor(ownerId), JSON.stringify(kept)))) return null;
  const keptIds = new Set(kept.map((entry) => entry.id));
  const freedBytes = points
    .filter((entry) => !keptIds.has(entry.id))
    .reduce((total, entry) => total + entry.bytes, 0);
  return { removed: points.length - kept.length, kept: kept.length, freedBytes };
}

export async function markBackupExported(ownerId: string, at = new Date().toISOString()): Promise<boolean> {
  return writePersistedValue(exportKeyFor(ownerId), at);
}

export async function lastBackupExportedAt(ownerId: string): Promise<string | null> {
  return readPersistedValue(exportKeyFor(ownerId));
}

export async function latestRestorePointAt(ownerId: string): Promise<string | null> {
  return (await listRestorePoints(ownerId))[0]?.createdAt ?? null;
}

export async function latestAutomaticRestorePointAt(ownerId: string): Promise<string | null> {
  return (await listRestorePoints(ownerId)).find((point) => point.automatic)?.createdAt ?? null;
}

/** Random device-bound passphrase for automatic restore points. */
export async function autoBackupPassphrase(ownerId: string): Promise<string | null> {
  const existing = await readPersistedValue(autoKeyFor(ownerId));
  if (existing) return existing;
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const next = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return (await writePersistedValue(autoKeyFor(ownerId), next)) ? next : null;
}
