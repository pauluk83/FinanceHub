/**
 * The iPhone shell (ios/FinanceHub) injects `window.financehubShell` before the
 * app boots. Everything here is inert in a browser, on Windows and on the
 * hosted site opened in Safari, where that object does not exist.
 *
 * The shell owns the lock: it covers the whole web view, authenticates with Face
 * ID, Touch ID or the iPhone passcode, and keeps the credential-vault passphrase
 * in the Keychain behind the same check. The web app only asks for that
 * passphrase after the shell reports itself unlocked, so the vault opens without
 * a second passphrase prompt.
 */

import type { QuickAddDraft } from './quickAdd';

export type NativeBiometry = 'face' | 'touch' | 'passcode' | 'none';

export interface NativeShellStatus {
  enabled: boolean;
  locked: boolean;
  biometry: NativeBiometry;
  passphraseStored: boolean;
  idleMinutes: number;
}

interface ShellCallPayload {
  [key: string]: unknown;
}

interface ShellApi {
  call?: (type: string, payload?: ShellCallPayload, timeoutMs?: number) => Promise<Record<string, unknown>>;
}

function shellApi(): ShellApi | null {
  const root = globalThis as { financehubShell?: ShellApi };
  const shell = root.financehubShell;
  return shell && typeof shell.call === 'function' ? shell : null;
}

export function isNativeShell(): boolean {
  return shellApi() !== null;
}

export function normalizeBiometry(value: unknown): NativeBiometry {
  return value === 'face' || value === 'touch' || value === 'passcode' ? value : 'none';
}

/** Damaged or missing shell replies fall back to a lock that is off. */
export function normalizeShellStatus(value: unknown): NativeShellStatus {
  const record = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const idle = Number(record.idleMinutes);
  return {
    enabled: record.enabled === true,
    locked: record.locked === true,
    biometry: normalizeBiometry(record.biometry),
    passphraseStored: record.passphraseStored === true,
    idleMinutes: Number.isFinite(idle) && idle >= 1 ? Math.floor(idle) : 5,
  };
}

export function lockLabel(biometry: NativeBiometry): string {
  if (biometry === 'face') return 'Face ID';
  if (biometry === 'touch') return 'Touch ID';
  if (biometry === 'passcode') return 'iPhone passcode';
  return 'Device lock';
}

async function call(type: string, payload: ShellCallPayload = {}, timeoutMs?: number): Promise<Record<string, unknown> | null> {
  const shell = shellApi();
  if (!shell?.call) return null;
  try {
    return await shell.call(type, payload, timeoutMs);
  } catch {
    return null;
  }
}

export async function readNativeLockStatus(): Promise<NativeShellStatus | null> {
  const reply = await call('status');
  return reply ? normalizeShellStatus(reply) : null;
}

/** False when the phone has no passcode, so the lock cannot be turned on. */
export async function setNativeLockEnabled(enabled: boolean): Promise<NativeShellStatus | null> {
  const reply = await call('setLockEnabled', { enabled });
  return reply ? normalizeShellStatus(reply) : null;
}

