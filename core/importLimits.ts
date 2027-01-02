/**
 * Import and restore limits. These are deliberately generous for a personal
 * budget but small enough that a malformed or hostile file is rejected before
 * it is parsed into memory.
 */

export const MAX_CSV_BYTES = 10 * 1024 * 1024;
export const MAX_CSV_ROWS = 20_000;
export const MAX_BACKUP_BYTES = 25 * 1024 * 1024;

const MB = 1024 * 1024;

export function csvFileProblem(bytes: number): string | null {
  if (!Number.isFinite(bytes) || bytes < 0) return 'That CSV could not be read.';
  if (bytes === 0) return 'That CSV is empty.';
  if (bytes > MAX_CSV_BYTES) {
    return `That CSV is larger than ${MAX_CSV_BYTES / MB} MB. Export a shorter date range.`;
  }
  return null;
}

export function csvRowProblem(rows: number): string | null {
  if (!Number.isFinite(rows) || rows < 0) return 'That CSV could not be read.';
  if (rows > MAX_CSV_ROWS) {
    return `That CSV has more than ${MAX_CSV_ROWS.toLocaleString('en-GB')} transactions. Export a shorter date range.`;
  }
  return null;
}

/**
 * The import window ends today, or the As-of date when that is later, so a row
 * dated today can still be imported while the budget's As-of date catches up.
 * Adding such a row advances the As-of date (never past today).
 */
export function importWindowEnd(asOfDate: string, today: string): string {
  return asOfDate > today ? asOfDate : today;
}

/** Rows before the lock cutoff or after the import window stay out of window. */
export function importOutOfWindow(date: string, lockCutoff: string, asOfDate: string, today: string): boolean {
  return date < lockCutoff || date > importWindowEnd(asOfDate, today);
}

/**
 * The first day of the open period for the month on screen. A locked month moves
 * the start forward to the next open month, and the start never falls before
 * the lock cutoff or after the end of the import window, so the open period
 * matches the open month shown in the top bar.
 */
export function openPeriodStart(
  isLocked: (year: number, month: number) => boolean,
  year: number,
  month: number,
  lockCutoff: string,
  importThrough: string,
): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const monthStart = (y: number, m: number) => `${y}-${pad(m)}-01`;
  let start = monthStart(year, month);
  let y = year;
  let m = month;
  for (let step = 0; step < 36; step += 1) {
    if (!isLocked(y, m)) { start = monthStart(y, m); break; }
    m += 1;
    if (m > 12) { m = 1; y += 1; }
    start = monthStart(y, m);
  }
  if (start < lockCutoff) start = lockCutoff;
  if (start <= importThrough) return start;
  // The month on screen is still ahead of the import window: the open month at
  // the end of the window is the closest one that can take rows.
  const throughStart = `${importThrough.slice(0, 7)}-01`;
  return throughStart >= lockCutoff ? throughStart : lockCutoff;
}

export function backupFileProblem(bytes: number): string | null {
  if (!Number.isFinite(bytes) || bytes < 0) return 'That backup could not be read.';
  if (bytes === 0) return 'That backup is empty.';
  if (bytes > MAX_BACKUP_BYTES) {
    return `That backup is larger than ${MAX_BACKUP_BYTES / MB} MB and cannot be restored safely.`;
  }
  return null;
}

/**
 * Count data rows without parsing CSV quoting. It is a safety cap, so counting
 * physical lines (and therefore over-counting multi-line quoted fields) is the
 * conservative choice.
 */
export function countCsvRows(text: string): number {
  let lines = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines += 1;
  }
  if (text.length > 0 && !text.endsWith('\n')) lines += 1;
  return Math.max(0, lines - 1);
}
