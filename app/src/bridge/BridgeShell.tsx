import { useEffect, useRef, useState, type ReactNode, type TouchEvent as ReactTouchEvent } from 'react';
import type { NavSection } from '../nav';
import { NavIcon } from '../navIcons';
import { MONTHS, gbp, pct } from '../format';
import { BridgeDeck } from './BridgeDeck';
import { clockFor, neighbours, sectorIndexAt, stardateFor, stationAt } from './bridgeMode';

export interface BridgeTelemetry {
  income: number;
  expenses: number;
  net: number;
  ytdNet: number;
  accounts: number;
  owed: number;
  cardUse: number;
  bills: number;
  billsDue: number;
  locked: boolean;
}

/** The boot sequence runs once per app start, not once per section change. */
let sessionStarted = false;

/**
 * The clock ticks once a second, so it keeps its own state: a tick then
 * re-renders this line rather than the station on screen.
 */
function BridgeClock() {
  const [clock, setClock] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="bridge-clock">
      <span className="bridge-stardate">SD {stardateFor(clock)}</span>
      <span className="bridge-time">{clockFor(clock)}</span>
    </div>
  );
}

/**
 * The bridge shell: a status rail, a period strip, the station itself and a
 * five-key console. Navigation is two steps — a sector key, then a station on
 * the map — and a sideways swipe moves through the open sector. The sidebar,
 * the top bar and the phone tab bar are not part of this interface.
 */
