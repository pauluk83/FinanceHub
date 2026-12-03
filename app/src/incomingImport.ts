/**
 * A CSV handed to the iPhone app by Files, Mail or another app's share sheet.
 *
 * The shell reads the file and fires `financehub:native-file` with its text; the
 * app opens Import and drops the file in this queue, because the shell's event
 * can arrive before the view mounts (and, on a cold start, before the app has
 * booted at all).
 */

export interface IncomingImport {
  name: string;
  text: string;
}

let pending: IncomingImport | null = null;
const listeners = new Set<(file: IncomingImport) => void>();

export function queueIncomingImport(file: IncomingImport): void {
  pending = file;
  for (const listener of [...listeners]) listener(file);
}

/** The queued file, once. A second call returns null until another arrives. */
export function takeIncomingImport(): IncomingImport | null {
  const file = pending;
  pending = null;
  return file;
}

export function onIncomingImport(handler: (file: IncomingImport) => void): () => void {
  listeners.add(handler);
  return () => {
    listeners.delete(handler);
  };
}
