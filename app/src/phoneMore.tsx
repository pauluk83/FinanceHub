import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { NavSection } from './nav';
import { NavIcon } from './navIcons';

/**
 * The phone tab bar has room for four sections and a More tab. Swiping up on the
 * bar, or tapping More, lifts this sheet: every other section the sidebar would
 * show, in its own group order, one tap away. It is a sheet rather than the
 * search palette so the rest of the menu can be reached by swiping and tapping
 * alone; the search field is one row inside it for when the section is not known.
 */
export function PhoneMore(props: {
  sections: NavSection[];
  current: string;
  onNavigate: (id: string) => void;
  onOpenSearch: () => void;
  onClose: () => void;
}) {
  const { sections, current, onNavigate, onOpenSearch, onClose } = props;
  const [drag, setDrag] = useState(0);
  const startY = useRef<number | null>(null);
  // A downward pull past this fraction of the sheet's own height closes it, so
  // the gesture feels the same on a small phone and a large one.
  const closeAfter = useRef(90);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const grab = (event: ReactPointerEvent<HTMLDivElement>) => {
    startY.current = event.clientY;
    closeAfter.current = Math.max(64, (event.currentTarget.parentElement?.clientHeight ?? 320) * 0.16);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const pull = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (startY.current == null) return;
    setDrag(Math.max(0, event.clientY - startY.current));
  };
  const release = () => {
    if (startY.current == null) return;
    startY.current = null;
    if (drag > closeAfter.current) onClose();
    else setDrag(0);
  };

  return (
    <div className="more-backdrop" onPointerDown={onClose}>
      <div
        className="more-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="More sections"
        style={drag ? { transform: `translateY(${drag}px)`, transition: 'none' } : undefined}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div
          className="more-head"
          onPointerDown={grab}
          onPointerMove={pull}
          onPointerUp={release}
          onPointerCancel={release}
        >
          <span className="more-grab" aria-hidden />
          <span className="more-title">More sections</span>
          <button type="button" className="btn ghost sm" onClick={onClose} aria-label="Close the menu">✕</button>
        </div>
        <div className="more-body">
          {sections.map((section) => (
            <div className="more-group" key={section.group}>
              <div className="more-group-title">{section.group}</div>
              <div className="more-grid">
                {section.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`more-item ${current === item.id ? 'active' : ''}`}
                    onClick={() => onNavigate(item.id)}
                    aria-current={current === item.id ? 'page' : undefined}
                  >
                    <span className="more-item-icon" aria-hidden><NavIcon name={item.id} /></span>
                    <span className="more-item-label">{item.label}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
          <button type="button" className="more-item more-search" onClick={onOpenSearch}>
            <span className="more-item-icon" aria-hidden><NavIcon name="search" /></span>
            <span className="more-item-label">Search sections and this budget</span>
          </button>
        </div>
      </div>
    </div>
  );
}
