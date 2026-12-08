/**
 * One drawn icon set for the shell. The emoji and text glyphs that used to mark
 * the menu rendered at a different weight, colour and baseline on every
 * platform, which is what made the navigation read as a web page rather than an
 * app. These are 20px line icons on a shared grid: same stroke, same caps, same
 * optical size, so the menu, the toolbar and the phone tabs agree.
 *
 * The key is the nav item id from `nav.ts`, so an item's icon follows it into
 * Settings → Menu layout without a second lookup table.
 */
type IconName =
  | 'dashboard' | 'monthly' | 'monthEnd' | 'netWorth' | 'calendar' | 'forecast'
  | 'progress' | 'reports' | 'transactions' | 'income' | 'accounts' | 'cards'
  | 'people' | 'bills' | 'debts' | 'savings' | 'holidays' | 'setup'
  | 'statements' | 'evidence' | 'import' | 'rules' | 'alerts' | 'health'
  | 'settings' | 'appChangelog' | 'changelog' | 'assistant' | 'guides'
  | 'rent' | 'water' | 'councilTax' | 'parkXmas' | 'pureCremation' | 'ovo' | 'o2' | 'virgin'
  | 'search' | 'chevron' | 'more' | 'back' | 'lock' | 'feedback' | 'fallback';

const PATHS: Record<IconName, string> = {
  dashboard: 'M3.5 3.5h5v5h-5zM11.5 3.5h5v3h-5zM11.5 9.5h5v7h-5zM3.5 11.5h5v5h-5z',
  monthly: 'M3.5 4.5h13v11h-13zM3.5 8.5h13M7 13h6',
  monthEnd: 'M3.5 4.5h13v11h-13zM3.5 8.5h13M7 12.5l2 2 4-4',
  netWorth: 'M10 2.5l6.5 4.5-6.5 4.5L3.5 7zM3.5 12l6.5 4.5L16.5 12',
  calendar: 'M3.5 5.5h13v11h-13zM3.5 9.5h13M7 3.5v4M13 3.5v4',
  forecast: 'M3.5 15.5L8 11l3 2.5L16.5 7M13 7h3.5v3.5',
  progress: 'M10 3.5a6.5 6.5 0 100 13 6.5 6.5 0 000-13M10 10l4-4',
  reports: 'M3.5 16.5h13M5.5 16.5v-5M10 16.5V6.5M14.5 16.5v-8',
  transactions: 'M3.5 7.5h12l-3-3M16.5 12.5h-12l3 3',
  income: 'M10 3.5v10M6 9.5l4 4 4-4M3.5 17h13',
  accounts: 'M2.5 8.5L10 4l7.5 4.5M4.5 8.5v7M8.5 8.5v7M11.5 8.5v7M15.5 8.5v7M2.5 17.5h15',
  cards: 'M2.5 6h15v9h-15zM2.5 9h15M5.5 12.5h3',
  people: 'M7.5 9.5a2.6 2.6 0 100-5.2 2.6 2.6 0 000 5.2M2.5 17c0-2.6 2.2-4.4 5-4.4s5 1.8 5 4.4M13.5 4.6a2.6 2.6 0 010 4.8M14 12.8c2.2.4 3.6 1.9 3.6 4.2',
  bills: 'M5 2.5h10v15l-2.5-1.6L10 17.5l-2.5-1.6L5 17.5zM7.5 7h5M7.5 10.5h5',
  debts: 'M10 3v13.5M5.5 17h9M4 6.5h12M4 6.5L2 11.5h4zM16 6.5l2 5h-4z',
  savings: 'M4.5 8.5h11v7.5a2 2 0 01-2 2h-7a2 2 0 01-2-2zM6.5 8.5v-2a1.5 1.5 0 011.5-1.5h4a1.5 1.5 0 011.5 1.5v2M15.5 11.5H17M8.5 13h3',
  holidays: 'M2.5 11.5L17.5 4l-5 14-2.5-5.5z',
  setup: 'M10 2.5l1.9 5.6 5.6 1.9-5.6 1.9L10 17.5l-1.9-5.6L2.5 10l5.6-1.9z',
  statements: 'M5 2.5h7l3 3v12H5zM12 2.5v4h3M8 10.5h4M8 13.5h4',
  evidence: 'M6.5 8V2.5h7V8M3.5 8h13v6.5h-2.5M6.5 11.5h7v6h-7z',
  import: 'M10 13.5V3.5M6 7.5l4-4 4 4M3.5 16.5h13',
  rules: 'M3 4.5h14l-5.5 6v5l-3 1.5v-6.5z',
  alerts: 'M10 3a4.5 4.5 0 00-4.5 4.5V13L4 15.5h12L14.5 13V7.5A4.5 4.5 0 0010 3zM8 15.5a2 2 0 004 0',
  health: 'M2.5 10h3.5l2-4.5 3 9 2-4.5h4.5',
  settings: 'M3 6.5h6M13 6.5h4M3 13.5h3M10 13.5h7M11 4.5v4M8 11.5v4',
  appChangelog: 'M10 17a7 7 0 100-14 7 7 0 000 14M10 13.5v-6M7.5 10L10 7.5l2.5 2.5',
  changelog: 'M10 17a7 7 0 100-14 7 7 0 000 14M10 6.5v4l2.5 1.5',
  assistant: 'M3.5 4.5h13v8.5h-6l-4 3.5v-3.5h-3zM7.5 8.5h.01M10 8.5h.01M12.5 8.5h.01',
  guides: 'M3 4.5h5.5v12H3zM11.5 4.5H17v12h-5.5M5 7.5h1.5M13.5 7.5h1.5M13.5 10.5h1.5',
  rent: 'M2.5 9.5L10 3.5l7.5 6V17h-15zM8 17v-5h4v5',
  water: 'M10 2.5s5 5.6 5 9a5 5 0 01-10 0c0-3.4 5-9 5-9z',
  councilTax: 'M3.5 17.5V6.5h6v11M9.5 10.5h7v7M2 17.5h16M5.5 9.5h2M5.5 12.5h2',
  parkXmas: 'M3 7.5h14v4H3zM4 11.5h12v5.5H4zM10 7.5v9.5M6.5 7.5c-1.4 0-2.3-.8-2.3-1.9S5 4 6 4c2 0 4 3.5 4 3.5M13.5 7.5c1.4 0 2.3-.8 2.3-1.9S15 4 14 4c-2 0-4 3.5-4 3.5',
  pureCremation: 'M10 2.5c4 4 5.5 6.2 5.5 8.7a5.5 5.5 0 01-11 0c0-2.5 1.5-4.7 5.5-8.7z',
  ovo: 'M11 2.5L4.5 11h4.5l-1 6.5L15.5 9H11z',
  o2: 'M4.5 14v3M10 10.5v6.5M15.5 7v10',
  virgin: 'M6.5 4.5l9 5.5-9 5.5z',
  search: 'M9 15.5a6.5 6.5 0 100-13 6.5 6.5 0 000 13zM13.7 13.7l3.3 3.3',
  chevron: 'M7.5 5l5 5-5 5',
  more: 'M5 10h.01M10 10h.01M15 10h.01',
  back: 'M16 10H4.5M9 5.5L4.5 10 9 14.5',
  lock: 'M5.5 9h9v8h-9zM7.5 9V6.5a2.5 2.5 0 015 0V9',
  feedback: 'M3.5 4.5h13v9h-7l-4 3v-3h-2z',
  fallback: 'M10 6v8M6 10h8',
};

export function NavIcon({ name, className }: { name: string; className?: string }) {
  const path = PATHS[name as IconName] ?? PATHS.fallback;
  return (
    <svg
      className={className}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={path} />
    </svg>
  );
}
