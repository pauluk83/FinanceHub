import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { advanceAsOfToToday, buildEngine } from '../../core/engine';
import { availableYears } from '../../core/yearRollover';
import { syncBillTransactions } from '../../core/billTransactions';
import { syncProviderPaymentsFromBills } from '../../core/providerBillLink';
import { pushViewHistory } from './viewHistory';
import { nextTheme, themeColor, themeLabel } from './themeOptions';
import { applyTheme } from './themeDom';
import { DEFAULT_THEME, readThemePreference, THEME_PREFERENCE_KEY, writeThemePreference } from './themePreference';
import { BrandMark } from './brandMark';
import { NavIcon } from './navIcons';
import type { Dataset, MonthLock } from '../../core/engine';
import {
  LOCAL_USER_ID,
  claimLocalBudget,
  hasAccountState,
  hasLocalBudget,
  loadStateWithStatus,
  removeLocalBudget,
  removePersistedValue,
  saveState,
  seedState,
  startEmptyCloudBudget,
  type LoadedState,
} from './store';
import { useCloudSync } from './useCloudSync';
import { useAutomaticBackup } from './useAutomaticBackup';
import type { LocalAccountControls, Theme, ViewProps } from './types';
import { MONTHS, MONTH_LONG, dateTimeUk, gbp, todayIso } from './format';
import { NAV_GROUP_TIPS, buildNav, defaultNavItems, phoneTabItems } from './nav';
import { providerDisplayName } from './providerSetup';
import { Badge } from './components';
import { APP_VERSION } from './version';
import { APP_BUILD } from './appBuild.generated';
import { scheduleNativeBudgetNotifications } from './nativeNotifications';
import {
  isDesktopShell,
  onDesktopNotificationOpen,
  scheduleDesktopBudgetNotifications,
} from './desktopNotifications';
// Screens load on demand so the first paint carries only the shell, the engine
// and the dashboard. The import lists stay explicit so a missing view fails the
// build rather than silently rendering an empty screen.
const Dashboard = lazy(() => import('./views/overview').then((m) => ({ default: m.Dashboard })));
const Income = lazy(() => import('./views/overview').then((m) => ({ default: m.Income })));
const MonthEnd = lazy(() => import('./views/overview').then((m) => ({ default: m.MonthEnd })));
const Monthly = lazy(() => import('./views/overview').then((m) => ({ default: m.Monthly })));
const Accounts = lazy(() => import('./views/money').then((m) => ({ default: m.Accounts })));
const Bills = lazy(() => import('./views/money').then((m) => ({ default: m.Bills })));
const Cards = lazy(() => import('./views/money').then((m) => ({ default: m.Cards })));
const People = lazy(() => import('./views/money').then((m) => ({ default: m.People })));
const Transactions = lazy(() => import('./views/money').then((m) => ({ default: m.Transactions })));
const Debts = lazy(() => import('./views/debts').then((m) => ({ default: m.Debts })));
const Savings = lazy(() => import('./views/savings').then((m) => ({ default: m.Savings })));
const ProviderView = lazy(() => import('./views/providers').then((m) => ({ default: m.ProviderView })));
const Rent = lazy(() => import('./views/providers').then((m) => ({ default: m.Rent })));
const Statements = lazy(() => import('./views/providers').then((m) => ({ default: m.Statements })));
const ChangelogView = lazy(() => import('./views/tools').then((m) => ({ default: m.ChangelogView })));
const AssistantView = lazy(() => import('./views/assistant').then((m) => ({ default: m.AssistantView })));
const GuidesView = lazy(() => import('./views/tools').then((m) => ({ default: m.GuidesView })));
const ImportView = lazy(() => import('./views/tools').then((m) => ({ default: m.ImportView })));
const SettingsView = lazy(() => import('./views/tools').then((m) => ({ default: m.SettingsView })));
const NetWorth = lazy(() => import('./views/netWorth').then((m) => ({ default: m.NetWorth })));
const CalendarView = lazy(() => import('./views/calendar').then((m) => ({ default: m.CalendarView })));
const Forecast = lazy(() => import('./views/forecast').then((m) => ({ default: m.Forecast })));
const Progress = lazy(() => import('./views/progress').then((m) => ({ default: m.Progress })));
const RulesView = lazy(() => import('./views/rules').then((m) => ({ default: m.RulesView })));
const Reports = lazy(() => import('./views/reports').then((m) => ({ default: m.Reports })));
const Evidence = lazy(() => import('./views/evidence').then((m) => ({ default: m.Evidence })));
const AppChangelogPage = lazy(() => import('./views/appChangelog').then((m) => ({ default: m.AppChangelogPage })));
const AppChangelogView = lazy(() => import('./views/appChangelog').then((m) => ({ default: m.AppChangelogView })));
const Holidays = lazy(() => import('./views/holidays').then((m) => ({ default: m.Holidays })));
const OnboardingView = lazy(() => import('./views/onboarding').then((m) => ({ default: m.OnboardingView })));
const DataHealthView = lazy(() => import('./views/health').then((m) => ({ default: m.DataHealthView })));
const NotificationsView = lazy(() => import('./views/notifications').then((m) => ({ default: m.NotificationsView })));
const PeoplePortalPage = lazy(() => import('./views/peoplePortal').then((m) => ({ default: m.PeoplePortalPage })));
const FeedbackDialog = lazy(() => import('./views/feedback').then((m) => ({ default: m.FeedbackDialog })));
import { PORTAL_FEEDBACK_EVENT, readFeedbackForOwner, refreshCloudPortalStatements, refreshPortalStatements, type PortalFeedback } from './portal';
import { authConfigured, emailNeedsVerification, endSession, getAuthClient, type Session } from './auth';
import { registerCurrentDevice } from './devices';
const LegalPage = lazy(() => import('./views/legal').then((m) => ({ default: m.LegalPage })));
import { legalRouteFromHash, type LegalDocId } from './legal';
import { AuthLoading } from './views/authLoading';
const EmailVerificationPage = lazy(() => import('./views/login').then((m) => ({ default: m.EmailVerificationPage })));
const LocalImportPrompt = lazy(() => import('./views/login').then((m) => ({ default: m.LocalImportPrompt })));
const LoginPage = lazy(() => import('./views/login').then((m) => ({ default: m.LoginPage })));
const ModeChooser = lazy(() => import('./views/login').then((m) => ({ default: m.ModeChooser })));
const RecoveryPage = lazy(() => import('./views/login').then((m) => ({ default: m.RecoveryPage })));
import { BlockedStatePage } from './views/recovery';
import { HOSTED_WEB } from './runtime';
import { clearHostedCache, hostedClearBlocked, readPersistedValue } from './store';
import { DEMO_USER_ID, demoState } from './demo';
const FirstRunTour = lazy(() => import('./tour').then((m) => ({ default: m.FirstRunTour })));
import { t } from './i18n';
import { useLocale } from './useLocale';
import type { EncryptedVault, UnlockedVault } from './vault';
import { sealVault, unlockVault } from './vault';
import { readAppLock, writeAppLock } from './appLockStore';
import type { AppLockConfig } from './appLock';
import {
  forgetStoredVaultPassphrase, lockIdleMinutes, readStoredVaultPassphrase, readWindowsHelloPreference,
  relockWindowsHello, verifyWindowsHello, windowsHelloAvailable, windowsHelloSupported, writeWindowsHelloPreference,
} from './windowsHello';
import { appendAudit, diffRecords } from '../../core/audit';
import { buildBudgetNotifications, unreadBudgetNotifications } from '../../core/notifications';
const AppLockScreen = lazy(() => import('./views/appLock').then((m) => ({ default: m.AppLockScreen })));
import { useToday } from './useToday';
import {
  isNativeShell, onNativeAdd, onNativeFile, onNativeFileError, onNativeLinkError, onNativeLockChange,
  onNativeNavigate, onShellError, readNativeVaultPassphrase, readPendingNativeAdd, readPendingNativeFile,
  type NativeIncomingFile,
} from './nativeShell';
import { queueIncomingImport } from './incomingImport';
import { queueQuickAdd, type QuickAddDraft } from './quickAdd';
import { onPrintFailure } from './print';
import { starterSetupActive, subscribeStarterDraft } from './starterSetup';
import { PhoneMore } from './phoneMore';
const BridgeShell = lazy(() => import('./bridge/BridgeShell').then((m) => ({ default: m.BridgeShell })));
import { BRIDGE_PREFERENCE_KEY, readBridgeChoice, writeBridgeChoice } from './bridge/bridgeMode';

// Hovering or focusing a menu item starts its screen download before the click,
// so moving between sections is instant without loading every screen up front.
const VIEW_PREFETCH: Record<string, () => Promise<unknown>> = {
  dashboard: () => import('./views/overview'),
  setup: () => import('./views/onboarding'),
  monthly: () => import('./views/overview'),
  income: () => import('./views/overview'),
  monthEnd: () => import('./views/overview'),
  netWorth: () => import('./views/netWorth'),
  calendar: () => import('./views/calendar'),
  forecast: () => import('./views/forecast'),
  progress: () => import('./views/progress'),
  reports: () => import('./views/reports'),
  evidence: () => import('./views/evidence'),
  rules: () => import('./views/rules'),
  transactions: () => import('./views/money'),
  accounts: () => import('./views/money'),
  cards: () => import('./views/money'),
  people: () => import('./views/money'),
  bills: () => import('./views/money'),
  debts: () => import('./views/debts'),
  savings: () => import('./views/savings'),
  holidays: () => import('./views/holidays'),
  rent: () => import('./views/providers'),
  statements: () => import('./views/providers'),
  water: () => import('./views/providers'),
  councilTax: () => import('./views/providers'),
  parkXmas: () => import('./views/providers'),
  pureCremation: () => import('./views/providers'),
  ovo: () => import('./views/providers'),
  o2: () => import('./views/providers'),
  virgin: () => import('./views/providers'),
  import: () => import('./views/tools'),
  health: () => import('./views/health'),
  alerts: () => import('./views/notifications'),
  settings: () => import('./views/tools'),
  appChangelog: () => import('./views/appChangelog'),
  changelog: () => import('./views/tools'),
  assistant: () => import('./views/assistant'),
  guides: () => import('./views/tools'),
};

