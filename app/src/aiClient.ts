/**
 * The app side of FinanceHub's own AI agent, hosted on camelRun.
 *
 * The browser never holds a camelRun key. It calls the same-origin Pages Function
 * at /api/ai/*; on Windows the Electron main process forwards the call, and on the
 * iPhone the shell's local server forwards it. All three paths keep the tenant key
 * off the device.
 */
import { parseAssistantReply, type AiReply } from './ai.ts';
import { parseGuessReply, type Guess, type GuessRequest } from './aiImport.ts';
import { getAuthClient } from './auth.ts';
import { isNativeShell } from './nativeShell.ts';
import { readPersistedValue, removePersistedValue, writePersistedValue } from './store.ts';
import type { WorkspaceMode } from './types.ts';

export const AI_WORKSPACE_KEY = 'financehub.ai.workspace.v1';
const LEGACY_AI_KEY_PREFIX = 'financehub.ai.v1:';
const WORKSPACE_PATTERN = /^local:[a-f0-9-]{8,64}$/i;

export interface AiServiceStatus {
  ready: boolean;
  signInRequired?: boolean;
  live?: boolean;
  reachable?: boolean;
  agent?: string;
  definition?: string;
  model?: string;
  provider?: string;
}

interface Envelope<T> {
  ok: boolean;
  value?: T;
  error?: string;
}

const workspaceCache = new Map<string, string>();

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * A stable, pseudonymous id for this workspace's camelRun agent. Cloud accounts
 * share one thread across their devices and prove their identity with the
 * Supabase session; local and demo workspaces each get their own random
 * device-local id so separate devices never share an agent.
 */
export async function aiWorkspace(userId: string, mode: WorkspaceMode): Promise<string> {
  if (mode === 'account' && userId && userId !== 'local') return `user:${userId}`;
  const cacheKey = `${mode}:${userId}`;
  const cached = workspaceCache.get(cacheKey);
  if (cached) return cached;
  const storageKey = `${AI_WORKSPACE_KEY}:${mode}`;
  const stored = await readPersistedValue(storageKey);
  if (stored && WORKSPACE_PATTERN.test(stored)) {
    workspaceCache.set(cacheKey, stored);
    return stored;
  }
  const created = `local:${randomId()}`;
  await writePersistedValue(storageKey, created);
  workspaceCache.set(cacheKey, created);
  return created;
}

/** Delete the OpenRouter key record kept by the old AI section on this device. */
export async function retireLegacyAiKey(userId: string): Promise<void> {
  await removePersistedValue(`${LEGACY_AI_KEY_PREFIX}${userId}`);
}

function localToken(): string {
  const source = (typeof window !== 'undefined' ? window : globalThis) as { __financehubLocalToken?: unknown };
  return typeof source.__financehubLocalToken === 'string' ? source.__financehubLocalToken : '';
}

function onLocalOrigin(): boolean {
  return typeof window !== 'undefined'
    && typeof window.location !== 'undefined'
    && /^http:\/\/127\.0\.0\.1:\d+$/.test(window.location.origin);
}

function errorMessage(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value : fallback;
}

type DesktopAiBridge = NonNullable<NonNullable<Window['financeHubDesktop']>['ai']>;

async function callDesktop<T>(
  action: (bridge: DesktopAiBridge) => Promise<Envelope<T>>,
): Promise<T> {
  const bridge = window.financeHubDesktop?.ai;
  if (!bridge) throw new Error('The FinanceHub agent bridge is not available.');
  let result: Envelope<T>;
  try {
    result = await action(bridge);
  } catch {
    throw new Error('The FinanceHub agent could not be reached from the Windows app.');
  }
  if (!result || result.ok !== true) {
    throw new Error(errorMessage(result?.error, 'The FinanceHub agent could not answer.'));
  }
  return result.value as T;
}

