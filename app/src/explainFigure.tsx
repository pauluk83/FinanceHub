import { useEffect, useRef } from 'react';
import { dateUk, gbp } from './format';
import type { ExplainFigure } from '../../core/explain';

/**
 * The trail behind one headline figure.
 *
 * A sheet over the page rather than a new page, because the question ("where
 * does that number come from?") is asked while reading the figure and the answer
 * should not lose the reader's place. The total is the engine's own; the rows
 * are the evidence, with the rule that named each one.
 */
export function ExplainPanel(props: {
  label: string;
  figure: ExplainFigure;
  onClose: () => void;
}) {
  const { label, figure, onClose } = props;
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(4, 8, 18, 0.55)',
        display: 'grid', placeItems: 'center', padding: 16,
      }}
      onMouseDown={onClose}
    >
      <div
        className="card"
        role="dialog"
        aria-modal="true"
        aria-label={`Explain ${label}`}
        style={{ width: 'min(760px, 100%)', maxHeight: '84vh', overflow: 'auto' }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="toolbar" style={{ borderBottom: 0 }}>
          <strong>Explain {label}</strong>
          <span className="muted">{figure.source === 'lock' ? 'Locked month total' : 'Live ledger'}</span>
          <span style={{ marginLeft: 'auto' }} />
          <span className="amount" aria-live="polite">{gbp(figure.totalPence, { sign: true })}</span>
          <button ref={closeRef} type="button" className="btn ghost sm" onClick={onClose} aria-label="Close the explanation">
            Close
          </button>
        </div>

        {figure.note && <div className="muted small" style={{ padding: '0 16px 10px' }}>{figure.note}</div>}

        {figure.rows.length === 0 ? (
          <div className="muted" style={{ padding: 16 }}>
            No ledger row feeds this figure. Scheduled bills, PIP and Universal Credit come from your schedule, not the log.
          </div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Description</th>
                <th>Account</th>
                <th>Category</th>
                <th>Rule</th>
                <th className="num">Amount</th>
              </tr>
            </thead>
            <tbody>
              {figure.rows.map((row, index) => (
                <tr key={`${row.date}-${row.account}-${row.description}-${index}`}>
                  <td className="muted nowrap">{dateUk(row.date)}</td>
                  <td>{row.description || '—'}</td>
                  <td>{row.account}</td>
                  <td>{row.category || '—'}</td>
                  <td className="muted small">{row.ruleLabel || '—'}</td>
                  <td className="num">{gbp(row.amountPence, { sign: true })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
