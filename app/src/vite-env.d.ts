/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
  readonly VITE_HOSTED_WEB?: string;
  readonly VITE_STORE_BUILD?: string;
  readonly VITE_VAPID_PUBLIC_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface DesktopSecureStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  /** Rebuild the local SQLite file to reclaim free space. Desktop app only. */
  compact?(): Promise<{ beforeBytes: number; afterBytes: number }>;
}

interface DesktopOAuthBridge {
  redirectUrl: string;
  openExternal(url: string): void;
  onCallback(callback: (payload: { code?: string | null; error?: string | null }) => void): () => void;
}

interface DesktopStarlingAccount {
  accountUid: string;
  defaultCategoryUid: string;
  name: string;
  accountType: string;
  currency: string;
  createdAt?: string;
}

interface DesktopStarlingFeedItem {
  feedItemUid?: string;
  status?: string;
  direction?: string;
  amount?: { currency?: string; minorUnits?: number } | null;
  transactionTime?: string;
  counterPartyName?: string;
  reference?: string;
  transactionType?: string;
}

interface DesktopStarlingResult<T> {
  ok: boolean;
  value?: T;
  error?: string;
}

interface DesktopStarlingBalance {
  currency?: string;
  clearedPence?: number | null;
  effectivePence?: number | null;
  pendingPence?: number | null;
  availablePence?: number | null;
}

interface DesktopStarlingBridge {
  status(): Promise<DesktopStarlingResult<{ hasToken: boolean; secureStorage: boolean }>>;
  saveToken(token: string): Promise<DesktopStarlingResult<{ hasToken: boolean; secureStorage: boolean }>>;
  forget(): Promise<DesktopStarlingResult<{ hasToken: boolean; secureStorage: boolean }>>;
  accounts(): Promise<DesktopStarlingResult<DesktopStarlingAccount[]>>;
  balance(params: { accountUid: string }): Promise<DesktopStarlingResult<DesktopStarlingBalance>>;
  transactions(params: {
    accountUid: string;
    categoryUid: string;
    min: string;
    max: string;
  }): Promise<DesktopStarlingResult<DesktopStarlingFeedItem[]>>;
}

interface DesktopAiResult<T> {
  ok: boolean;
  value?: T;
  error?: string;
}

interface Window {
  financeHubDesktop?: {
    secureStorage: DesktopSecureStorage;
    onBeforeClose(callback: () => void): () => void;
    closeReady(): void;
    oauth: DesktopOAuthBridge;
    bank?: { starling?: DesktopStarlingBridge };
    updater?: import('./update').DesktopUpdaterBridge;
    print?: import('./print').DesktopPrintBridge;
    windowsHello?: {
      status(): Promise<{ ok: boolean; value?: { supported: boolean; available: boolean; enabled: boolean; passphraseSaved?: boolean; reason?: string }; error?: string }>;
      verify(message: string): Promise<{ ok: boolean; value?: { ok: boolean; verified: boolean; reason: string; error?: string }; error?: string }>;
      relock(): Promise<{ ok: boolean; value?: { ok: boolean }; error?: string }>;
    };
    vaultPassphrase?: {
      read(): Promise<{ ok: boolean; value?: { state: 'ok'; passphrase: string } | { state: 'none' } | { state: 'locked' } | { state: 'disabled' }; error?: string }>;
      save(passphrase: string): Promise<{ ok: boolean; value?: { ok: boolean; error?: string }; error?: string }>;
      forget(): Promise<{ ok: boolean; value?: { ok: boolean; error?: string }; error?: string }>;
    };
    ai?: {
      status(live?: boolean, token?: string): Promise<DesktopAiResult<import('./aiClient').AiServiceStatus>>;
      chat(payload: unknown, token?: string): Promise<DesktopAiResult<{ text: string }>>;
      guess(payload: unknown, token?: string): Promise<DesktopAiResult<{ text: string }>>;
      brief(payload: unknown, token?: string): Promise<DesktopAiResult<{ text: string }>>;
      reset(payload: unknown, token?: string): Promise<DesktopAiResult<{ ok: boolean }>>;
    };
  };
}