export function BridgeShell(props: {
  nav: NavSection[];
  currentId: string;
  /** The open page's own label, for a page the menu hides. */
  currentLabel: string;
  onNavigate: (id: string) => void;
  onBack?: () => void;
  hasHistory: boolean;
  month: number;
  year: number;
  years: number[];
  /** Steps the viewed month, moving the year at December and January. */
  onStepMonth: (delta: -1 | 1) => void;
  setYear: (year: number) => void;
  telemetry: BridgeTelemetry;
  status: { label: string; tone: string; title: string };
  unread: number;
  onSearch: () => void;
  onAlerts: () => void;
  onSettings: () => void;
  onFeedback?: () => void;
  feedbackUnread: number;
  onExit: () => void;
  /** Lock now, when this device has a PIN or Windows Hello. */
  onLock?: () => void;
  /** The skip-link label, so both shells use the same words. */
  skipLabel: string;
  version: string;
  children: ReactNode;
}) {
  const {
    nav, currentId, currentLabel, onNavigate, onBack, hasHistory, month, year, years,
    onStepMonth, setYear, telemetry, status, unread, onSearch, onAlerts, onSettings,
    onFeedback, feedbackUnread, onExit, onLock, skipLabel, version, children,
  } = props;

  const [deckSector, setDeckSector] = useState<number | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [booting, setBooting] = useState(() => !sessionStarted);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelButtonRef = useRef<HTMLButtonElement>(null);
  const deckTrigger = useRef<HTMLElement | null>(null);

  // Closing returns the keyboard to the control that opened the overlay.
  const closePanel = () => {
    setPanelOpen(false);
    panelButtonRef.current?.focus();
  };
  const closeDeck = () => {
    setDeckSector(null);
    deckTrigger.current?.focus();
  };

  const sector = sectorIndexAt(nav, currentId);
  const station = stationAt(nav, currentId);
  const links = neighbours(nav, currentId);

  useEffect(() => {
    if (!booting) return;
    sessionStarted = true;
    const timer = window.setTimeout(() => setBooting(false), 1500);
    return () => window.clearTimeout(timer);
  }, [booting]);

  useEffect(() => {
    if (!panelOpen && deckSector === null) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (deckSector !== null) closeDeck();
      else closePanel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panelOpen, deckSector]);

  // The panel covers the page, so the keyboard starts on its close button.
  useEffect(() => {
    if (panelOpen) closeRef.current?.focus();
  }, [panelOpen]);

  const step = (delta: -1 | 1) => {
    const target = delta < 0 ? links.prev : links.next;
    if (target) onNavigate(target);
  };

  const touchStartAt = (event: ReactTouchEvent<HTMLElement>) => {
    // A table or a month strip scrolls sideways itself; a swipe there is not a
    // station change.
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, select, textarea, .table-wrap, .month-strip, .segmented, .bridge-period')) {
      touchStart.current = null;
      return;
    }
    const touch = event.touches[0];
    touchStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
  };

  const touchEndAt = (event: ReactTouchEvent<HTMLElement>) => {
    const start = touchStart.current;
    touchStart.current = null;
    const touch = event.changedTouches[0];
    if (!start || !touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
    step(dx < 0 ? 1 : -1);
  };

  const charge = telemetry.income > 0 ? telemetry.expenses / telemetry.income : 0;

  return (
    <>
      <a className="skip-link" href="#main">{skipLabel}</a>
      <header className="bridge-top">
        <button type="button" className="bridge-mark" onClick={() => onNavigate('dashboard')} aria-label="Open the dashboard">
          <span className="bridge-mark-core">FH</span>
          <span className="bridge-mark-ring" aria-hidden="true" />
        </button>
        <div className="bridge-id">
          <span className="bridge-kicker">FinanceHub // Bridge</span>
          <strong>{station?.label ?? currentLabel}</strong>
        </div>
        <BridgeClock />
      </header>

      <div className="bridge-strip">
        <span className="bridge-chip accent">SEC {String(sector + 1).padStart(2, '0')}</span>
        <span className="bridge-chip">STN {station?.code ?? '--.--'}</span>
        <span className={`bridge-chip ${telemetry.locked ? 'warn' : 'live'}`}>
          <span className="bridge-dot" aria-hidden="true" />
          {telemetry.locked ? 'Locked' : 'Open'}
        </span>
        <span className={`bridge-chip status ${status.tone}`} title={status.title}>{status.label}</span>
        <div className="bridge-strip-end">
          {hasHistory && (
            <button type="button" className="bridge-icon-btn" onClick={onBack} aria-label="Back to the previous station">
              <NavIcon name="back" />
            </button>
          )}
          <button type="button" className="bridge-icon-btn" onClick={onSearch} aria-label="Open the menu">
            <NavIcon name="search" />
          </button>
          <button
            type="button"
            className="bridge-icon-btn"
            ref={panelButtonRef}
            onClick={() => setPanelOpen(true)}
            aria-label="Open the telemetry panel"
            aria-expanded={panelOpen}
          >
            <span className="bridge-bars" aria-hidden="true"><i /><i /><i /></span>
          </button>
        </div>
      </div>

      <div className="bridge-period">
        <button type="button" className="bridge-step" onClick={() => step(-1)} disabled={!links.prev} aria-label="Previous station">◀</button>
        <div className="bridge-period-main">
          <button type="button" className="bridge-month-step" onClick={() => onStepMonth(-1)} aria-label="Previous month">‹</button>
          <span className="bridge-period-label">{MONTHS[month - 1]}</span>
          <button type="button" className="bridge-month-step" onClick={() => onStepMonth(1)} aria-label="Next month">›</button>
          <select
            className="bridge-year"
            aria-label="Viewing year"
            value={year}
            onChange={(event) => setYear(Number(event.target.value))}
          >
            {years.map((option) => <option value={option} key={option}>{option}</option>)}
          </select>
        </div>
        <button type="button" className="bridge-step" onClick={() => step(1)} disabled={!links.next} aria-label="Next station">▶</button>
      </div>

      <main
        className="content bridge-stage"
        id="main"
        tabIndex={-1}
        onTouchStart={touchStartAt}
        onTouchEnd={touchEndAt}
      >
        {children}
      </main>

      <nav className="bridge-console" aria-label="Sectors">
        {nav.map((entry, index) => {
          const active = index === sector;
          return (
            <button
              key={entry.group}
              type="button"
              className={`bridge-key ${active ? 'active' : ''}`}
              onClick={(event) => { deckTrigger.current = event.currentTarget; setDeckSector(index); }}
              aria-label={`Open the ${entry.group} stations`}
              aria-current={active ? 'true' : undefined}
            >
              <span className="key-code">{String(index + 1).padStart(2, '0')}</span>
              <span className="key-name">{entry.group}</span>
            </button>
          );
        })}
        <button type="button" className="bridge-key core" onClick={onSearch} aria-label="Open the menu">
          <span className="key-core" aria-hidden="true" />
          <span className="key-name">Core</span>
        </button>
      </nav>

      {panelOpen && (
        <div className="bridge-panel-backdrop" onPointerDown={closePanel}>
          <aside
            className="bridge-panel"
            role="dialog"
            aria-modal="true"
            aria-label="Telemetry"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <header className="bp-head">
              <div>
                <span className="bridge-kicker">Telemetry</span>
                <strong>{MONTHS[month - 1]} {year}</strong>
              </div>
              <button type="button" className="bridge-close" ref={closeRef} onClick={closePanel} aria-label="Close telemetry">✕</button>
            </header>

            <div className="bp-big">
              <span>Net this month</span>
              <strong className={telemetry.net < 0 ? 'neg' : 'pos'}>{gbp(telemetry.net, { sign: true })}</strong>
              <div className="bp-bar" aria-hidden="true">
                <i style={{ width: `${Math.min(Math.max(charge, 0), 1) * 100}%` }} />
              </div>
              <small>{pct(charge, 0)} of income spent</small>
            </div>

            <div className="bp-grid">
              <div className="bp-stat"><span>Income</span><strong>{gbp(telemetry.income)}</strong></div>
              <div className="bp-stat"><span>Spent</span><strong>{gbp(telemetry.expenses)}</strong></div>
              <div className="bp-stat"><span>Year to date</span><strong className={telemetry.ytdNet < 0 ? 'neg' : 'pos'}>{gbp(telemetry.ytdNet, { sign: true })}</strong></div>
              <div className="bp-stat"><span>Accounts</span><strong>{gbp(telemetry.accounts)}</strong></div>
              <div className="bp-stat"><span>Owed to you</span><strong>{gbp(telemetry.owed)}</strong></div>
              <div className="bp-stat"><span>Card use</span><strong>{pct(telemetry.cardUse, 0)}</strong></div>
            </div>

            <div className="bp-line">
              <span>Bills this month</span>
              <strong>{telemetry.bills} · {gbp(telemetry.billsDue)}</strong>
            </div>

            <div className="bp-tools">
              <button type="button" className="bp-tool" onClick={() => { closePanel(); onSearch(); }}><NavIcon name="search" /><span>Menu</span></button>
              <button type="button" className="bp-tool" onClick={() => { closePanel(); onAlerts(); }}>
                <NavIcon name="alerts" /><span>Alerts</span>{unread > 0 && <em>{unread > 9 ? '9+' : unread}</em>}
              </button>
              <button type="button" className="bp-tool" onClick={() => { closePanel(); onSettings(); }}><NavIcon name="settings" /><span>Settings</span></button>
              {onLock && (
                <button type="button" className="bp-tool" onClick={() => { closePanel(); onLock(); }}>
                  <NavIcon name="lock" /><span>Lock</span>
                </button>
              )}
              {onFeedback && (
                <button type="button" className="bp-tool" onClick={() => { closePanel(); onFeedback(); }}>
                  <NavIcon name="feedback" /><span>Feedback</span>{feedbackUnread > 0 && <em>{feedbackUnread > 9 ? '9+' : feedbackUnread}</em>}
                </button>
              )}
            </div>

            <div className="bp-foot">
              <span>v{version} · bridge test interface</span>
              <button type="button" className="bridge-exit" onClick={onExit}>⟲ Exit to the standard interface</button>
            </div>
          </aside>
        </div>
      )}

      {deckSector !== null && (
        <BridgeDeck
          nav={nav}
          initialSector={deckSector}
          currentId={currentId}
          onNavigate={onNavigate}
          onClose={closeDeck}
          onSearch={onSearch}
          onAlerts={onAlerts}
          unread={unread}
          onSettings={onSettings}
          onFeedback={onFeedback}
          feedbackUnread={feedbackUnread}
          onExit={onExit}
        />
      )}

      {booting && (
        <div className="bridge-boot" role="status" onClick={() => setBooting(false)}>
          <span className="bridge-kicker">FinanceHub // Bridge</span>
          <strong>Establishing link</strong>
          <div className="bridge-boot-bars" aria-hidden="true">
            {Array.from({ length: 12 }, (_, index) => <i key={index} style={{ animationDelay: `${index * 70}ms` }} />)}
          </div>
          <small>Synchronising budget · sector scan · console check</small>
        </div>
      )}
    </>
  );
}
