import type { MoneyBriefItem } from '../../core/moneyBrief';

const VIEW_LABELS: Record<string, string> = {
  dashboard: 'Dashboard',
  setup: 'Setup',
  calendar: 'Calendar',
  bills: 'Bills',
  forecast: 'Forecast',
  reports: 'Reports',
  income: 'Income',
  savings: 'Savings',
  accounts: 'Accounts',
  assistant: 'Assistant',
};

/** One consistent list of money-brief points on setup, Dashboard and Assistant. */
export function MoneyBriefList({
  items,
  limit,
  onOpen,
}: {
  items: MoneyBriefItem[];
  limit?: number;
  onOpen?: (view: string) => void;
}) {
  const shown = items.slice(0, limit ?? items.length);
  if (shown.length === 0) return null;
  return (
    <ul className="brief-list">
      {shown.map((item) => (
        <li key={item.id} className={`brief-item tone-${item.tone}`}>
          <span className="brief-dot" aria-hidden="true" />
          <div className="brief-copy">
            <strong>{item.title}</strong>
            <span>{item.detail}</span>
          </div>
          {item.view && onOpen && (
            <button
              type="button"
              className="btn ghost sm brief-open"
              onClick={() => onOpen(item.view as string)}
              aria-label={`Open ${VIEW_LABELS[item.view] ?? item.view}: ${item.title}`}
            >
              Open
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