function prefetchView(id: string): void {
  if (typeof navigator !== 'undefined' && (navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
  const load = VIEW_PREFETCH[id];
  if (load) void load().catch(() => {});
}

const SUBTITLES: Record<string, string> = {
  setup: 'First-run setup, templates and clean-start help — ongoing changes live in Settings',
  dashboard: 'Year-to-date position, balances and model checks',
  monthly: 'One month at a time — locked months are read-only',
  income: 'PIP and Universal Credit dates, amounts and target-year totals',
  monthEnd: 'Confirm the month, reconcile balances and lock the snapshot',
  transactions: 'Every movement, with transfer and refund treatment',
  accounts: 'Bank accounts, targets and ledger balances',
  cards: 'Credit limits, balances and utilisation',
  people: 'Lent, repaid and owed to you',
  bills: 'Bill definitions, link sheets, overrides and one-off changes',
  debts: 'Loans, credit and agreements: balances, payments and due dates',
  savings: 'Savings and ISA accounts: balances, targets and regular contributions',
  holidays: 'Trips, dates, payments and booking details',
  rent: 'Weekly charges, monthly payment, running balance',
  water: 'Thames Water statement and payment plan',
  councilTax: 'Council Tax charges and direct debits',
  parkXmas: 'Park Xmas savings plan',
  pureCremation: 'Pure Cremation plan',
  ovo: 'Ovo Energy statements and payments',
  o2: 'O2 contract history',
  virgin: 'Virgin Media contract history',
  statements: 'Filtered account statement with running balance',
  import: 'Bank CSV import → review → append (never auto-post)',
  health: 'Read-only integrity checks across accounts, imports, providers, bills, locks, sync and backups',
  alerts: 'In-app bill and balance alerts, with read state kept in the budget',
  settings: 'The single source of truth for every screen',
  changelog: 'Your budget history — bills, balances, people and month-end figures',
  appChangelog: 'What changed in each build, with the build id and installer download',
  guides: 'The full user guide with the month-end and new-year workflows',
  netWorth: 'Bank accounts, savings, assets, cards and debts — and the recorded trend',
  reports: 'Category and tag spending, twelve-month trend and report-only targets',
  evidence: 'Printable and Excel evidence packs for provider disputes, month closes and benefits',
  calendar: 'Bills, income, debts and holidays by day, with safe-to-spend',
  rules: 'Review-only import rules: categories and tags, never a balance change',
};

type ChangeSummary = {
  signature: string;
  description: string;
  title?: string;
  details?: string[];
};

function monthLockLabel(key: string) {
  const [year, month] = key.split('-').map(Number);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return key;
  return `${MONTH_LONG[month - 1]} ${year}`;
}

function monthLockDetails(lock: MonthLock): string[] {
  const accounts = lock.accounts ?? [];
  const cards = lock.cards ?? [];
  const people = lock.people ?? [];
  const bills = lock.bills;
  const details = [
    `Totals — Income ${gbp(lock.incomePence)} · Expenses ${gbp(lock.expensesPence)} · Net ${gbp(lock.netPence, { sign: true })} · Owed ${gbp(lock.owedPence)}`,
    `Accounts — ${accounts.length ? accounts.map((account) => `${account.name} ${gbp(account.balancePence)}`).join(' · ') : 'none'}`,
    `Card balances — ${cards.length ? cards.map((card) => `${card.name} ${gbp(card.balancePence)}`).join(' · ') : 'none'}`,
    `Owed by people — ${people.length ? people.map((person) => `${person.shortName} ${gbp(person.balancePence)}`).join(' · ') : 'none'}`,
  ];
  if (!bills) details.push('Bills — not recorded in this snapshot');
  else if (bills.length === 0) details.push('Bills — none scheduled');
  else {
    const total = bills.reduce((sum, bill) => sum + bill.amountPence, 0);
    details.push(`Bills — ${gbp(total)} total: ${bills.map((bill) => `${bill.name} ${gbp(bill.amountPence)}`).join(' · ')}`);
  }
  if (!lock.providers) details.push('Provider balances — not recorded in this snapshot');
  else if (lock.providers.length === 0) details.push('Provider balances — none loaded');
  else {
    details.push(`Provider balances — ${lock.providers.map((provider) => `${provider.name} ${gbp(provider.balancePence)} (${provider.statementRef})`).join(' · ')}`);
  }
  if (lock.note?.trim()) details.push(`Note — ${lock.note.trim()}`);
  return details;
}

function detailedMonthLockChange(before: Dataset, after: Dataset): ChangeSummary | null {
  const beforeLocks = before.monthLocks ?? {};
  const afterLocks = after.monthLocks ?? {};
  const changed = Object.keys(afterLocks).filter((key) => JSON.stringify(beforeLocks[key]) !== JSON.stringify(afterLocks[key]));
  const removed = Object.keys(beforeLocks).filter((key) => !afterLocks[key]);
  if (changed.length + removed.length !== 1) return null;
  const key = changed[0] ?? removed[0];
  if (!key) return null;
  const label = monthLockLabel(key);
  const lock = (changed.length ? afterLocks[key] : beforeLocks[key]) as MonthLock | undefined;
  if (changed.length) {
    return {
      signature: `Month locks:${key}:${lock?.lockedAt ?? 'locked'}`,
      title: `Month end closed — ${label}`,
      description: 'Balances, accounts and bills were recorded with the lock.',
      details: lock ? monthLockDetails(lock) : undefined,
    };
  }
  return {
    signature: `Month locks:${key}:unlock`,
    title: `Month end reopened — ${label}`,
    description: 'The saved month-end snapshot was removed; the month recalculates live.',
    details: lock ? monthLockDetails(lock) : undefined,
  };
}

function changeSummary(before: Dataset, after: Dataset): ChangeSummary | null {
  // Only a month-end close writes its own detailed history entry. Ordinary
  // edits used to serialize every budget section here just to check for month
  // locks; the month-lock comparison alone is all this needs.
  return detailedMonthLockChange(before, after);
}

function appendChangeLog(dataset: Dataset, summary: ChangeSummary) {
  if (!dataset.changelog) dataset.changelog = [];
  const at = Date.now();
  const previous = dataset.changelog.find((entry: any) => entry.auto && entry.signature === summary.signature && Number.isFinite(Date.parse(entry.at)) && at - Date.parse(entry.at) < 15000);
  if (previous) {
    previous.date = todayIso();
    previous.at = new Date(at).toISOString();
    previous.sheetCell = summary.title ?? 'Budget change';
    previous.description = summary.description;
    if (summary.details) previous.details = summary.details;
    else delete previous.details;
    return;
  }
  dataset.changelog.unshift({
    date: todayIso(),
    sheetCell: summary.title ?? 'Budget change',
    description: summary.description,
    ...(summary.details ? { details: summary.details } : {}),
    signature: summary.signature,
    auto: true,
    at: new Date(at).toISOString(),
  });
}

function isTyping(el: EventTarget | null) {
  return el instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName);
}

/** The catalogue labels carry a leading glyph; the theme button draws its own dot. */
function themeOptionText(label: string) {
  return label.replace(/^[^\p{L}\p{N}]+\s+/u, '');
}

type AppUser = { id: string; email: string | null; local: boolean };

function syncStatusLabel(sync: { enabled: boolean; phase: string; pending: number; conflicts: number; message?: string }) {
  if (!sync.enabled) return { label: 'Saved locally', tone: '', title: 'Saved in this local workspace' };
  if (sync.phase === 'conflict') {
    return {
      label: `Conflict saved${sync.conflicts > 1 ? ` (${sync.conflicts})` : ''}`,
      tone: 'warn',
      title: sync.message ?? 'Both versions are retained in the conflict queue',
    };
  }
  if (sync.phase === 'error') {
    return { label: 'Sync paused', tone: 'danger', title: sync.message ?? 'Changes remain queued locally' };
  }
  if (sync.phase === 'offline') {
    return { label: 'Offline · queued', tone: 'warn', title: sync.message ?? 'Changes will sync when the network returns' };
  }
  if (sync.phase === 'syncing') return { label: 'Syncing…', tone: 'live', title: 'Syncing with the cloud' };
  if (sync.pending > 0) return { label: `Saved locally · ${sync.pending} pending`, tone: 'warn', title: 'Waiting to push changes to the cloud' };
  if (sync.phase === 'synced') return { label: 'Synced', tone: 'live', title: 'Cloud workspace is up to date' };
  return { label: 'Ready to sync', tone: 'warn', title: 'Cloud sync is ready' };
}

const LOCAL_USER: AppUser = { id: LOCAL_USER_ID, email: null, local: true };
const STORAGE_MODE_KEY = 'financehub.storage-mode.v1';
const LEGACY_LOCAL_KEY = 'financehub.local-mode.v1';

type StorageMode = 'cloud' | 'local';

function readStorageMode(): StorageMode | null {
  // The hosted build is always a cloud workspace: it has no mode chooser and never
  // stores a device-only budget.
  if (HOSTED_WEB) return 'cloud';
  try {
    const saved = localStorage.getItem(STORAGE_MODE_KEY);
    if (saved === 'cloud' || saved === 'local') return saved;
    if (localStorage.getItem(LEGACY_LOCAL_KEY) === '1') return 'local';
  } catch {
    /* localStorage may be unavailable; fall through to the chooser */
  }
  return null;
}

const NAV_COLLAPSED_KEY = 'financehub.nav.collapsed.v1';

/**
 * Collapsed sidebar sections are a device preference like the theme: they say
 * nothing about the budget, so they never enter the dataset or the changelog.
 */
function readCollapsedNav(): string[] {
  try {
    const saved = JSON.parse(window.localStorage.getItem(NAV_COLLAPSED_KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function writeCollapsedNav(groups: string[]) {
  try {
    window.localStorage.setItem(NAV_COLLAPSED_KEY, JSON.stringify(groups));
  } catch {
    /* a blocked store just shows the sections open again */
  }
}

/** The phone shell, used for the bottom tabs and the phone layout. */
function usePhoneShell(): boolean {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 720px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 720px)');
    const onChange = () => setPhone(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return phone;
}

/**
 * The iPhone shell follows the Dynamic Type setting by zooming the whole page
 * (`pageZoom` in FinanceWebView), but WebKit keeps the layout viewport at the
 * full screen size while it draws the page that much larger. At any text size
 * above the system default the bottom and right edges therefore fell off the
 * screen: the tab bar's labels were cut by the home indicator and every
 * right-hand card lost its edge. The native shell publishes the zoom before
 * the bundle runs, and the shell divides by it so the page fits again.
 */
function nativePageZoom(): number {
  const value = (window as unknown as { __financeHubPageZoom?: number }).__financeHubPageZoom;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 1) return 1;
  return value;
}

/**
 * The web view's own size, published by the iPhone shell. WebKit can hand the
 * page a layout viewport larger than the view it paints in (the safe-area
 * insets get added to it), so a shell measured from the page's viewport pushed
 * the tab bar below the bottom edge and the right-hand cards off the side. The
 * native size, already divided by the page zoom, is the truth to lay out in.
 */
function nativeViewSize(): { width: number; height: number } | null {
  const size = (window as unknown as { __financeHubViewSize?: { w?: number; h?: number } }).__financeHubViewSize;
  if (!size || typeof size.w !== 'number' || typeof size.h !== 'number') return null;
  if (!Number.isFinite(size.w) || !Number.isFinite(size.h) || size.w <= 0 || size.h <= 0) return null;
  return { width: size.w, height: size.h };
}

/**
 * iOS lays a full-bleed WKWebView out in a viewport taller than the screen (the
 * status-bar inset is added on top of it), so `100dvh` pushed the phone shell's
 * bottom edge — and the tab bar with it — below the visible screen. Where the
 * native shell can report its size that drives the shell; in a browser the
 * visual viewport is the part actually on screen.
 */
function useShellHeight(): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    const root = document.documentElement;
    const apply = () => {
      const native = nativeViewSize();
      const zoom = nativePageZoom();
      root.style.setProperty('--phone-page-zoom', String(zoom));
      if (native) {
        root.style.setProperty('--phone-viewport-h', `${Math.round(native.height)}px`);
        root.style.setProperty('--phone-viewport-w', `${Math.round(native.width)}px`);
        return;
      }
      root.style.removeProperty('--phone-viewport-w');
      if (!viewport) return;
      // Pinch-zoom and the on-screen keyboard shrink the visual viewport, but
      // neither moves the shell's edges; keep the last real height for those.
      if (viewport.scale > 1.01) return;
      if (window.innerHeight - viewport.height > 120) return;
      // The screen is the last word on how tall the phone is, in case this
      // WebKit build reports the visual viewport as the taller layout one, and
      // the zoom turns the layout height into the height actually on screen.
      const screen = window.screen?.height || viewport.height;
      root.style.setProperty('--phone-viewport-h', `${Math.round(Math.min(viewport.height, screen) / zoom)}px`);
    };
    apply();
    viewport?.addEventListener('resize', apply);
    // A text-size change rewrites the zoom and asks for a fresh measurement.
    window.addEventListener('resize', apply);
    window.addEventListener('orientationchange', apply);
    return () => {
      viewport?.removeEventListener('resize', apply);
      window.removeEventListener('resize', apply);
      window.removeEventListener('orientationchange', apply);
    };
  }, []);
}

interface FinanceHubProps {
  user: AppUser;
  onSignOut: () => void;
  localAccount?: LocalAccountControls;
  demo?: boolean;
  onChooseWorkspace: (mode: 'account' | 'local') => void;
  onOpenDemo?: () => void;
}

interface FinanceHubBoot {
  loaded: LoadedState;
  appLock: AppLockConfig | null;
  helloEnabled: boolean;
}

/**
 * Storage answers asynchronously on every transport (the DPAPI-backed value
 * store in the desktop app, sealed records in the hosted build), so the
 * workspace boots through this gate: the budget, the app lock and the Hello
 * preference load in parallel, and nothing renders until all three answer.
 * While loading, the neutral auth spinner shows — locked content is never
 * flashed on screen.
 */
function FinanceHub({ user, onSignOut, localAccount, demo = false, onChooseWorkspace, onOpenDemo }: FinanceHubProps) {
  const deviceOnly = !demo && user.local;
  const helloDevice = !demo && windowsHelloSupported();
  const [boot, setBoot] = useState<FinanceHubBoot | null>(
    demo ? { loaded: { state: demoState(), status: 'ok' }, appLock: null, helloEnabled: false } : null,
  );
  useEffect(() => {
    if (demo) return;
    let live = true;
    setBoot(null);
    void (async () => {
      try {
        const [loaded, appLock, helloEnabled] = await Promise.all([
          loadStateWithStatus(user.id),
          deviceOnly ? readAppLock() : null,
          helloDevice ? readWindowsHelloPreference() : false,
        ]);
        if (live) setBoot({ loaded, appLock, helloEnabled });
      } catch {
        // loadStateWithStatus already maps unreadable storage to its blocked
        // screen; this only covers a failure outside it, and stays read-only.
        if (live) {
          setBoot({
            loaded: {
              state: seedState(),
              status: 'blocked',
              message: 'Device storage could not be read. Editing and saving are disabled so no existing budget is overwritten.',
            },
            appLock: null,
            helloEnabled: false,
          });
        }
      }
    })();
    return () => { live = false; };
  }, [demo, user.id, deviceOnly, helloDevice]);
  if (!boot) return <AuthLoading />;
  // A key is only allowed on DOM elements in this codebase, so the remount
  // boundary is a layout-transparent div: a workspace change rebuilds all
  // of the state below from the freshly loaded budget.
  return (
    <div key={demo ? 'demo' : user.id} style={{ display: 'contents' }}>
      <FinanceHubLoaded
        user={user}
        onSignOut={onSignOut}
        localAccount={localAccount}
        demo={demo}
        onChooseWorkspace={onChooseWorkspace}
        onOpenDemo={onOpenDemo}
        boot={boot}
      />
    </div>
  );
}

function FinanceHubLoaded({ user, onSignOut, localAccount, demo = false, onChooseWorkspace, onOpenDemo, boot }: FinanceHubProps & { boot: FinanceHubBoot }) {
  const loaded = boot.loaded;
  const [state, setState] = useState(() => {
    const dataset = structuredClone(loaded.state.dataset);
    const next = syncBillTransactions(dataset) ? { ...loaded.state, dataset } : loaded.state;
    // A theme chosen on this device wins over a budget synced from elsewhere:
    // appearance is a device preference, not budget data.
    const deviceTheme = readThemePreference();
    return deviceTheme ? { ...next, theme: deviceTheme } : next;
  });
  const withDeviceTheme = (next: typeof state): typeof state => {
    const theme = readThemePreference();
    return theme ? { ...next, theme } : next;
  };
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(loaded.state.savedAt ?? null);
  const [recoveryNotice, setRecoveryNotice] = useState(
    loaded.status === 'recovered'
      ? loaded.message ?? 'The saved budget could not be read. FinanceHub recovered the last known-good copy.'
      : null,
  );
  const [view, setView] = useState(() => (
    (!demo && starterSetupActive(user.id)) || (state.dataset.accounts.length === 0 && state.dataset.transactions.length === 0)
      ? 'setup'
      : 'dashboard'
  ));
  // The starter wizard owns its draft; this flag mirrors the draft so the
  // sidebar keeps Setup reachable while setup is unfinished and hides it when
  // the wizard finishes or the user switches to the full guided setup.
  const [starterActive, setStarterActive] = useState(() => !demo && starterSetupActive(user.id));
  useEffect(() => {
    const refresh = () => setStarterActive(!demo && starterSetupActive(user.id));
    refresh();
    const off = subscribeStarterDraft(refresh);
    window.addEventListener('storage', refresh);
    return () => { off(); window.removeEventListener('storage', refresh); };
  }, [user.id, demo]);
  const viewRef = useRef(view);
  const [viewHistory, setViewHistory] = useState<string[]>([]);
  useEffect(() => { viewRef.current = view; }, [view]);
  /** A user move between sections; one Back press returns to where they were. */
  const navigate = (next: string) => {
    const previous = viewRef.current;
    if (next !== previous) {
      setViewHistory((history) => pushViewHistory(history, previous, next));
      viewRef.current = next;
    }
    setView(next);
  };
  const goBack = () => {
    const previous = viewHistory[viewHistory.length - 1];
    if (!previous) return;
    setViewHistory((history) => history.slice(0, -1));
    viewRef.current = previous;
    setView(previous);
  };
  const [navTip, setNavTip] = useState<{ label: string; text: string; top: number; left: number } | null>(null);
  const [month, setMonth] = useState(() => Number(state.dataset.settings.asOfDate.slice(5, 7)) || 11);
  // The year being viewed is separate from the configured target year, so
  // history and imported later years can be inspected without rolling over.
  const [activeYear, setActiveYear] = useState(() => state.dataset.settings.targetYear);
  // The keyboard and the bridge strip share one month rule: December steps into
  // January of the next year, and January steps back into December.
  const monthRef = useRef(month);
  monthRef.current = month;
  const yearRef = useRef(activeYear);
  yearRef.current = activeYear;
  const stepMonth = (delta: -1 | 1) => {
    const next = monthRef.current + delta;
    if (next < 1) { setMonth(12); setActiveYear(yearRef.current - 1); }
    else if (next > 12) { setMonth(1); setActiveYear(yearRef.current + 1); }
    else setMonth(next);
  };
  const [toast, setToast] = useState<string | null>(null);
  // The first-run tour shows once per workspace; the done flag is device-local
  // like the theme, because it says nothing about the budget.
  const tourKey = `financehub.tour.v1.${demo ? 'demo' : user.id}`;
  const [tourOpen, setTourOpen] = useState(() => {
    try { return window.localStorage.getItem(tourKey) !== 'done'; } catch { return false; }
  });
  const closeTour = () => {
    setTourOpen(false);
    try { window.localStorage.setItem(tourKey, 'done'); } catch { /* a blocked store just shows the tour again next time */ }
  };
  const [feedbackTab, setFeedbackTab] = useState<'send' | 'inbox' | null>(null);
  const [feedbackItems, setFeedbackItems] = useState<PortalFeedback[]>(() => readFeedbackForOwner(user.id));
  const [palette, setPalette] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // The bar has room for four sections and More. A swipe up on it opens the
  // sheet listing the rest, so the sidebar's other sections are one gesture
  // away instead of a trip through search.
  const tabSwipeY = useRef<number | null>(null);
  const [collapsedNav, setCollapsedNav] = useState<string[]>(readCollapsedNav);
  // The icon rail is a device preference like the collapsed sections: it says
  // nothing about the budget, so it never enters the dataset or the changelog.
  const [rail, setRail] = useState(() => {
    try { return window.localStorage.getItem('financehub.rail.v1') === '1'; } catch { return false; }
  });
  // The bridge is a second shell for the same budget. It is a device choice
  // like the theme, so it never enters the dataset or the changelog.
  const [bridge, setBridge] = useState(() => readBridgeChoice() === 'bridge');
  const toggleRail = () => {
    setRail((current) => {
      const next = !current;
      try { window.localStorage.setItem('financehub.rail.v1', next ? '1' : '0'); } catch { /* a blocked store just reopens the full sidebar */ }
      return next;
    });
  };
  const [paletteViewport, setPaletteViewport] = useState<{ top: number; height: number; keyboard: boolean } | null>(null);
  // iOS pins `position: fixed` to the layout viewport, so the keyboard covers the
  // bottom of the palette. Sizing the backdrop to the visual viewport keeps the
  // input and the list above the keyboard, and the visible Back/Home/Close row
  // means a menu that gets stuck is one tap from closed.
  useEffect(() => {
    if (!palette) { setPaletteViewport(null); return; }
    const viewport = window.visualViewport;
    if (!viewport) return;
    // A visual viewport much shorter than the window is the on-screen keyboard:
    // the panel then drops the room it keeps for the tab bar, which the keyboard
    // covers anyway, so the list fills the space instead of stopping short.
    const native = nativeViewSize();
    const update = () => setPaletteViewport({
      top: native ? 0 : viewport.offsetTop / nativePageZoom(),
      height: native ? native.height : viewport.height / nativePageZoom(),
      keyboard: window.innerHeight - viewport.height > 120,
    });
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, [palette]);

  // A section change (including the phone's back button) leaves the More sheet
  // behind, so it never covers the view it just opened.
  useEffect(() => { setMoreOpen(false); }, [view]);

  useEffect(() => {
    if (!palette) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setPalette(false); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [palette]);
  const openPalette = () => {
    setMoreOpen(false);
    setPalette(true);
  };
  const toggleNavGroup = (group: string) => {
    setCollapsedNav((current) => {
      const next = current.includes(group) ? current.filter((entry) => entry !== group) : [...current, group];
      writeCollapsedNav(next);
      return next;
    });
  };
  const [saveError, setSaveError] = useState<string | null>(null);
  const [vaultSession, setVaultSession] = useState<UnlockedVault | null>(null);
  // The PIN lock and Windows Hello are device-only: never offered in the demo or
  // an account workspace.
  const deviceOnly = !demo && user.local;
  // Windows Hello is offered in every desktop workspace, including a signed-in
  // cloud one: it protects this device and the vault stored on it. The PIN lock
  // stays device-only because it is a screen barrier for a local copy.
  const helloDevice = !demo && windowsHelloSupported();
  const [appLock, setAppLockState] = useState<AppLockConfig | null>(() => (deviceOnly ? boot.appLock : null));
  const [helloAvailable, setHelloAvailable] = useState<boolean | null>(null);
  const [helloEnabled, setHelloEnabledState] = useState(() => helloDevice && boot.helloEnabled);
  const [appLocked, setAppLocked] = useState(() => (deviceOnly && Boolean(boot.appLock))
    || (helloDevice && boot.helloEnabled));

  useEffect(() => {
    if (!helloDevice) return;
    let live = true;
    void windowsHelloAvailable().then((available) => { if (live) setHelloAvailable(available); });
    return () => { live = false; };
  }, [helloDevice]);

  // Locking ends the verification window: a PIN unlock afterwards must not hand
  // back a passphrase that an earlier Hello check released.
  useEffect(() => {
    if (appLocked) void relockWindowsHello();
  }, [appLocked]);

  const setHelloEnabled = (enabled: boolean) => {
    void (async () => {
      try {
        await writeWindowsHelloPreference(enabled);
      } catch {
        notify('The Windows Hello preference could not be saved on this device');
        return;
      }
      setHelloEnabledState(enabled);
      if (!enabled) {
        void forgetStoredVaultPassphrase();
        setAppLocked(Boolean(appLock));
      }
    })();
  };

  const helloUnlock = async () => {
    const result = await verifyWindowsHello('Unlock FinanceHub');
    return result.verified;
  };

  // iPhone shell: Face ID (or the device passcode) has already been answered
  // before the web view is visible, and the Keychain holds the vault passphrase.
  // So the vault reopens with the app, instead of asking for the passphrase.
  const shellVaultUnlock = isNativeShell();
  const [shellUnlockTick, setShellUnlockTick] = useState(0);
  const vaultCiphertext = state.vault?.ciphertext ?? null;
  // Windows mirrors the iPhone Keychain: once Hello has opened the app, a
  // passphrase kept behind it reopens the vault without a second prompt. It is
  // tried once per unlock, so the vault's own Lock button is not undone a moment
  // later by this effect.
  const helloVaultTried = useRef(false);
  useEffect(() => {
    if (appLocked) helloVaultTried.current = false;
  }, [appLocked]);
  useEffect(() => {
    const vault = state.vault;
    if (!helloEnabled || appLocked || vaultSession || !vault || helloVaultTried.current) return;
    helloVaultTried.current = true;
    let live = true;
    void readStoredVaultPassphrase().then(async (stored) => {
      if (!live || stored.state !== 'ok') return;
      try {
        const session = await unlockVault(vault, stored.passphrase);
        if (live) setVaultSession(session);
      } catch {
        // Re-keyed elsewhere: the vault stays locked behind its passphrase.
      }
    });
    return () => { live = false; };
  }, [helloEnabled, appLocked, vaultSession, vaultCiphertext]);

  useEffect(() => {
    const vault = state.vault;
    if (!shellVaultUnlock || vaultSession || !vault) return;
    let live = true;
    void readNativeVaultPassphrase().then(async (passphrase) => {
      if (!live || !passphrase) return;
      try {
        const session = await unlockVault(vault, passphrase);
        if (live) setVaultSession(session);
      } catch {
        // Re-encrypted with a passphrase this Keychain entry does not hold.
      }
    });
    return () => { live = false; };
  }, [shellVaultUnlock, vaultSession, vaultCiphertext, shellUnlockTick]);

  // The iPhone app lock covers the whole screen with Face ID, so the credential
  // vault stays open behind it: sealing it as well would ask for the passphrase
  // again on every return to the app for no extra protection. An unlock still
  // reopens a vault the Keychain holds, which is what a reload needs.
  useEffect(() => onNativeLockChange((lockedNow) => {
    if (!lockedNow) {
      setShellUnlockTick((tick) => tick + 1);
      return;
    }
    setPalette(false);
    setNavTip(null);
    setFeedbackTab(null);
  }), []);
  const phoneShell = usePhoneShell();
  const blocked = loaded.status === 'blocked';
  const stateRef = useRef(state);
  stateRef.current = state;
  const sync = useCloudSync({
    enabled: !user.local && !blocked,
    userId: user.id,
    state,
    onRestoreLocal: (next) => setState(withDeviceTheme(next)),
    onRemoteState: (next) => {
      // Keep this device's appearance when a cloud pull brings another theme.
      next = withDeviceTheme(next);
      setState(() => {
        const dataset = structuredClone(next.dataset);
        return syncBillTransactions(dataset) ? { ...next, dataset } : next;
      });
      // A vault changed on another device must be unlocked again here.
      setVaultSession((current) =>
        current && next.vault?.ciphertext !== stateRef.current.vault?.ciphertext ? null : current,
      );
      // A fresh browser opens on the blank hosted seed. Once the first cloud pull
      // arrives, move an untouched setup screen to the real budget.
      setView((current) =>
        current === 'setup' && !starterSetupActive(user.id) && (next.dataset.accounts.length > 0 || next.dataset.transactions.length > 0)
          ? 'dashboard'
          : current,
      );
    },
  });
  const syncRef = useRef(sync);
  syncRef.current = sync;

  // Re-render the shell when the language changes in Settings.
  useLocale();
  const today = useToday();
  // Warm the two most-used screens once the current screen is idle, so the
  // first move to the log or month-end does not wait for a chunk download.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
    const run = () => { prefetchView('transactions'); prefetchView('monthEnd'); };
    const requestIdle = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    const handle = requestIdle ? requestIdle(run, { timeout: 4000 }) : window.setTimeout(run, 1500);
    return () => {
      const cancelIdle = (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (cancelIdle && requestIdle) cancelIdle(handle);
      else window.clearTimeout(handle);
    };
  }, []);
  const engine = useMemo(() => buildEngine(state.dataset, { today }), [state.dataset, today]);
  // The clock can pass midnight while the app stays open. useToday checks the
  // local date and time, so move the saved As-Of date forward with it and keep
  // the balance, paid ticks and saved budget on the new day.
  useEffect(() => {
    if (demo) return;
    setState((prev) => {
      const dataset = structuredClone(prev.dataset);
      return advanceAsOfToToday(dataset, today) ? { ...prev, dataset } : prev;
    });
  }, [today, demo]);
  const yearOptions = useMemo(() => availableYears(state.dataset), [state.dataset]);
  useEffect(() => {
    if (!yearOptions.includes(activeYear)) setActiveYear(state.dataset.settings.targetYear);
  }, [yearOptions, activeYear, state.dataset.settings.targetYear]);

  useEffect(() => {
    writeThemePreference(state.theme);
    applyTheme(state.theme);
  }, [state.theme]);

  // A theme changed in another tab should update this open budget too. The auth
  // screen has its own listener because it renders before FinanceHub mounts.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_PREFERENCE_KEY && event.key !== null) return;
      const theme = readThemePreference() ?? DEFAULT_THEME;
      setState((prev) => (prev.theme === theme ? prev : { ...prev, theme }));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // A second window that switches the interface re-renders this one too.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== BRIDGE_PREFERENCE_KEY && event.key !== null) return;
      setBridge(readBridgeChoice() === 'bridge');
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    const refresh = () => setFeedbackItems(readFeedbackForOwner(user.id));
    refresh();
    window.addEventListener(PORTAL_FEEDBACK_EVENT, refresh);
    window.addEventListener('storage', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener(PORTAL_FEEDBACK_EVENT, refresh);
      window.removeEventListener('storage', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [user.id]);

  // A provider removed from the budget can leave its view open. A menu item that
  // is merely hidden is still a real page — the dashboard tiles link to it — so
  // only a page that no longer exists sends you back to the first menu item.
  useEffect(() => {
    if (view === 'setup' || blocked) return;
    const exists = defaultNavItems(state.dataset).some((item) => item.id === view);
    if (!exists) {
      const nav = buildNav(state.dataset, {
        hideSetup: state.dataset.accounts.length > 0 || state.dataset.transactions.length > 0,
      });
      // The dead page must not come back on Back.
      setViewHistory([]);
      setView(nav[0]?.items[0]?.id ?? 'dashboard');
    }
  }, [state.dataset, view, blocked]);

  useEffect(() => {
    if (blocked || demo) return;
    const t = window.setTimeout(() => {
      void (async () => {
        const result = await saveState(state, user.id);
        if (result.ok) {
          setSaveError(null);
          setLastSavedAt(result.savedAt ?? new Date().toISOString());
          refreshPortalStatements(user.id, state.dataset);
          if (!user.local) void refreshCloudPortalStatements(user.id, state.dataset);
        } else {
          setSaveError(result.message ?? 'Local storage is unavailable.');
        }
      })();
    }, 200);
    return () => window.clearTimeout(t);
  }, [state, user.id, blocked, demo]);

  useEffect(() => {
    if (blocked || demo) return;
    const flush = () => {
      void (async () => {
        const result = await saveState(stateRef.current, user.id);
        if (result.ok) syncRef.current.flush(stateRef.current);
      })();
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
    };
  }, [blocked, user.id, demo]);

  useEffect(() => {
    const bridge = window.financeHubDesktop;
    if (!bridge?.onBeforeClose) return;
    return bridge.onBeforeClose(() => {
      if (blocked || demo) {
        bridge.closeReady();
        return;
      }
      // The window must not wait forever: it closes once the save settles,
      // or after a short grace period, whichever comes first — exactly once.
      void Promise.race([
        (async () => {
          const result = await saveState(stateRef.current, user.id);
          if (result.ok) syncRef.current.flush(stateRef.current);
        })(),
        new Promise((resolve) => window.setTimeout(resolve, 2500)),
      ]).then(
        () => bridge.closeReady(),
        () => bridge.closeReady(),
      );
    });
  }, [blocked, user.id, demo]);

  // Records this install in the account's device list, and refreshes last-seen hourly.
  useEffect(() => {
    if (user.local || demo || !authConfigured) return;
    let disposed = false;
    const touch = () => {
      if (disposed) return;
      void registerCurrentDevice().catch(() => { /* Settings → Account shows the reason */ });
    };
    touch();
    const timer = window.setInterval(touch, 60 * 60 * 1000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [user.local, user.id, demo]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
        return;
      }
      if (e.key === 'Escape') setPalette(false);
      if (isTyping(e.target)) return;
      // A dialog owns the keyboard while it is open: the tour, feedback, the
      // lock screen and the palette each close on Escape and use Tab themselves.
      if (document.querySelector('[role="dialog"]')) return;
      // A bare slash opens the same menu as Ctrl+K, the way most modern
      // desktop apps do; it is ignored while a field has focus.
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setPalette(true);
        return;
      }
      if (e.key === '[') stepMonth(-1);
      if (e.key === ']') stepMonth(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Real activity restarts the idle window; a hidden or background window still
  // locks, because the check compares elapsed wall-clock time.
  const lockAfterMinutes = lockIdleMinutes(appLock);
  useEffect(() => {
    if ((!appLock && !helloEnabled) || appLocked || demo) return;
    let lastActivity = Date.now();
    const bump = () => { lastActivity = Date.now(); };
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'mousemove'] as const;
    for (const name of events) window.addEventListener(name, bump, { passive: true });
    const timer = window.setInterval(() => {
      if (Date.now() - lastActivity < lockAfterMinutes * 60_000) return;
      setAppLocked(true);
      setVaultSession(null);
      setPalette(false);
    }, 10_000);
    return () => {
      for (const name of events) window.removeEventListener(name, bump);
      window.clearInterval(timer);
    };
  }, [appLock, helloEnabled, appLocked, demo, lockAfterMinutes]);

  const notify = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast((current) => (current === message ? null : current)), 2800);
  };

  const setBridgeMode = (on: boolean) => {
    if (!writeBridgeChoice(on ? 'bridge' : 'standard')) notify('The interface choice could not be saved on this device');
    setBridge(on);
  };

  // The iPhone shell writes exports and report PDFs itself, so a failure there
  // can only come back through here; without it the button looks inert.
  useEffect(() => onShellError(notify), []);
  // Same for the Windows PDF writer, which answers long after the click.
  useEffect(() => onPrintFailure(notify), []);

  // A CSV sent from Files, Mail or another app's share sheet, plus the Home Screen
  // quick actions, arrive through the iPhone shell. A cold start parks the file on
  // the window, so it is collected here before the Import view mounts.
  useEffect(() => {
    const open = (file: NativeIncomingFile) => {
      queueIncomingImport(file);
      setView('import');
      notify(`Opened ${file.name} in Import`);
    };
    const openAdd = (draft: QuickAddDraft) => {
      queueQuickAdd(draft);
      setView('transactions');
    };
    const boot = readPendingNativeFile();
    if (boot) open(boot);
    const bootAdd = readPendingNativeAdd();
    if (bootAdd) openAdd(bootAdd);
    const offFile = onNativeFile(open);
    const offFileError = onNativeFileError(notify);
    const offAdd = onNativeAdd(openAdd);
    const offLinkError = onNativeLinkError(notify);
    const offNavigate = onNativeNavigate((target) => {
      if (target === 'transactions' || target === 'import' || target === 'reports') setView(target);
    });
    return () => { offFile(); offFileError(); offAdd(); offLinkError(); offNavigate(); };
  }, []);

  useAutomaticBackup({
    userId: user.id,
    ds: state.dataset,
    enabled: !demo && !blocked && (state.dataset.accounts.length > 0 || state.dataset.transactions.length > 0),
    notify,
  });

  const openFeedback = (tab: 'send' | 'inbox' = 'inbox') => setFeedbackTab(tab);

  // The lock is device-local, so a failed write must not pretend the PIN is on.
  const setAppLock = (next: AppLockConfig | null) => {
    void (async () => {
      let saved = false;
      try {
        saved = await writeAppLock(next);
      } catch {
        saved = false;
      }
      if (!saved) {
        notify('The app lock could not be saved on this device');
        return;
      }
      setAppLockState(next);
      if (!next) setAppLocked(false);
    })();
  };

  const lockNow = () => {
    if (!appLock && !helloEnabled) return;
    setAppLocked(true);
    // A locked app must not leave provider credentials unlocked in memory.
    setVaultSession(null);
    setPalette(false);
    setNavTip(null);
    setFeedbackTab(null);
  };

  const update = (mutator: (dataset: typeof state.dataset) => void) => {
    if (blocked) return;
    setState((prev) => {
      const dataset = structuredClone(prev.dataset);
      mutator(dataset);
      syncBillTransactions(dataset);
      // A plan's payment and its bill are one amount, so a change on either screen
      // is reflected on the other before the change is recorded or saved.
      syncProviderPaymentsFromBills(dataset);
      // Record the before/after of each changed record at the single mutation
      // boundary. Generated bill rows are excluded by diffRecords.
      const audit = diffRecords(prev.dataset, dataset);
      if (audit.length > 0) appendAudit(dataset, audit);
      const summary = changeSummary(prev.dataset, dataset);
      if (summary) appendChangeLog(dataset, summary);
      return { ...prev, dataset };
    });
  };

  const setTheme = (theme: Theme) => {
    if (blocked) return;
    writeThemePreference(theme);
    setState((prev) => ({ ...prev, theme }));
  };

  const setVault = (vault: EncryptedVault | null) => {
    if (blocked) return;
    setState((prev) => ({ ...prev, vault }));
  };

  // The AI section now uses the FinanceHub agent hosted on camelRun. Remove the
  // OpenRouter key record the previous assistant kept on this device.
  useEffect(() => {
    // Clear any key left by the old AI section without loading the AI chunk.
    void removePersistedValue(`financehub.ai.v1:${user.id}`).catch(() => {});
  }, [user.id]);

  const manualSync = async () => {
    if (blocked || user.local || !sync.enabled || sync.phase === 'syncing') return;
    const result = await saveState(stateRef.current, user.id);
    if (!result.ok) {
      setSaveError(result.message ?? 'Local storage is unavailable.');
      return;
    }
    setSaveError(null);
    setLastSavedAt(result.savedAt ?? new Date().toISOString());
    sync.flush(stateRef.current);
    void sync.syncNow();
  };

  if (appLocked && (appLock || helloEnabled)) {
    return (
      <Suspense fallback={<AuthLoading />}>
        <AppLockScreen
          config={appLock}
          helloAvailable={helloAvailable}
          helloEnabled={helloEnabled}
          vault={state.vault ?? null}
          onHelloUnlock={helloUnlock}
          onUnlocked={() => setAppLocked(false)}
          onRemoved={() => {
            if (appLock) void setAppLock(null);
            else { setHelloEnabled(false); setAppLocked(false); }
          }}
        />
      </Suspense>
    );
  }

  if (blocked) {
    return (
      <BlockedStatePage
        userId={user.id}
        isLocal={user.local}
        message={loaded.message ?? null}
        onSignOut={onSignOut}
      />
    );
  }

  // The phone companion edits the same budget as the desktop: every mutation
  // still funnels through update(), so the save, audit and changelog paths match.
  const props: ViewProps = {
    ds: state.dataset,
    engine,
    month,
    setMonth,
    year: activeYear,
    setYear: setActiveYear,
    availableYears: yearOptions,
    update,
    theme: state.theme,
    setTheme,
    notify,
    go: navigate,
    userId: user.id,
    userEmail: localAccount?.email ?? user.email,
    isLocal: user.local,
    lastSavedAt,
    lastSyncedAt: sync.lastSyncedAt ?? null,
    signOut: onSignOut,
    workspace: demo ? 'demo' : user.local ? 'local' : 'account',
    chooseWorkspace: onChooseWorkspace,
    localAccount,
    vault: state.vault ?? null,
    appLock,
    setAppLock,
    windowsHello: helloDevice
      ? { available: helloAvailable === true, enabled: helloEnabled, setEnabled: setHelloEnabled }
      : undefined,
    lockNow,
    vaultSession,
    setVault,
    setVaultSession,
    feedbackItems,
    openFeedback,
    syncConflicts: sync.conflictList,
    resolveSyncConflict: sync.resolveConflict,
    exportSyncConflict: sync.exportConflict,
    purgeSyncConflicts: sync.purgeConflicts,
    syncHealth: sync.enabled ? { phase: sync.phase, pending: sync.pending, message: sync.message, lastSyncedAt: sync.lastSyncedAt } : undefined,
    onOpenDemo,
    bridgeMode: bridge,
    setBridgeMode,
  };

  // Keep Setup in the menu while the starter wizard is unfinished, even after
  // the main account has been added, so the user can return to finish it.
  const setupHidden = !starterActive
    && (state.dataset.accounts.length > 0 || state.dataset.transactions.length > 0);
  const visibleNav = buildNav(state.dataset, { hideSetup: setupHidden });
  // The bar's sections and their order come from the budget's menu layout, so a
  // phone can put the pages it uses on the bar and the rest stay in More.
  const phoneTabs = phoneTabItems(state.dataset, { hideSetup: setupHidden });
  const phoneTabIds = phoneTabs.map((tab) => tab.id);
  const phoneMoreSections = visibleNav
    .map((group) => ({ ...group, items: group.items.filter((item) => !phoneTabIds.includes(item.id)) }))
    .filter((group) => group.items.length > 0);
  const allItems = visibleNav.flatMap((group) => group.items);
  // A page opened from a dashboard tile can be a hidden menu item; the header
  // still names it rather than falling back to the first visible item.
  const current = allItems.find((item) => item.id === view)
    ?? defaultNavItems(state.dataset).find((item) => item.id === view)
    ?? allItems[0]
    ?? { id: 'dashboard', label: 'Dashboard', icon: '' };
  const currentGroup = visibleNav.find((group) => group.items.some((item) => item.id === view))?.group
    ?? defaultNavItems(state.dataset).find((item) => item.id === view)?.group;
  const locked = engine.monthlySummary(activeYear, month).locked;
  // The same condition guards the standard top bar and the bridge panel.
  const canLockNow = Boolean((deviceOnly && appLock) || helloEnabled);
  // The bridge's telemetry panel reads the same engine as the dashboard, so the
  // two can never disagree about the month.
  const bridgeTelemetry = useMemo(() => {
    // The standard interface never shows the panel, so it never pays for it.
    if (!bridge) return null;
    const summary = engine.monthlySummary(activeYear, month);
    const board = engine.dashboard(activeYear, month);
    return {
      income: summary.incomePence,
      expenses: summary.expensesPence,
      net: summary.netPence,
      ytdNet: engine.yearToDate(activeYear, month).netPence,
      accounts: board.totalAccountBalancePence,
      owed: board.totalOwedPence,
      cardUse: board.cardUtilisation,
      bills: board.bills.length,
      billsDue: board.billsTotalPence,
      locked: summary.locked,
    };
  }, [bridge, engine, activeYear, month]);
  const syncBadge = saveError
    ? { label: 'Not saved', tone: 'danger', title: `Changes are not being saved. ${saveError}` }
    : syncStatusLabel(sync);
  const feedbackUnread = feedbackItems.filter((item) => !item.readAt).length;
  const budgetNotifications = buildBudgetNotifications(state.dataset, engine);
  const notificationUnread = unreadBudgetNotifications(state.dataset, budgetNotifications).length;
  // Phone alerts ride on the same derived notifications; the sender records each
  // alert once, so a re-render or a second tab cannot push it again.
  const pushSignature = budgetNotifications.map((notification) => notification.id).join('|');
  useEffect(() => {
    void import('./push').then((m) => m.deliverPushAlerts(budgetNotifications)).catch(() => {});
    // The ids are the identity of this alert set; the array itself is new each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pushSignature]);

  // WKWebView cannot receive Web Push, so on iPhone the shell holds the same
  // alerts as local notifications and iOS shows them with the app closed.
  useEffect(() => {
    if (!isNativeShell()) return;
    void scheduleNativeBudgetNotifications(budgetNotifications);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pushSignature]);

  // Windows toasts. The main process holds the clock, so a minimised or hidden
  // window still gets its 09:00 bill alert; a tap reopens the app on that view.
  useEffect(() => {
    if (!isDesktopShell()) return;
    void scheduleDesktopBudgetNotifications(budgetNotifications);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pushSignature]);

  useEffect(() => onDesktopNotificationOpen((target) => setView(target)), []);

  const showNavTip = (event: { currentTarget: HTMLElement }, label: string, text: string) => {
    if (!text) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setNavTip({
      label,
      text,
      top: Math.min(Math.max(rect.top - 4, 8), window.innerHeight - 100),
      left: Math.min(rect.right + 10, window.innerWidth - 290),
    });
  };
  const hideNavTip = () => setNavTip(null);

  const renderView = () => {
    switch (view) {
      case 'dashboard': return <Dashboard {...props} />;
      case 'setup': return <OnboardingView {...props} />;
      case 'monthly': return <Monthly {...props} />;
      case 'income': return <Income {...props} />;
      case 'monthEnd': return <MonthEnd {...props} />;
      case 'netWorth': return <NetWorth {...props} />;
      case 'calendar': return <CalendarView {...props} />;
      case 'forecast': return <Forecast {...props} />;
      case 'progress': return <Progress {...props} />;
      case 'reports': return <Reports {...props} />;
      case 'evidence': return <Evidence {...props} />;
      case 'rules': return <RulesView {...props} />;
      case 'transactions': return <Transactions {...props} />;
      case 'accounts': return <Accounts {...props} />;
      case 'cards': return <Cards {...props} />;
      case 'people': return <People {...props} />;
      case 'bills': return <Bills {...props} />;
      case 'debts': return <Debts {...props} />;
      case 'savings': return <Savings {...props} />;
      case 'holidays': return <Holidays {...props} />;
      case 'rent': return <Rent {...props} />;
      case 'statements': return <Statements {...props} />;
      case 'import': return <ImportView {...props} />;
      case 'health': return <DataHealthView {...props} />;
      case 'alerts': return <NotificationsView {...props} />;
      case 'settings': return <SettingsView {...props} />;
      case 'appChangelog': return <AppChangelogView {...props} />;
      case 'changelog': return <ChangelogView {...props} />;
      case 'assistant': return <AssistantView {...props} />;
      case 'guides': return <GuidesView {...props} />;
      case 'water': return <ProviderView {...props} provider="water" title={providerDisplayName(state.dataset, 'water')} subtitle="Thames Water — monthly plan" />;
      case 'councilTax': return <ProviderView {...props} provider="councilTax" title={providerDisplayName(state.dataset, 'councilTax')} subtitle="Charges, payments and running balance" />;
      case 'parkXmas': return <ProviderView {...props} provider="parkXmas" title={providerDisplayName(state.dataset, 'parkXmas')} subtitle="Savings plan and withdrawals" />;
      case 'pureCremation': return <ProviderView {...props} provider="pureCremation" title={providerDisplayName(state.dataset, 'pureCremation')} subtitle="Monthly plan" />;
      case 'ovo': return <ProviderView {...props} provider="ovo" title={providerDisplayName(state.dataset, 'ovo')} subtitle="Statement periods and payments" />;
      case 'o2': return <ProviderView {...props} provider="o2" title={providerDisplayName(state.dataset, 'o2')} subtitle="Contract bills year by year" />;
      case 'virgin': return <ProviderView {...props} provider="virgin" title={providerDisplayName(state.dataset, 'virgin')} subtitle="Contract bills year by year" />;
      default: return <Dashboard {...props} />;
    }
  };

  const notices = (
    <>
      {demo && (
        <div className="notice info demo-banner" role="status">
          <span><strong>Demo workspace.</strong> Sample data only — nothing is saved to your account.</span>
          <button className="btn ghost sm" onClick={() => navigate('setup')}>Open setup</button>
        </div>
      )}
      {recoveryNotice && (
        <div className="notice warn" role="status" style={{ margin: '12px 18px 0', display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ flex: 1 }}>
            <strong>Recovered the last known-good copy.</strong>{' '}
            {recoveryNotice}
          </span>
          <button className="btn ghost sm" onClick={() => setRecoveryNotice(null)}>Dismiss</button>
        </div>
      )}
      {saveError && (
        <div className="notice danger" role="alert" style={{ margin: '12px 18px 0' }}>
          <strong>Changes are not being saved.</strong>{' '}
          {saveError} Keep this window open and resolve device storage before closing.
        </div>
      )}
    </>
  );

  const viewPanel = (
    <div className="view" key={view}>
      <Suspense fallback={<div className="muted" style={{ padding: 18 }}>Loading {current.label}…</div>}>
        {renderView()}
      </Suspense>
    </div>
  );

  return (
    <div className={bridge ? 'app bridge' : rail ? 'app rail' : 'app'} data-view={view} data-group={currentGroup ?? 'deck'}>
      {navTip && (
        <div className="nav-tooltip" role="tooltip" style={{ top: navTip.top, left: navTip.left }}>
          <strong>{navTip.label}</strong>
          <span>{navTip.text}</span>
        </div>
      )}
      {bridge ? (
        <Suspense fallback={<AuthLoading />}>
        <BridgeShell
          nav={visibleNav}
          currentId={current.id}
          currentLabel={current.label}
          onNavigate={navigate}
          onBack={goBack}
          hasHistory={viewHistory.length > 0}
          month={month}
          year={activeYear}
          years={yearOptions}
          setYear={setActiveYear}
          onStepMonth={stepMonth}
          telemetry={bridgeTelemetry!}
          status={syncBadge}
          unread={notificationUnread}
          onSearch={openPalette}
          onAlerts={() => navigate('alerts')}
          onSettings={() => navigate('settings')}
          onFeedback={demo ? undefined : () => setFeedbackTab(feedbackUnread > 0 ? 'inbox' : 'send')}
          feedbackUnread={feedbackUnread}
          onExit={() => setBridgeMode(false)}
          onLock={canLockNow ? lockNow : undefined}
          skipLabel={t('a11y.skip')}
          version={APP_VERSION}
        >
          {notices}
          {viewPanel}
        </BridgeShell>
        </Suspense>
      ) : (
        <>
      <aside className="sidebar">
        <div className="sidebar-brand">
          <div className="brand">
            <BrandMark />
            <div className="brand-text">
              <div className="brand-title">FinanceHub™</div>
              <div className="brand-sub">Income &amp; Expenses Planner</div>
            </div>
            <button
              type="button"
              className="rail-toggle"
              onClick={toggleRail}
              aria-expanded={!rail}
              aria-label={rail ? 'Expand the sidebar' : 'Collapse the sidebar to icons'}
              title={rail ? 'Expand the sidebar' : 'Collapse the sidebar to icons'}
            >
              <span aria-hidden="true">{rail ? '»' : '«'}</span>
            </button>
          </div>
          <div className="deck-line" title={`Build ${APP_BUILD.buildId} · built ${APP_BUILD.builtAt.slice(0, 10)}`}>
            <span className="deck-pulse" aria-hidden="true" />
            <span>build {APP_BUILD.buildId}</span>
            <span className="deck-ver">{APP_BUILD.builtAt.slice(0, 10)}</span>
          </div>
        </div>
        <nav className="nav" aria-label="Sections">
          {visibleNav.map((group) => {
            const collapsed = collapsedNav.includes(group.group);
            const listId = `nav-group-${group.group.toLowerCase()}`;
            return (
              <div className={`nav-group ${collapsed ? 'is-collapsed' : ''}`} key={group.group}>
                <button
                  type="button"
                  className="nav-group-title"
                  onClick={() => toggleNavGroup(group.group)}
                  aria-expanded={!collapsed}
                  aria-controls={listId}
                  onMouseEnter={(event) => showNavTip(event, group.group, NAV_GROUP_TIPS[group.group])}
                  onMouseLeave={hideNavTip}
                  onBlur={hideNavTip}
                >
                  <span>{group.group}</span>
                  <span className="nav-chevron" aria-hidden><NavIcon name="chevron" /></span>
                </button>
                <div className="nav-group-items" id={listId}>
                  {group.items.map((item) => (
                    <button
                      key={item.id}
                      className={`nav-item ${view === item.id ? 'active' : ''}`}
                      onClick={() => { navigate(item.id); hideNavTip(); }}
                      onMouseEnter={(event) => { prefetchView(item.id); showNavTip(event, item.label, item.tip); }}
                      onMouseLeave={hideNavTip}
                      onFocus={(event) => { prefetchView(item.id); showNavTip(event, item.label, item.tip); }}
                      onBlur={hideNavTip}
                      aria-current={view === item.id ? 'page' : undefined}
                    >
                      <span className="nav-icon" aria-hidden><NavIcon name={item.id} /></span>
                      <span className="nav-label">{item.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </nav>
        <div className={`sidebar-account ${user.local ? 'is-local' : ''} ${localAccount ? 'has-account' : ''}`}>
          <div className="sidebar-user">
            <span className="avatar" aria-hidden="true">
              {(demo ? 'Demo data only' : localAccount?.email ?? user.email ?? 'Local workspace').trim().charAt(0).toUpperCase()}
            </span>
            <div className="sidebar-identity">
              <span>{demo ? 'Sample workspace' : user.local ? (localAccount ? 'Local workspace · account' : 'Local workspace') : 'Signed in as'}</span>
              <strong title={demo ? 'Demo data only' : localAccount?.email ?? user.email ?? undefined}>
                {demo ? 'Demo data only' : user.local ? (localAccount?.email ?? 'This device') : user.email ?? 'Account'}
              </strong>
            </div>
          </div>
          {localAccount ? (
            <div className="sidebar-account-actions">
              <button
                className="btn ghost sm"
                onClick={localAccount.onSync}
                disabled={!localAccount.canSync}
                title={localAccount.canSync ? 'Upload this local budget to the signed-in account' : 'The account already has a saved budget; use Exit'}
              >Sync</button>
              <button className="btn ghost sm" onClick={localAccount.onExit} title="Open the signed-in cloud workspace without uploading local data">Exit</button>
              <button className="btn ghost sm" onClick={localAccount.onLogout}>Log out</button>
            </div>
          ) : (
            <div className="sidebar-account-actions">
              {!user.local && (
                <button
                  className="btn ghost sm"
                  onClick={() => { if (sync.phase === 'error') sync.retry(); else void manualSync(); }}
                  disabled={!sync.enabled || sync.phase === 'syncing'}
                  title={sync.enabled ? (sync.phase === 'error' ? 'Try the cloud sync again' : 'Sync this cloud budget now') : 'Cloud sync is not available'}
                >
                  {sync.phase === 'syncing' ? 'Syncing…' : sync.phase === 'error' ? 'Retry sync' : 'Sync'}
                </button>
              )}
              <button className="btn ghost sm" onClick={onSignOut}>{demo ? 'Exit demo' : user.local ? 'Use an account' : 'Sign out'}</button>
            </div>
          )}
        </div>
        <div className="sidebar-foot">
          <span className="sync-foot" title={syncBadge.title}>
            <span className={`save-dot ${syncBadge.tone}`} />{syncBadge.label}
          </span>
          <span className="sync-foot-time" title={sync.enabled ? 'Time of the last successful cloud sync' : 'Time this device last saved the budget'}>
            {sync.enabled
              ? `Last sync ${sync.lastSyncedAt ? dateTimeUk(sync.lastSyncedAt) : 'not yet'}`
              : `Last saved ${lastSavedAt ? dateTimeUk(lastSavedAt) : 'not yet'}`}
          </span>
        </div>
      </aside>

      <div className="main">
        <a className="skip-link" href="#main">{t('a11y.skip')}</a>
        <header className="topbar" data-view={current.id} data-group={currentGroup ?? 'deck'}>
          <div className="topbar-left">
            {viewHistory.length > 0 && (
              <button
                className="btn ghost icon-btn back-button"
                type="button"
                onClick={goBack}
                aria-label="Back to the previous section"
                title="Back to the previous section"
              >
                <NavIcon name="back" />
              </button>
            )}
            <h1 className="view-title">{current.label}</h1>
            <p className="view-sub">
              {currentGroup && <span className="view-crumb">{currentGroup}</span>}
              <span className="view-sub-text">{SUBTITLES[view] ?? 'FinanceHub'}</span>
            </p>
          </div>
          <div className="topbar-right">
            <div className="period-control" role="group" aria-label="Period being viewed">
              <select
                className="month-select year-picker"
                aria-label="Viewing year"
                value={activeYear}
                onChange={(e) => setActiveYear(Number(e.target.value))}
                title={`Viewing ${activeYear}; the target year is ${state.dataset.settings.targetYear}`}
              >
                {yearOptions.map((option) => (
                  <option value={option} key={option}>{option}</option>
                ))}
              </select>
              <select
                className="month-select month-picker"
                aria-label="Viewing month"
                value={month}
                onChange={(e) => setMonth(Number(e.target.value))}
              >
                {MONTHS.map((m, i) => (
                  <option value={i + 1} key={m}>{m} {activeYear}</option>
                ))}
              </select>
            </div>
            <span className="topbar-status">
              <Badge tone={locked ? 'amber' : 'green'}>{locked ? '🔒 Locked' : '● Open'}</Badge>
            </span>
            <span className="topbar-divider" aria-hidden="true" />
            <button
              className="btn ghost icon-btn palette-trigger"
              onClick={openPalette}
              title="Open the menu (Ctrl+K or /)"
              aria-label="Open the menu"
            >
              <NavIcon name="search" />
            </button>
            <button
              className="btn theme-toggle"
              onClick={() => setTheme(nextTheme(state.theme))}
              aria-label={`Switch to ${nextTheme(state.theme)} theme`}
              title={`Switch to ${nextTheme(state.theme)} theme`}
            >
              <span className="theme-dot" style={{ background: themeColor(nextTheme(state.theme)) }} aria-hidden="true" />
              {themeOptionText(themeLabel(nextTheme(state.theme)))}
            </button>
            {canLockNow && (
              <button
                className="btn ghost icon-btn"
                onClick={lockNow}
                title={`Lock FinanceHub now (also locks after ${lockAfterMinutes} minutes idle)`}
                aria-label="Lock FinanceHub"
              >
                <NavIcon name="lock" />
              </button>
            )}
            <button
              className="btn ghost icon-btn"
              type="button"
              onClick={() => navigate('alerts')}
              title={`${notificationUnread} unread bill or balance alert${notificationUnread === 1 ? '' : 's'}`}
              aria-label={`Notifications${notificationUnread ? `, ${notificationUnread} unread` : ''}`}
            >
              <NavIcon name="alerts" />
              {notificationUnread > 0 && <span className="feedback-count">{notificationUnread > 9 ? '9+' : notificationUnread}</span>}
            </button>
            {!demo && (
              <button
                className="btn ghost icon-btn feedback-trigger"
                type="button"
                onClick={() => setFeedbackTab(feedbackUnread > 0 ? 'inbox' : 'send')}
                title="Feedback & suggestions"
                aria-label={`Feedback and suggestions${feedbackUnread ? `, ${feedbackUnread} unread` : ''}`}
              >
                <NavIcon name="feedback" />
                {feedbackUnread > 0 && (
                  <span className="feedback-count" aria-hidden="true">
                    {feedbackUnread > 9 ? '9+' : feedbackUnread}
                  </span>
                )}
              </button>
            )}
          </div>
        </header>

        <main className="content" id="main" tabIndex={-1}>
          {notices}
          {viewPanel}
        </main>
      </div>

      {phoneShell && (
        <nav
          className="mobile-tabs"
          aria-label="Phone sections"
          onTouchStart={(event) => { tabSwipeY.current = event.touches[0]?.clientY ?? null; }}
          onTouchEnd={(event) => {
            const from = tabSwipeY.current;
            tabSwipeY.current = null;
            const to = event.changedTouches[0]?.clientY;
            if (from == null || to == null) return;
            if (from - to > 24) setMoreOpen(true);
          }}
        >
          {phoneTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`mobile-tab ${view === tab.id ? 'active' : ''}`}
              onClick={() => navigate(tab.id)}
              aria-current={view === tab.id ? 'page' : undefined}
            >
              <span className="mobile-tab-icon" aria-hidden><NavIcon name={tab.id} /></span>
              <span>{tab.label}</span>
            </button>
          ))}
          <button
            type="button"
            className={`mobile-tab ${moreOpen ? 'active' : ''}`}
            onClick={() => setMoreOpen(true)}
            aria-label="More sections"
            aria-expanded={moreOpen}
          >
            <span className="mobile-tab-icon" aria-hidden><NavIcon name="more" /></span>
            <span>More</span>
          </button>
        </nav>
      )}

      {phoneShell && moreOpen && (
        <PhoneMore
          sections={phoneMoreSections}
          current={view}
          onNavigate={(id) => { setMoreOpen(false); navigate(id); }}
          onClose={() => setMoreOpen(false)}
        />
      )}
        </>
      )}

      {palette && (
        <div
          className="palette-backdrop"
          data-keyboard={paletteViewport?.keyboard ? 'true' : undefined}
          onMouseDown={() => setPalette(false)}
          style={paletteViewport ? { top: paletteViewport.top, height: paletteViewport.height, bottom: 'auto' } : undefined}
        >
          <div className="palette" role="dialog" aria-modal="true" aria-label="Menu" onMouseDown={(e) => e.stopPropagation()}>
            <div className="palette-head">
              <button className="btn ghost sm" type="button" onClick={() => setPalette(false)} aria-label="Back to the page">← Back</button>
              <span className="palette-head-label">Jump to</span>
              <button className="btn ghost sm" type="button" onClick={() => { setPalette(false); navigate('dashboard'); }}>⌂ Home</button>
              <button className="btn ghost sm" type="button" onClick={() => setPalette(false)} aria-label="Close the menu">✕</button>
            </div>
            <div className="palette-list">
              {allItems.map((item, index) => (
                <button
                  key={item.id}
                  className={`palette-item ${index === 0 ? 'active' : ''}`}
                  autoFocus={index === 0}
                  onMouseEnter={() => prefetchView(item.id)}
                  onFocus={() => prefetchView(item.id)}
                  onClick={() => { navigate(item.id); setPalette(false); }}
                >
                  <span>{item.label}</span>
                  <span className="group">{MONTH_LONG[month - 1]}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {feedbackTab && !demo && (
        <Suspense fallback={null}>
          <FeedbackDialog
            ownerId={user.id}
            author={localAccount?.email ?? user.email ?? (user.local ? 'Local workspace' : 'FinanceHub user')}
            initialTab={feedbackTab}
            onClose={() => setFeedbackTab(null)}
            notify={notify}
          />
        </Suspense>
      )}

      {tourOpen && (
        <Suspense fallback={null}>
          <FirstRunTour onDone={closeTour} onOpenSample={demo ? undefined : onOpenDemo} />
        </Suspense>
      )}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

export default function App() {
  useShellHeight();
  const [session, setSession] = useState<Session | null>(null);
  const [storageMode, setStorageMode] = useState<StorageMode | null>(readStorageMode);
  const [authLoading, setAuthLoading] = useState(() => authConfigured && (HOSTED_WEB || readStorageMode() === 'cloud'));
  const [authError, setAuthError] = useState<string | null>(null);
  const [authAttempt, setAuthAttempt] = useState(0);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const [recovery, setRecovery] = useState(false);
  const [demo, setDemo] = useState(false);
  const [localImportResolved, setLocalImportResolved] = useState(false);
  const [localImportError, setLocalImportError] = useState<string | null>(null);
  const [peopleRoute, setPeopleRoute] = useState(() => window.location.hash.replace(/^#/, '') === 'people');
  const [legalRoute, setLegalRoute] = useState<LegalDocId | null>(legalRouteFromHash);
  const [appChangelogRoute, setAppChangelogRoute] = useState(() => window.location.hash.replace(/^#/, '') === 'app-changelog');

  useEffect(() => {
    const onHash = () => {
      setPeopleRoute(window.location.hash.replace(/^#/, '') === 'people');
      setAppChangelogRoute(window.location.hash.replace(/^#/, '') === 'app-changelog');
      setLegalRoute(legalRouteFromHash());
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const openPeoplePortal = () => {
    if (window.location.hash !== '#people') window.location.hash = '#people';
    setPeopleRoute(true);
  };

  const closePeoplePortal = () => {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    setPeopleRoute(false);
  };

  const closeLegal = () => {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    setLegalRoute(null);
  };

  useEffect(() => {
    try {
      if (HOSTED_WEB) {
        localStorage.removeItem(STORAGE_MODE_KEY);
        localStorage.removeItem(LEGACY_LOCAL_KEY);
        return;
      }
      if (storageMode) localStorage.setItem(STORAGE_MODE_KEY, storageMode);
      else localStorage.removeItem(STORAGE_MODE_KEY);
      localStorage.removeItem(LEGACY_LOCAL_KEY);
    } catch {
      /* storage unavailable: the current session still works */
    }
  }, [storageMode]);

  useEffect(() => {
    // Local-only workspaces and the desktop mode chooser never load the Supabase
    // SDK. It is fetched only when a cloud session is actually needed.
    if (!authConfigured || !(HOSTED_WEB || storageMode === 'cloud')) {
      setAuthLoading(false);
      setAuthError(null);
      return;
    }

    let mounted = true;
    let unsubscribe: (() => void) | null = null;
    setAuthError(null);
    if (!sessionRef.current) setAuthLoading(true);
    void getAuthClient().then((client) => {
      if (!mounted) return;
      if (!client) {
        setAuthLoading(false);
        return;
      }
      const { data: { subscription } } = client.auth.onAuthStateChange((event, nextSession) => {
        if (!mounted) return;
        if (event === 'SIGNED_OUT') {
          setSession(null);
          setRecovery(false);
        } else if (event === 'PASSWORD_RECOVERY') {
          setSession(nextSession);
          setRecovery(true);
        } else if (nextSession) {
          setSession(nextSession);
        }
        setAuthLoading(false);
      });
      unsubscribe = () => subscription.unsubscribe();

      client.auth.getSession()
        .then(({ data }) => {
          if (!mounted) return;
          setSession((current) => current ?? data.session);
          setAuthLoading(false);
        })
        .catch(() => {
          if (mounted) setAuthLoading(false);
        });
    }).catch(() => {
      if (!mounted) return;
      setAuthError('Secure sign-in could not load. Check your connection and try again.');
      setAuthLoading(false);
    });

    return () => {
      mounted = false;
      unsubscribe?.();
    };
  }, [storageMode, authAttempt]);

  const [presence, setPresence] = useState<{ hasLocal: boolean; hasAccount: boolean } | null>(null);

  useEffect(() => {
    setLocalImportResolved(false);
    setLocalImportError(null);
    const accountId = session?.user.id;
    setPresence(null);
    if (!accountId) return;
    let live = true;
    void (async () => {
      try {
        const [hasLocal, hasAccount] = await Promise.all([hasLocalBudget(), hasAccountState(accountId)]);
        if (live) setPresence({ hasLocal, hasAccount });
      } catch {
        // Unreadable storage resolves against caution: no import prompt, and
        // the workspace boot maps the failure to its blocked screen.
        if (live) setPresence({ hasLocal: false, hasAccount: false });
      }
    })();
    return () => { live = false; };
  }, [session?.user.id]);

  const handleSignOut = async () => {
    const signedOutUserId = session?.user.id;
    try {
      await endSession();
    } catch {
      /* endSession clears the local session even when the network sign-out fails */
    }
    // Hosted pages keep the budget in plaintext browser storage; drop the cached
    // copy so signing out does not leave it readable. Unsynced edits stay put, so
    // say that the copy stays when the queue still holds an edit.
    if (HOSTED_WEB && signedOutUserId) {
      let kept = true;
      try {
        kept = hostedClearBlocked(await readPersistedValue(`financehub.sync.outbox.v1:${signedOutUserId}`));
      } catch {
        kept = true;
      }
      clearHostedCache(signedOutUserId);
      if (kept) {
        window.alert('Signed out.\n\nThis device keeps a copy of the budget because some changes are not synced yet. Sign in again to sync them, or export a backup before you clear this device.');
      }
    }
    setSession(null);
    setRecovery(false);
    setStorageMode('cloud');
  };

  const [localCopyRemoved, setLocalCopyRemoved] = useState(false);

  const removeLocalCopy = async () => {
    if (!session) return;
    if (!(await hasAccountState(session.user.id))) {
      window.alert('The account has no saved cloud budget yet. Sync it or start empty first; the local copy has not been removed.');
      return;
    }
    if (!window.confirm('Remove this device’s local-only budget?\n\nThe signed-in cloud budget is not affected. Export a backup first if you might need the local copy.')) return;
    if (!(await removeLocalBudget())) {
      window.alert('The local copy could not be removed. Nothing was deleted.');
      return;
    }
    setLocalCopyRemoved(true);
    setLocalImportError(null);
  };

  // Entering the cloud workspace from local may need the auth SDK; show the
  // loading screen immediately instead of flashing the login page first.
  const enterCloudWorkspace = () => {
    if (authConfigured && !session) setAuthLoading(true);
    setStorageMode('cloud');
  };
  const handleLocalExit = enterCloudWorkspace;

  const chooseWorkspace = async (mode: 'account' | 'local') => {
    setDemo(false);
    if (mode === 'local') {
      if (session) {
        try {
          await endSession();
        } catch {
          /* the local workspace does not depend on the cloud session */
        }
      }
      setSession(null);
      setRecovery(false);
      setStorageMode('local');
      return;
    }
    enterCloudWorkspace();
  };

  const syncLocalBudget = async () => {
    if (!session) return;
    if (await hasAccountState(session.user.id)) {
      setLocalImportError('The account already has a saved cloud budget. Use Exit to open it instead of overwriting it.');
      enterCloudWorkspace();
      return;
    }
    if (!(await claimLocalBudget(session.user.id))) {
      setLocalImportError('The local budget could not be read. It has not been uploaded or changed.');
      enterCloudWorkspace();
      return;
    }
    setLocalImportError(null);
    setLocalImportResolved(true);
    enterCloudWorkspace();
  };

  const handleLocalSignOut = async () => {
    try {
      await endSession();
    } catch {
      /* endSession clears the local session even when the network sign-out fails */
    }
    setSession(null);
    setRecovery(false);
    setStorageMode('local');
  };

  const importLocalBudget = async () => {
    if (!session) return;
    if (!(await claimLocalBudget(session.user.id))) {
      setLocalImportError('The local budget could not be read. It has not been uploaded or changed.');
      return;
    }
    setLocalImportError(null);
    setLocalImportResolved(true);
  };

  const startEmptyCloud = async () => {
    if (!session) return;
    if (!(await startEmptyCloudBudget(session.user.id))) {
      setLocalImportError('The cloud workspace could not be created. The local budget has not been changed.');
      return;
    }
    setLocalImportError(null);
    setLocalImportResolved(true);
  };

  const keepLocalOnly = () => {
    setStorageMode('local');
    setLocalImportResolved(false);
    setLocalImportError(null);
  };

  const handleRecoveryCancel = async () => {
    try {
      await endSession();
    } catch {
      /* local session is cleared */
    }
    setSession(null);
    setRecovery(false);
  };

  const localAccount: LocalAccountControls | undefined = session
    ? {
        email: session.user.email ?? null,
        canSync: presence !== null && !presence.hasAccount,
        onSync: syncLocalBudget,
        onExit: enterCloudWorkspace,
        onLogout: () => void handleLocalSignOut(),
        canRemoveLocal: !localCopyRemoved && presence?.hasLocal === true && presence?.hasAccount === true,
        onRemoveLocal: removeLocalCopy,
      }
    : undefined;

  const closeAppChangelog = () => {
    if (window.location.hash === '#app-changelog') window.location.hash = '';
    setAppChangelogRoute(false);
  };

  if (appChangelogRoute) {
    return <Suspense fallback={<AuthLoading />}><AppChangelogPage onClose={closeAppChangelog} /></Suspense>;
  }
  if (legalRoute) {
    return <Suspense fallback={<AuthLoading />}><LegalPage initial={legalRoute} onClose={closeLegal} /></Suspense>;
  }
  if (peopleRoute) {
    return <Suspense fallback={<AuthLoading />}><PeoplePortalPage onExit={closePeoplePortal} /></Suspense>;
  }
  if (demo) {
    return (
      <FinanceHub
        demo
        user={{ id: DEMO_USER_ID, email: 'Demo workspace', local: true }}
        onSignOut={() => setDemo(false)}
        onChooseWorkspace={chooseWorkspace}
      />
    );
  }
  if (session && !recovery && emailNeedsVerification(session.user)) {
    return (
      <Suspense fallback={<AuthLoading />}>
        <EmailVerificationPage
          email={session.user.email ?? null}
          onSignOut={() => void handleSignOut()}
          onUseLocally={() => void handleLocalSignOut()}
        />
      </Suspense>
    );
  }
  if (storageMode === 'local') {
    return (
      <FinanceHub
        user={LOCAL_USER}
        onSignOut={localAccount ? () => void handleLocalSignOut() : handleLocalExit}
        localAccount={localAccount}
        onChooseWorkspace={chooseWorkspace}
        onOpenDemo={() => setDemo(true)}
      />
    );
  }
  if (authLoading) return <AuthLoading />;
  if (authError) {
    return (
      <div className="auth-loading" role="alert">
        <BrandMark />
        <div>
          <strong>FinanceHub™</strong>
          <span>{authError}</span>
          <button className="btn primary" type="button" onClick={() => setAuthAttempt((count) => count + 1)}>
            Try again
          </button>
        </div>
      </div>
    );
  }
  if (!storageMode) {
    return (
      <Suspense fallback={<AuthLoading />}>
        <ModeChooser cloudAvailable={authConfigured} onChoose={setStorageMode} />
      </Suspense>
    );
  }
  if (!session) {
    return (
      <Suspense fallback={<AuthLoading />}>
        <LoginPage
          onContinueLocally={HOSTED_WEB ? undefined : () => setStorageMode('local')}
          onTryDemo={() => setDemo(true)}
          onOpenPeoplePortal={openPeoplePortal}
        />
      </Suspense>
    );
  }
  if (recovery) {
    return (
      <Suspense fallback={<AuthLoading />}>
        <RecoveryPage
          onComplete={() => setRecovery(false)}
          onCancel={() => void handleRecoveryCancel()}
        />
      </Suspense>
    );
  }

  // The import prompt needs the storage answers first; until they arrive the
  // neutral spinner shows rather than a workspace that is about to be replaced.
  if (session && storageMode === 'cloud' && !presence) {
    return <AuthLoading />;
  }

  const needsLocalImport = Boolean(
    session
    && storageMode === 'cloud'
    && !localImportResolved
    && presence?.hasLocal
    && !presence?.hasAccount,
  );

  if (needsLocalImport && session) {
    return (
      <Suspense fallback={<AuthLoading />}>
        <LocalImportPrompt
          email={session.user.email ?? null}
          error={localImportError}
          onImport={importLocalBudget}
          onStartEmpty={startEmptyCloud}
          onKeepLocal={keepLocalOnly}
          onSignOut={() => void handleSignOut()}
        />
      </Suspense>
    );
  }

  return (
    <FinanceHub
      user={{ id: session.user.id, email: session.user.email ?? null, local: false }}
      onSignOut={() => void handleSignOut()}
      onChooseWorkspace={chooseWorkspace}
      onOpenDemo={() => setDemo(true)}
    />
  );
}
