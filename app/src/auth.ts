import type { Session, SupabaseClient, User } from '@supabase/supabase-js';
import { PUBLIC_SUPABASE_ANON_KEY, PUBLIC_SUPABASE_URL } from '../publicSupabase';
import { isNativeShell, startNativeOAuth } from './nativeShell';

const url = import.meta.env.VITE_SUPABASE_URL?.trim() || PUBLIC_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() || PUBLIC_SUPABASE_ANON_KEY;

/** The anon/publishable key is intentionally public. Never use a service-role key here. */
export const authConfigured = Boolean(url && anonKey);

/** On desktop, Supabase sessions are stored in DPAPI/Keychain-backed SQLite, not localStorage. */
const desktopBridge = typeof window !== 'undefined' ? window.financeHubDesktop : undefined;
const secureStorage = desktopBridge?.secureStorage;
/**
 * The PKCE verifier is written when a sign-in flow starts and read back when the
 * browser returns. The auth library also clears every stored verifier whenever it
 * decides there is no session — a window reload while the user is at Google does
 * exactly that — so the last value written for each verifier key is kept for the
 * lifetime of this page and put back before the code is exchanged.
 */
const pendingVerifiers = new Map<string, string>();
const VERIFIER_KEY_SUFFIX = '-code-verifier';
const VERIFIER_FLOW_INDEX_SUFFIX = '-flows-code-verifier';
/** Our own key, which the sign-in library never clears. */
const VERIFIER_BACKUP_KEY = 'financehub.oauth.verifier.v1';
/**
 * A sign-in the user walked away from must not leave a usable verifier behind:
 * the next attempt would pick up a stale slot with no expiry.
 */
export const VERIFIER_TTL_MS = 15 * 60 * 1000;

export function verifierFresh(storedAt: unknown, now = Date.now(), ttl = VERIFIER_TTL_MS): boolean {
  const at = typeof storedAt === 'string' ? Date.parse(storedAt) : Number.NaN;
  return Number.isFinite(at) && now - at >= 0 && now - at <= ttl;
}

/** A verifier value the library just wrote — not its flow index, which is an array. */
function isVerifierWrite(key: string, value: string): boolean {
  return key.endsWith(VERIFIER_KEY_SUFFIX)
    && !key.endsWith(VERIFIER_FLOW_INDEX_SUFFIX)
    && value.startsWith('"');
}

/**
 * The verifier slot key carries the flow id: `<storageKey>-flow-<flowId>-code-verifier`.
 * Handing that id back to the exchange makes it read the slot that was written,
 * instead of the legacy mirror key that this library build never fills in.
 */
const FLOW_SLOT_KEY = /-flow-([0-9A-Za-z]+)-code-verifier$/;
let pendingFlowId: string | null = null;

/** The saved backup, read once per flow and cleared whenever a new verifier is written. */
let backupCache: { key: string; value: string } | null | undefined;

async function readVerifierBackup(): Promise<{ key: string; value: string } | null> {
  if (backupCache !== undefined) return backupCache;
  let saved: { key: string; value: string } | null = null;
  try {
    const raw = await secureStorage!.getItem(VERIFIER_BACKUP_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { key?: unknown; value?: unknown; at?: unknown } | null;
      if (typeof parsed?.key === 'string' && typeof parsed.value === 'string' && verifierFresh(parsed.at)) {
        saved = { key: parsed.key, value: parsed.value };
      } else {
        // Stale or unreadable: drop it so no later flow can reuse it.
        void secureStorage!.removeItem(VERIFIER_BACKUP_KEY).catch(() => { /* best effort */ });
      }
    }
  } catch {
    saved = null;
  }
  backupCache = saved;
  return saved;
}

