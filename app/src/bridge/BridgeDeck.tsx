import { useEffect, useRef, useState } from 'react';
import type { NavSection } from '../nav';
import { NavIcon } from '../navIcons';
import { stationCode } from './bridgeMode';

/**
 * The station map replaces the sidebar-and-tabs flow: a sector is chosen on the
 * console, then this map lists that sector's stations as numbered tiles. One
 * tap opens the station; the sector strip across the top moves to another
 * sector without going back.
 */
export function BridgeDeck(props: {
  nav: NavSection[];
  initialSector: number;
  currentId: string;
  onNavigate: (id: string) => void;
  onClose: () => void;
  onSearch: () => void;
  onAlerts: () => void;
  unread: number;
  onSettings: () => void;
  onFeedback?: () => void;
  feedbackUnread: number;
  onExit: () => void;
}) {
  const {
    nav, initialSector, currentId, onNavigate, onClose, onSearch,
    onAlerts, unread, onSettings, onFeedback, feedbackUnread, onExit,
  } = props;
  const [sector, setSector] = useState(() => Math.min(Math.max(initialSector, 0), Math.max(nav.length - 1, 0)));
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // The map covers the page, so the keyboard starts on its close button.
  useEffect(() => { closeRef.current?.focus(); }, []);

  const active = nav[sector] ?? nav[0];

  return (
    <div className="bridge-deck-backdrop" onPointerDown={onClose}>
      <div
        className="bridge-deck"
        role="dialog"
        aria-modal="true"
        aria-label="Station map"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <header className="bridge-deck-head">
          <div>
            <span className="bridge-kicker">Station map</span>
            <strong>SECTOR {String(sector + 1).padStart(2, '0')} // {active?.group ?? 'Deck'}</strong>
          </div>
          <button type="button" className="bridge-close" ref={closeRef} onClick={onClose} aria-label="Close the station map">✕</button>
        </header>

        <div className="bridge-deck-sectors" role="group" aria-label="Sectors">
          {nav.map((entry, index) => (
            <button
              key={entry.group}
              type="button"
              aria-pressed={index === sector}
              className={index === sector ? 'active' : ''}
              onClick={() => setSector(index)}
            >
              <span className="deck-sector-code">{String(index + 1).padStart(2, '0')}</span>
              {entry.group}
            </button>
          ))}
        </div>

        <div className="bridge-deck-grid">
          {active?.items.map((item, index) => (
            <button
              key={item.id}
              type="button"
              className={`bridge-deck-item ${currentId === item.id ? 'active' : ''}`}
              onClick={() => { onNavigate(item.id); onClose(); }}
              aria-current={currentId === item.id ? 'page' : undefined}
            >
              <span className="deck-code">{stationCode(sector, index)}</span>
              <span className="deck-icon" aria-hidden><NavIcon name={item.id} /></span>
              <span className="deck-label">{item.label}</span>
              {currentId === item.id && <span className="deck-here">On screen</span>}
            </button>
          ))}
          {!active?.items.length && <p className="bridge-empty">No stations in this sector.</p>}
        </div>

        <footer className="bridge-deck-foot">
          <button type="button" className="bridge-tool" onClick={() => { onClose(); onSearch(); }}>
            <NavIcon name="search" /><span>Menu</span>
          </button>
          <button type="button" className="bridge-tool" onClick={() => { onClose(); onAlerts(); }}>
            <NavIcon name="alerts" /><span>Alerts</span>
            {unread > 0 && <em>{unread > 9 ? '9+' : unread}</em>}
          </button>
          <button type="button" className="bridge-tool" onClick={() => { onClose(); onSettings(); }}>
            <NavIcon name="settings" /><span>Settings</span>
          </button>
          {onFeedback && (
            <button type="button" className="bridge-tool" onClick={() => { onClose(); onFeedback(); }}>
              <NavIcon name="feedback" /><span>Feedback</span>
              {feedbackUnread > 0 && <em>{feedbackUnread > 9 ? '9+' : feedbackUnread}</em>}
            </button>
          )}
        </footer>

        <div className="bridge-deck-exit">
          <button type="button" className="bridge-exit" onClick={onExit}>
            <span aria-hidden="true">⟲</span> Exit to the standard interface
          </button>
        </div>
      </div>
    </div>
  );
}
