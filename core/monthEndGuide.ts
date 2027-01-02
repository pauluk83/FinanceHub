/**
 * Guided month-end check.
 *
 * The guide only reads the Data Health checks for the closing month and groups
 * the findings into three steps: unmatched bills, gaps in imports and balance
 * drift. It never changes the budget; every step links to the screen that holds
 * the underlying records.
 */
import type { Dataset, Engine } from './engine.ts';
import { buildDataHealth, type DataHealthOptions, type HealthCheck } from './dataHealth.ts';

export type MonthEndStepId = 'unmatched-bills' | 'import-gaps' | 'balance-drift';
export type MonthEndStepStatus = 'ok' | 'note' | 'review';

export interface MonthEndStep {
  id: MonthEndStepId;
  title: string;
  status: MonthEndStepStatus;
  summary: string;
  items: string[];
  action: { label: string; view: string };
}

export interface MonthEndGuide {
  status: 'ok' | 'review';
  passed: number;
  total: number;
  steps: MonthEndStep[];
}

const STEP_DEFS: {
  id: MonthEndStepId;
  title: string;
  checkIds: string[];
  action: { label: string; view: string };
}[] = [
  {
    id: 'unmatched-bills',
    title: 'Unmatched bills',
    checkIds: ['unmatched-bills', 'bill-links', 'bill-changes'],
    action: { label: 'Open Bills', view: 'bills' },
  },
  {
    id: 'import-gaps',
    title: 'Gaps in imports',
    checkIds: ['import-gaps', 'dormant-accounts', 'unknown-accounts'],
    action: { label: 'Open Import', view: 'import' },
  },
  {
    id: 'balance-drift',
    title: 'Balance drift',
    checkIds: ['locked-month-drift', 'statement-snapshot'],
    action: { label: 'Open Data health', view: 'health' },
  },
];

function buildStep(
  def: (typeof STEP_DEFS)[number],
  checks: readonly HealthCheck[],
): MonthEndStep {
  const selected = checks.filter((check) => def.checkIds.includes(check.id));
  const issues = selected.filter((check) => check.severity === 'warning' || check.severity === 'critical');
  const notes = selected.filter((check) => check.severity === 'info');
  const shown = [...issues, ...notes];
  const items = shown.flatMap((check) =>
    check.items.length > 0 ? check.items.map((item) => `${check.title}: ${item}`) : [`${check.title}: ${check.summary}`],
  );
  const status: MonthEndStepStatus = issues.length > 0 ? 'review' : notes.length > 0 ? 'note' : 'ok';
  const summary = issues.length > 0
    ? `${issues.length} finding${issues.length === 1 ? '' : 's'} need${issues.length === 1 ? 's' : ''} review.`
    : notes.length > 0
      ? `${notes.length} note${notes.length === 1 ? '' : 's'} to check.`
      : 'Clear.';
  return { id: def.id, title: def.title, status, summary, items, action: def.action };
}

export function buildMonthEndGuide(
  ds: Dataset,
  engine: Engine,
  year: number,
  month: number,
  options: Omit<DataHealthOptions, 'year' | 'month'> = {},
): MonthEndGuide {
  const report = buildDataHealth(ds, engine, { ...options, year, month });
  const steps = STEP_DEFS.map((def) => buildStep(def, report.checks));
  const passed = steps.filter((step) => step.status === 'ok').length;
  return {
    status: steps.some((step) => step.status === 'review') ? 'review' : 'ok',
    passed,
    total: steps.length,
    steps,
  };
}