export async function setNativeIdleMinutes(minutes: number): Promise<number | null> {
  const reply = await call('setIdleMinutes', { minutes });
  const value = reply?.idleMinutes;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Google sign-in for the bundled app. The shell opens the provider page in the
 * system authentication sheet — Google refuses its consent screen inside a web
 * view — and hands back the `financehub://auth/callback` URL it was redirected
 * to. The page keeps the PKCE verifier and exchanges the code itself.
 */
export async function startNativeOAuth(authorizeUrl: string): Promise<string> {
  const shell = shellApi();
  if (!shell?.call) throw new Error('The FinanceHub app could not start sign-in.');
  const reply = await shell.call('oauth', { url: authorizeUrl }, 300_000);
  const callbackUrl = reply?.callbackUrl;
  if (typeof callbackUrl !== 'string' || !callbackUrl) {
    throw new Error('Google sign-in did not finish. Try again.');
  }
  return callbackUrl;
}

/** The Keychain passphrase, released only while the shell is unlocked. */
export async function readNativeVaultPassphrase(): Promise<string | null> {
  const reply = await call('readPassphrase');
  const passphrase = reply?.passphrase;
  return typeof passphrase === 'string' && passphrase ? passphrase : null;
}

export async function saveNativeVaultPassphrase(passphrase: string): Promise<boolean> {
  const reply = await call('savePassphrase', { passphrase });
  return reply?.stored === true;
}

export async function forgetNativeVaultPassphrase(): Promise<void> {
  await call('forgetPassphrase');
}

export async function lockNativeShell(): Promise<void> {
  await call('lock');
}

type ShellErrorHandler = (message: string) => void;

let shellErrorHandler: ShellErrorHandler | null = null;

/**
 * Exports and PDFs are written by the shell, so a failure there never reaches
 * the page on its own. The app registers its toast here so a failed save says
 * so instead of looking like the button did nothing.
 */
export function onShellError(handler: ShellErrorHandler): () => void {
  shellErrorHandler = handler;
  return () => {
    if (shellErrorHandler === handler) shellErrorHandler = null;
  };
}

function reportShellError(message: string) {
  if (shellErrorHandler) shellErrorHandler(message);
  else if (typeof console !== 'undefined') console.warn(message);
}

/**
 * An export (CSV, JSON, XLS, ICS) written by the shell. WKWebView has no
 * download manager, so a blob URL download there produces an empty file; this
 * hands the text to the shell, which writes it and offers the share sheet.
 */
export async function saveNativeFile(filename: string, content: string, mime = 'text/plain'): Promise<boolean> {
  const reply = await call('saveFile', { filename, text: content, mime }, 60_000);
  if (reply?.saved === true) return true;
  reportShellError(`Could not save ${filename}. The file was not written.`);
  return false;
}

/** Renders report HTML to a PDF in the shell and offers it to save, share or print. */
export async function printNativeHtml(html: string, filename = 'financehub-report.pdf'): Promise<boolean> {
  const reply = await call('print', { html, filename }, 120_000);
  if (reply?.saved === true) return true;
  reportShellError('The report PDF could not be created.');
  return false;
}

/** A CSV the shell was opened with, from Files, Mail or a share sheet. */
export interface NativeIncomingFile {
  name: string;
  text: string;
}

function normalizeIncomingFile(value: unknown): NativeIncomingFile | null {
  const record = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const text = typeof record.text === 'string' ? record.text : '';
  if (!text.trim()) return null;
  const name = typeof record.name === 'string' && record.name.trim() ? record.name : 'shared.csv';
  return { name, text };
}

/**
 * The shell parks a shared CSV on the window until the app collects it, so a
 * cold start (Files → Open in FinanceHub) is not lost while React boots.
 */
export function readPendingNativeFile(): NativeIncomingFile | null {
  if (typeof window === 'undefined') return null;
  const root = window as unknown as { __financehubPendingImport?: unknown };
  const file = normalizeIncomingFile(root.__financehubPendingImport);
  root.__financehubPendingImport = undefined;
  return file;
}

/** Fires when the shell hands over a CSV while the app is already running. */
export function onNativeFile(handler: (file: NativeIncomingFile) => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
  const listener = (event: Event) => {
    const file = normalizeIncomingFile((event as CustomEvent).detail);
    if (file) handler(file);
  };
  window.addEventListener('financehub:native-file', listener);
  return () => window.removeEventListener('financehub:native-file', listener);
}

/** Fires with the shell's own reason when a shared file could not be read. */
export function onNativeFileError(handler: (message: string) => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
  const listener = (event: Event) => {
    const message = (event as CustomEvent).detail?.message;
    if (typeof message === 'string' && message) handler(message);
  };
  window.addEventListener('financehub:native-fileError', listener);
  return () => window.removeEventListener('financehub:native-fileError', listener);
}

/**
 * The shell's own one-handed amount pad. Returns the entered figure, or null
 * when the sheet was cancelled — which is not an error, so the field keeps what
 * it had.
 */
export async function openNativeAmountKeypad(value: string): Promise<string | null> {
  const reply = await call('keypad', { value }, 300_000);
  if (!reply || reply.cancelled === true) return null;
  return typeof reply.value === 'string' && reply.value ? reply.value : null;
}

export interface NativeReceiptReading {
  /** The photo's id in the shell's receipt store. */
  id: string;
  amount: string;
  date: string;
  merchant: string;
  text: string;
}

/** The photo behind a scanned row, served by the shell's loopback server. */
export function nativeReceiptUrl(id: string): string {
  return `/receipts/${encodeURIComponent(id)}.jpg`;
}

/**
 * Scans a receipt in the shell (document camera + Vision), returning the total,
 * the date and the shop it could read. Throws with the shell's own reason when
 * the scan is cancelled, unreadable or unsupported.
 */
export async function scanNativeReceipt(): Promise<NativeReceiptReading> {
  const shell = shellApi();
  if (!shell?.call) throw new Error('Receipt scanning is only available in the iPhone app.');
  let reply: Record<string, unknown>;
  try {
    reply = await shell.call('scanReceipt', {}, 300_000);
  } catch (error) {
    throw new Error(error instanceof Error && error.message ? error.message : 'The receipt was not read.');
  }
  const id = reply.receiptId;
  if (typeof id !== 'string' || !id) throw new Error('The receipt was not read.');
  return {
    id,
    amount: typeof reply.amount === 'string' ? reply.amount : '',
    date: typeof reply.date === 'string' ? reply.date : '',
    merchant: typeof reply.merchant === 'string' ? reply.merchant : '',
    text: typeof reply.text === 'string' ? reply.text : '',
  };
}

/** A `financehub://add` draft the shell parked on the window before boot. */
export function readPendingNativeAdd(): QuickAddDraft | null {
  if (typeof window === 'undefined') return null;
  const root = window as unknown as { __financehubPendingAdd?: unknown };
  const value = root.__financehubPendingAdd;
  root.__financehubPendingAdd = undefined;
  return value && typeof value === 'object' ? value as QuickAddDraft : null;
}

function onNativeAddEvent(name: string, handler: (detail: Record<string, unknown>) => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
  const listener = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    if (detail && typeof detail === 'object') handler(detail as Record<string, unknown>);
  };
  window.addEventListener(name, listener);
  return () => window.removeEventListener(name, listener);
}