const sessionStorage = secureStorage
  ? {
      // A cleared verifier key answers with our surviving copy instead of null,
      // so the exchange succeeds even when the library removed its own keys.
      getItem: async (key: string) => {
        const found = await secureStorage.getItem(key);
        if (found !== null || !key.endsWith(VERIFIER_KEY_SUFFIX)) return found;
        const fromPage = pendingVerifiers.get(key);
        if (fromPage !== undefined) return fromPage;
        const saved = await readVerifierBackup();
        return saved?.key === key ? saved.value : null;
      },
      // Return the bridge promises so the auth library awaits each write
      // before reading back indexes and verifiers.
      setItem: (key: string, value: string) => {
        if (isVerifierWrite(key, value)) {
          pendingVerifiers.set(key, value);
          const slot = FLOW_SLOT_KEY.exec(key);
          if (slot) pendingFlowId = slot[1];
          backupCache = { key, value };
          // Durable copy. The library deletes its own verifier keys whenever it
          // finds no session, and a window reload empties this page's memory, so
          // neither copy alone survives the round trip through Google.
          void secureStorage.setItem(VERIFIER_BACKUP_KEY, JSON.stringify({ key, value, at: new Date().toISOString() })).catch(() => { /* best effort */ });
        }
        return secureStorage.setItem(key, value);
      },
      removeItem: (key: string) => secureStorage.removeItem(key),
    }
  : undefined;

/** Put back a verifier that was cleared after the flow started but before it returned. */
async function restorePendingVerifiers(): Promise<void> {
  if (!secureStorage) return;
  const targets = new Map(pendingVerifiers);
  try {
    const raw = await secureStorage.getItem(VERIFIER_BACKUP_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as { key?: unknown; value?: unknown; at?: unknown } | null;
      if (typeof saved?.key === 'string' && typeof saved.value === 'string' && verifierFresh(saved.at) && !targets.has(saved.key)) {
        targets.set(saved.key, saved.value);
      }
    }
  } catch {
    /* this page's own copy still stands in */
  }
  for (const [key, value] of targets) {
    try {
      if (await secureStorage.getItem(key) === null) await secureStorage.setItem(key, value);
    } catch {
      /* the exchange still reports a missing verifier if this copy cannot be restored */
    }
  }
}

/**
 * Last resort for the desktop return leg: exchange the code ourselves with the
 * verifier we kept. The library reads its own storage key, and that key is gone
 * by the time the browser comes back, so the exchange can fail even though the
 * verifier was written. This uses the same documented token endpoint.
 */
async function exchangeWithSavedVerifier(code: string, client: SupabaseClient): Promise<boolean> {
  const saved = await readVerifierBackup();
  if (!saved) return false;
  let verifier: string;
  try {
    const parsed = JSON.parse(saved.value) as unknown;
    if (typeof parsed !== 'string') return false;
    verifier = parsed;
  } catch {
    return false;
  }
  try {
    const response = await fetch(`${url}/auth/v1/token?grant_type=pkce`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anonKey },
      body: JSON.stringify({ auth_code: code, code_verifier: verifier }),
    });
    if (!response.ok) return false;
    const session = await response.json() as { access_token?: unknown; refresh_token?: unknown };
    if (typeof session.access_token !== 'string' || typeof session.refresh_token !== 'string') return false;
    const { error } = await client.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });
    return !error;
  } catch {
    return false;
  }
}

/** A finished flow leaves no verifier behind for a later sign-in to reuse. */
function clearPendingVerifiers(): void {
  pendingVerifiers.clear();
  pendingFlowId = null;
  backupCache = null;
  void secureStorage?.removeItem(VERIFIER_BACKUP_KEY).catch(() => { /* already gone */ });
}

/** Listeners for the desktop OAuth callback result (the browser leg reports here). */
type DesktopOAuthListener = (result: { ok: boolean; error?: unknown }) => void;
const desktopOAuthListeners = new Set<DesktopOAuthListener>();

export function onDesktopOAuthResult(listener: DesktopOAuthListener): () => void {
  desktopOAuthListeners.add(listener);
  return () => { desktopOAuthListeners.delete(listener); };
}

export type AuthProvider = 'google';
export type { Session };

/**
 * The iPhone shell serves this on its own loopback port and answers it with
 * `financehub://auth/callback`. It is the desktop callback too, which is why it
 * is already on the Supabase redirect allow-list — Supabase silently falls back
 * to the Site URL for anything that is not.
 */
