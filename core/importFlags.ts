/**
 * PIP and Universal Credit are already scheduled income in FinanceHub: the
 * Income page holds their dates and amounts, so importing the bank's benefit
 * credit as well would count the same money twice.
 *
 * A staged benefit row is unticked only when the plan really carries that
 * payment. A credit the schedule does not have — no schedule at all, a month it
 * skipped, a zero-amount row, or a second payment in the same month — stays
 * ticked so it can be added without editing the schedule first.
 */
import type { Dataset } from './engine.ts';
import { plannedPayments, type IncomeScheme } from './incomePlan.ts';

const PIP = /personal independence|\bpip\b/i;
const UC = /universal credit|\buc\b/i;

/**
 * How far a credit may post from its planned date and still be that payment. A
 * settlement can lag the planned day, while PIP payments sit 28 days apart, so
 * a few days cannot swallow the next one.
 */
const BENEFIT_DAY_TOLERANCE = 3;

const DAY = 86_400_000;

const isoOf = (time: number) => new Date(time).toISOString().slice(0, 10);

function schemeFor(row: { description: string; type: string }): IncomeScheme | null {
  if (row.type !== 'Income') return null;
  const text = String(row.description ?? '').toLocaleLowerCase('en-GB');
  if (PIP.test(text)) return 'pip';
  if (UC.test(text)) return 'uc';
  return null;
}

/** True when the bank credit is a benefit payment the Income page already counts. */
export function isScheduledBenefitRow(
  ds: Dataset,
  row: { description: string; type: string; date: string },
): boolean {
  const scheme = schemeFor(row);
  if (!scheme) return false;
  const day = Date.parse(`${row.date}T00:00:00Z`);
  if (!Number.isFinite(day)) return false;
  const from = isoOf(day - BENEFIT_DAY_TOLERANCE * DAY);
  const to = isoOf(day + BENEFIT_DAY_TOLERANCE * DAY);
  // A zero-amount row carries no money, so the bank's credit is the only record
  // of that payment and has to be added rather than unticked.
  return plannedPayments(ds, scheme, from, to).some((payment) => payment.amountPence > 0);
}