async function accessToken(): Promise<string | null> {
  try {
    const client = await getAuthClient();
    if (!client) return null;
    const { data } = await client.auth.getSession();
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}

async function requestAi<T>(
  path: 'status' | 'chat' | 'guess' | 'brief' | 'reset',
  options: { body?: unknown; live?: boolean; workspace?: string } = {},
): Promise<T> {
  const bodyRecord = options.body && typeof options.body === 'object' ? options.body as Record<string, unknown> : null;
  const workspace = options.workspace ?? (typeof bodyRecord?.workspace === 'string' ? bodyRecord.workspace : '');
  let token: string | null = null;
  if (workspace.startsWith('user:')) {
    token = await accessToken();
    if (!token) throw new Error('Sign in with your FinanceHub account to use the assistant.');
  }
  const desktop = typeof window !== 'undefined' ? window.financeHubDesktop?.ai : undefined;
  if (desktop) {
    if (path === 'status') return callDesktop<AiServiceStatus>((bridge) => bridge.status(Boolean(options.live), token ?? undefined)) as unknown as T;
    if (path === 'chat') return callDesktop<{ text: string }>((bridge) => bridge.chat(options.body, token ?? undefined)) as unknown as T;
    if (path === 'guess') return callDesktop<{ text: string }>((bridge) => bridge.guess(options.body, token ?? undefined)) as unknown as T;
    if (path === 'brief') return callDesktop<{ text: string }>((bridge) => bridge.brief(options.body, token ?? undefined)) as unknown as T;
    return callDesktop<{ ok: boolean }>((bridge) => bridge.reset(options.body, token ?? undefined)) as unknown as T;
  }

  const native = isNativeShell() && onLocalOrigin();
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (native) headers['X-FinanceHub-Token'] = localToken();
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const query = path === 'status' && options.live ? '?live=1' : '';
  let response: Response;
  try {
    response = await fetch(`/api/ai/${path}${query}`, {
      method: options.body === undefined ? 'GET' : 'POST',
      headers,
      ...(body === undefined ? {} : { body }),
      cache: 'no-store',
    });
  } catch {
    throw new Error('Could not reach the FinanceHub agent. Check the connection and try again.');
  }
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (native) {
    const envelope = payload && typeof payload === 'object' ? payload as Envelope<T> : null;
    if (envelope && envelope.ok === true) return envelope.value as T;
    throw new Error(errorMessage(envelope?.error, 'The FinanceHub agent could not answer.'));
  }
  const record = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : null;
  if (!response.ok) {
    throw new Error(errorMessage(record?.error, `The FinanceHub agent answered ${response.status}.`));
  }
  if (!record) throw new Error('The FinanceHub agent returned an unreadable reply.');
  return record as T;
}

export async function aiStatus(live = false, workspace = ''): Promise<AiServiceStatus> {
  if (workspace.startsWith('user:') && !(await accessToken())) {
    return {
      ready: false,
      signInRequired: true,
      agent: 'FinanceHub budget assistant',
      definition: 'financehub-budget-assistant',
      model: 'camelrun/default',
      provider: 'camelRun',
    };
  }
  const status = await requestAi<AiServiceStatus>('status', { live, workspace });
  return {
    ready: status?.ready === true,
    live: status?.live === true,
    reachable: status?.reachable === true,
    agent: typeof status?.agent === 'string' ? status.agent : 'FinanceHub budget assistant',
    definition: typeof status?.definition === 'string' ? status.definition : 'financehub-budget-assistant',
    model: typeof status?.model === 'string' ? status.model : 'camelrun/default',
    provider: typeof status?.provider === 'string' ? status.provider : 'camelRun',
  };
}

export async function askFinanceHubAgent(options: {
  workspace: string;
  question: string;
  snapshot: unknown;
}): Promise<AiReply> {
  const result = await requestAi<{ text?: unknown }>('chat', {
    workspace: options.workspace,
    body: {
      workspace: options.workspace,
      question: options.question,
      snapshot: options.snapshot,
    },
  });
  const text = typeof result?.text === 'string' ? result.text : '';
  if (!text.trim()) throw new Error('The FinanceHub agent returned no message.');
  return parseAssistantReply(text);
}

/**
 * Ask the hosted agent for a short written money brief. This is one stateless
 * pass (no conversation, no actions). Callers keep the local brief visible and
 * use this text only when it arrives.
 */
export async function askFinanceHubBrief(options: {
  workspace: string;
  snapshot: unknown;
  localBrief?: unknown;
}): Promise<string> {
  const result = await requestAi<{ text?: unknown }>('brief', {
    workspace: options.workspace,
    body: {
      workspace: options.workspace,
      snapshot: options.snapshot,
      ...(options.localBrief === undefined ? {} : { localBrief: options.localBrief }),
    },
  });
  let text = typeof result?.text === 'string' ? result.text.trim() : '';
  if (text.startsWith('{') || text.startsWith('```')) {
    try {
      const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
      const candidate = fenced ?? text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
      const parsed = JSON.parse(candidate) as { brief?: unknown; reply?: unknown };
      if (typeof parsed.brief === 'string') text = parsed.brief.trim();
      else if (typeof parsed.reply === 'string') text = parsed.reply.trim();
    } catch {
      // Plain text is expected; keep it as it came.
    }
  }
  text = text.replace(/\s+/g, ' ').trim().slice(0, 2000);
  if (!text) throw new Error('The FinanceHub agent returned no brief.');
  return text;
}

export async function askGuess(workspace: string, request: GuessRequest): Promise<Guess> {
  const result = await requestAi<{ text?: unknown }>('guess', {
    workspace,
    body: {
      workspace,
      system: request.system,
      user: request.user,
    },
  });
  const text = typeof result?.text === 'string' ? result.text : '';
  const guess = parseGuessReply(text, { categories: request.categories, accounts: request.accounts });
  if (!guess) throw new Error('The FinanceHub agent did not return usable suggestions.');
  return guess;
}

export async function clearFinanceHubAgent(workspace: string): Promise<void> {
  await requestAi<{ ok?: boolean }>('reset', { workspace, body: { workspace } });
}