export const NATIVE_OAUTH_REDIRECT = 'http://127.0.0.1:53682/auth/callback';

/** Web uses its own origin; Electron uses the loopback callback registered by the main process. */
export function authRedirectTo(): string {
  if (desktopBridge?.oauth) return desktopBridge.oauth.redirectUrl;
  if (typeof window === 'undefined') return '';
  if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return '';
  return `${window.location.origin}${window.location.pathname}`;
}

/** Codes already exchanged: a repeated loopback request would reuse a spent code. */
const handledCodes = new Set<string>();

function attachDesktopOAuth(client: SupabaseClient): void {
  if (!desktopBridge?.oauth) return;
  desktopBridge.oauth.onCallback(({ code, error }) => {
    if (error || !code) {
      const failure = error || 'missing authorization code';
      console.error('Desktop OAuth callback failed:', failure);
      for (const listener of desktopOAuthListeners) listener({ ok: false, error: failure });
      return;
    }
    if (handledCodes.has(code)) return;
    handledCodes.add(code);

    void (async () => {
      await restorePendingVerifiers();
      const flowId = pendingFlowId;
      let { error: exchangeError } = await client.auth.exchangeCodeForSession(code, flowId ? { flowId } : undefined);
      // A missing verifier is thrown before any network call, so a retry cannot
      // spend the code twice.
      if (exchangeError?.name === 'AuthPKCECodeVerifierMissingError') {
        await restorePendingVerifiers();
        ({ error: exchangeError } = await client.auth.exchangeCodeForSession(
          code,
          flowId ? { flowId } : undefined,
        ));
      }
      if (exchangeError?.name === 'AuthPKCECodeVerifierMissingError' && await exchangeWithSavedVerifier(code, client)) {
        exchangeError = null;
      }
      if (exchangeError) {
        console.error('Desktop OAuth session exchange failed:', exchangeError.message);
        for (const listener of desktopOAuthListeners) listener({ ok: false, error: exchangeError });
        return;
      }
      clearPendingVerifiers();
      handledCodes.clear();
      for (const listener of desktopOAuthListeners) listener({ ok: true });
    })();
  });
}

let clientPromise: Promise<SupabaseClient | null> | null = null;

async function createAuthClient(): Promise<SupabaseClient | null> {
  if (!authConfigured) return null;
  const { createClient } = await import('@supabase/supabase-js');
  const client = createClient(url as string, anonKey as string, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      flowType: 'pkce',
      ...(sessionStorage ? { storage: sessionStorage } : {}),
    },
  });
  attachDesktopOAuth(client);
  return client;
}

/**
 * Loads the Supabase SDK only when cloud auth, sync or storage is actually
 * needed. Local-only and demo workspaces never call this, so startup does not
 * download, parse or run the auth, database, storage and realtime clients.
 */
export function getAuthClient(): Promise<SupabaseClient | null> {
  if (!clientPromise) {
    clientPromise = createAuthClient().catch((error) => {
      clientPromise = null;
      throw error;
    });
  }
  return clientPromise;
}

export async function signInWithProvider(provider: AuthProvider): Promise<void> {
  const client = await getAuthClient();
  if (!client) throw new Error('Authentication is not configured.');
  const redirectTo = isNativeShell() ? NATIVE_OAUTH_REDIRECT : authRedirectTo();
  if (!redirectTo) throw new Error('Social sign-in needs the web app or a registered desktop callback.');

  const options = { redirectTo };

  if (desktopBridge?.oauth) {
    const { data, error } = await client.auth.signInWithOAuth({
      provider,
      options: { ...options, skipBrowserRedirect: true },
    });
    if (error) throw error;
    if (!data.url) throw new Error('The provider did not return a sign-in URL.');
    desktopBridge.oauth.openExternal(data.url);
    return;
  }

  // The iPhone shell opens the provider in the system authentication sheet,
  // because Google refuses its consent screen inside an embedded web view. The
  // PKCE verifier stays in this page's storage; only the code travels back.
  if (isNativeShell()) {
    const { data, error } = await client.auth.signInWithOAuth({
      provider,
      options: { ...options, skipBrowserRedirect: true },
    });
    if (error) throw error;
    if (!data.url) throw new Error('The provider did not return a sign-in URL.');

    const callback = new URL(await startNativeOAuth(data.url));
    const failure = callback.searchParams.get('error_description') || callback.searchParams.get('error');
    if (failure) throw new Error(failure);
    const code = callback.searchParams.get('code');
    if (!code) throw new Error('Sign-in did not return an authorization code.');

    const { error: exchangeError } = await client.auth.exchangeCodeForSession(code);
    if (exchangeError) throw exchangeError;
    return;
  }

  const { error } = await client.auth.signInWithOAuth({ provider, options });
  if (error) throw error;
}