/** Fires with the fields a `financehub://add` link carried. */
export function onNativeAdd(handler: (draft: QuickAddDraft) => void): () => void {
  return onNativeAddEvent('financehub:native-add', (detail) => handler(detail as QuickAddDraft));
}

/** Fires when a `financehub://` link could not be understood. */
export function onNativeLinkError(handler: (message: string) => void): () => void {
  return onNativeAddEvent('financehub:native-linkError', (detail) => {
    const message = detail.message;
    if (typeof message === 'string' && message) handler(message);
  });
}

/** Home Screen quick actions ask for a view by id once the page is loaded. */
export function onNativeNavigate(handler: (view: string) => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
  const listener = (event: Event) => {
    const view = (event as CustomEvent).detail?.view;
    if (typeof view === 'string' && view) handler(view);
  };
  window.addEventListener('financehub:native-navigate', listener);
  return () => window.removeEventListener('financehub:native-navigate', listener);
}

/** Fires with `true` when the shell locks, `false` when it opens. */
export function onNativeLockChange(handler: (locked: boolean) => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
  const onLocked = () => handler(true);
  const onUnlocked = () => handler(false);
  window.addEventListener('financehub:native-locked', onLocked);
  window.addEventListener('financehub:native-unlocked', onUnlocked);
  return () => {
    window.removeEventListener('financehub:native-locked', onLocked);
    window.removeEventListener('financehub:native-unlocked', onUnlocked);
  };
}
