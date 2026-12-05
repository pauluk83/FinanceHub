import { Children, cloneElement, isValidElement, type KeyboardEvent as ReactKeyboardEvent, type ReactElement, type ReactNode, type Ref } from 'react';
import { gbp, pct } from './format';

export function Card(props: {
  title?: string;
  value?: string;
  sub?: string;
  tone?: 'pos' | 'neg' | 'warn' | 'neutral';
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  /** Makes the whole tile a link to the page that owns the figure. */
  onClick?: () => void;
}) {
  const { title, value, sub, tone = 'neutral', actions, children, className = '', onClick } = props;
  const link = onClick ? {
    role: 'button' as const,
    tabIndex: 0,
    onClick,
    onKeyDown: (event: ReactKeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onClick();
      }
    },
  } : {};
  return (
    <section className={`card ${onClick ? 'card-link' : ''} ${className}`} {...link}>
      {(title || actions) && (
        <header className="card-head">
          <div>
            {title && <h3 className="card-title">{title}</h3>}
            {sub && <p className="card-sub">{sub}</p>}
          </div>
          {actions}
        </header>
      )}
      {value !== undefined && <div className={`kpi-value ${tone}`}>{value}</div>}
      {children}
    </section>
  );
}

export function Section(props: { title: string; sub?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel ${props.className ?? ''}`}>
      <header className="panel-head">
        <div>
          <h2>{props.title}</h2>
          {props.sub && <p>{props.sub}</p>}
        </div>
        {props.actions}
      </header>
      {props.children}
    </section>
  );
}

/**
 * Give every body cell its column's heading. A phone turns each row into a card
 * and prints that heading beside the value, so no column sits off-screen behind
 * a sideways pan. Only plain `<tr>` rows are touched; a fragment or a component
 * row is left exactly as it was.
 */
function labelledRows(rows: ReactNode, head: ReactNode[]): ReactNode {
  return Children.map(rows, (row) => {
    if (!isValidElement<{ children?: ReactNode }>(row) || row.type !== 'tr') return row;
    const cells = Children.map(row.props.children, (cell, index) => {
      const label = head[index];
      if (!isValidElement(cell) || typeof label !== 'string' || !label.trim()) return cell;
      return cloneElement(cell as ReactElement<{ 'data-label'?: string }>, { 'data-label': label });
    });
    return cloneElement(row, undefined, cells);
  });
}

export function Table(props: { head: ReactNode[]; children: ReactNode; className?: string; wrapRef?: Ref<HTMLDivElement>; numHead?: number[] }) {
  const numHead = props.numHead ?? [];
  return (
    <div className={`table-wrap ${props.className ?? ''}`} ref={props.wrapRef}>
      <table>
        <thead>
          <tr>
            {props.head.map((h, i) => (
              <th key={i} scope="col" className={numHead.includes(i) ? 'num' : undefined}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{labelledRows(props.children, props.head)}</tbody>
      </table>
    </div>
  );
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: string }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

export function Bar({ value, tone = 'accent' }: { value: number; tone?: string }) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  return (
    <div className="bar" role="progressbar" aria-valuenow={Math.round(clamped * 100)} aria-valuemin={0} aria-valuemax={100}>
      <span className={`bar-fill ${tone}`} style={{ width: `${clamped * 100}%` }} />
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode; key?: string }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function Money({ pence, sign = false }: { pence: number | null | undefined; sign?: boolean }) {
  const cls = pence === null || pence === undefined ? '' : pence < 0 ? 'neg' : sign ? 'pos' : '';
  return <span className={`amount ${cls}`}>{gbp(pence, { sign })}</span>;
}

export type DonutSlice = { label: string; value: number; tone?: string };

/**
 * A ring chart with a legend. Slices are drawn from the top clockwise with a
 * small gap between them; a slice can be any positive pence amount, so callers
 * must net negative buckets (refunds) before passing them in.
 */
export function Donut({ slices, totalLabel = 'Total', totalSub, emptyLabel = 'Nothing recorded for this month' }: {
  slices: DonutSlice[];
  totalLabel?: string;
  totalSub?: string;
  emptyLabel?: string;
}) {
  const shown = slices.filter((slice) => Number.isFinite(slice.value) && slice.value > 0);
  const sum = shown.reduce((total, slice) => total + slice.value, 0);
  if (sum <= 0) return <div className="empty">{emptyLabel}</div>;
  const gap = shown.length > 1 ? 1 : 0;
  let offset = 0;
  const description = shown.map((slice) => `${slice.label} ${gbp(slice.value)}`).join(', ');
  return (
    <div className="donut-block">
      <div className="donut-wrap">
        <svg className="donut" viewBox="0 0 100 100" role="img" aria-label={`${totalLabel}: ${description}`}>
          <circle className="donut-track" cx="50" cy="50" r="40" pathLength={100} />
          <g transform="rotate(-90 50 50)">
            {shown.map((slice) => {
              const share = (slice.value / sum) * 100;
              const length = Math.max(share - gap, 0.6);
              const segment = (
                <circle
                  key={slice.label}
                  className={`donut-seg ${slice.tone ?? 'accent'}`}
                  cx="50"
                  cy="50"
                  r="40"
                  pathLength={100}
                  strokeDasharray={`${length} ${100 - length}`}
                  strokeDashoffset={-offset}
                />
              );
              offset += share;
              return segment;
            })}
          </g>
        </svg>
        <div className="donut-center">
          <span>{totalLabel}</span>
          <strong>{totalSub ?? gbp(sum)}</strong>
        </div>
      </div>
      <ul className="donut-legend">
        {shown.map((slice) => (
          <li key={slice.label}>
            <span className={`donut-dot ${slice.tone ?? 'accent'}`} aria-hidden="true" />
            <span className="donut-legend-label" title={slice.label}>{slice.label}</span>
            <span className="donut-legend-pct">{pct(slice.value / sum, 0)}</span>
            <span className="donut-legend-value">{gbp(slice.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