/** Cloud sync is held back until an email/password account has confirmed its address. */
export function emailNeedsVerification(user: User | null): boolean {
  if (!user) return false;
  if (user.email_confirmed_at || user.confirmed_at) return false;
  return user.app_metadata?.provider !== 'google';
}

/** WebAuthn needs a secure hosted origin; the packaged Electron window loads a local file. */
export function passkeysSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (!window.location || window.location.protocol === 'file:' || !window.isSecureContext) return false;
  if (typeof window.PublicKeyCredential === 'undefined') return false;
  return typeof navigator.credentials?.create === 'function' && typeof navigator.credentials?.get === 'function';
}

/** Turn WebAuthn and Supabase passkey errors into messages a user can act on. */
export function passkeyErrorMessage(error: unknown): string {
  const source = error as { code?: unknown; message?: unknown } | null;
  const code = typeof source?.code === 'string' ? source.code : '';
  const raw = error instanceof Error
    ? error.message
    : typeof source?.message === 'string'
      ? source.message
      : 'The passkey request did not complete. Please try again.';

  if (code === 'passkey_disabled' || /passkey_disabled|passkeys? (?:is|are) not enabled/i.test(raw)) {
    return 'Passkey sign-in is not enabled for this project yet.';
  }
  if (code === 'too_many_passkeys' || /too_many_passkeys|maximum number of passkeys/i.test(raw)) {
    return 'This account has reached its passkey limit. Remove one before adding another.';
  }
  if (code === 'webauthn_credential_exists' || /already.*registered|credential_exists/i.test(raw)) {
    return 'This device already has a passkey for FinanceHub.';
  }
  if (code === 'webauthn_credential_not_found' || /credential_not_found|no passkey/i.test(raw)) {
    return 'No FinanceHub passkey was found on this device. Sign in with your password, then add a passkey in Account security.';
  }
  if (code === 'webauthn_challenge_expired' || /challenge.*expired/i.test(raw)) {
    return 'The passkey prompt expired. Try again.';
  }
  if (code === 'webauthn_verification_failed') {
    return 'The passkey could not be verified. Try again or use your password.';
  }
  if (code === 'ERROR_CEREMONY_ABORTED' || /not allowed|timed out|abort|cancel/i.test(raw)) {
    return 'The passkey prompt was cancelled or timed out.';
  }
  if (/browser does not support webauthn|webauthn.*not supported/i.test(raw)) {
    return 'This browser does not support passkeys. Use the hosted FinanceHub app in a supported browser.';
  }
  if (/relying party|registrable domain|invalid domain/i.test(raw)) {
    return 'Passkeys are registered for the FinanceHub domain. Open the hosted app at that address to use them.';
  }
  return raw;
}

export async function signInWithPasskey(): Promise<void> {
  const client = await getAuthClient();
  if (!client) throw new Error('Authentication is not configured.');
  if (!passkeysSupported()) throw new Error('This browser does not support passkeys.');
  const { error } = await client.auth.signInWithPasskey();
  if (error) throw error;
}

export async function endSession(): Promise<void> {
  const client = await getAuthClient();
  if (!client) return;
  const { error } = await client.auth.signOut();
  if (!error) return;
  // Clear the local session even if the network sign-out failed.
  await client.auth.signOut({ scope: 'local' });
  throw error;
}
