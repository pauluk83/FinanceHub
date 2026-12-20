/**
 * Scheduled rows in a bank import.
 *
 * PIP and Universal Credit are already scheduled income in FinanceHub: the
 * Income page holds their dates and amounts, so importing the bank's benefit
 * credit as well would count the same money twice. Bills are the same: the
 * Bills page already counts each scheduled bill, so its bank debit starts
 * unticked in the review grid.
 *
 * A staged row is unticked only when the plan really carries that payment. A
 * credit or debit the schedule does not carry — no schedule at all, a month it
 * skipped, a zero-amount row, or a different amount or date — stays ticked so
 * it can be added without editing the plan first.
 */
import { buildEngine, type Dataset } from './engine.ts';
import { plannedPayments, type IncomeScheme } from './incomePlan.ts';
import { normaliseMerchant } from './importRules.ts';

const PIP = /personal independence|\bpip\b/i;
const UC = /universal credit|\buc\b/i;
const DWP = /\bdwp\b|department for work/i;

/**
 * How far a credit may post from its planned date and still be that payment. A
 * settlement can lag the planned day, while PIP payments sit 28 days apart, so
 * a few days cannot swallow the next one.
 */
const BENEFIT_DAY_TOLERANCE = 3;

/** Bills may be taken a week before the next month's due date. */
const EARLY_BILL_DAYS = 7;

/** A bill payment under this share of the planned amount is a different charge. */
const BILL_PAYMENT_COVERAGE = 0.8;

const DAY = 86_400_000;

const isoOf = (time: number) => new Date(time).toISOString().slice(0, 10);
const dayTime = (date: string) => Date.parse(`${date}T00:00:00Z`);

export interface ScheduleRow {
  description: string;
  type: string;
  date: string;
  amountPence?: number;
  /** The account the row will land on; blank skips the account check. */
  account?: string;
}

export interface ScheduleChecker {
  isScheduledBenefitRow(row: ScheduleRow): boolean;
  isScheduledBillRow(row: ScheduleRow): boolean;
}

function benefitSchemeFor(row: ScheduleRow): IncomeScheme | 'dwp' | null {
  if (row.type !== 'Income') return null;
  const text = String(row.description ?? '').toLocaleLowerCase('en-GB');
  if (PIP.test(text)) return 'pip';
  if (UC.test(text)) return 'uc';
  if (DWP.test(text)) return 'dwp';
  return null;
}

function paymentAmountMatches(plannedPence: number, rowPence: number | undefined): boolean {
  if (rowPence === undefined || !Number.isFinite(rowPence)) return true;
  const tolerance = Math.max(100, Math.round(plannedPence * 0.1));
  return Math.abs(Math.abs(rowPence) - plannedPence) <= tolerance;
}

const words = (value: unknown) => String(value ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * A bill name must appear as whole words in the bank description. Spacing is
 * free, so "PURE GYM" and "PUREGYM" both match a bill named PureGym.
 */
function billNameMatches(description: unknown, billName: string): boolean {
  const descriptionWords = words(normaliseMerchant(String(description ?? '')));
  const nameWords = words(billName);
  if (descriptionWords.length === 0 || nameWords.length === 0) return false;
  if (` ${descriptionWords.join(' ')} `.includes(` ${nameWords.join(' ')} `)) return true;
  const compact = nameWords.join('');
  if (compact.length < 4) return false;
  for (let start = 0; start < descriptionWords.length; start += 1) {
    let joined = '';
    for (let end = start; end < descriptionWords.length && joined.length < compact.length; end += 1) {
      joined += descriptionWords[end];
      if (joined === compact) return true;
      if (!compact.startsWith(joined)) break;
    }
  }
  return false;
}

function nextMonth(year: number, month: number): [number, number] {
  return month === 12 ? [year + 1, 1] : [year, month + 1];
}

/**
 * One dataset snapshot for a whole staging run, so a large file builds the
 * engine once and reuses each month's scheduled bills and payment windows.
 */
export function scheduleChecker(ds: Dataset): ScheduleChecker {
  let engine: ReturnType<typeof buildEngine> | null = null;
  const billMonths = new Map<string, ReturnType<ReturnType<typeof buildEngine>['scheduledBills']>>();
  const paymentWindows = new Map<string, ReturnType<typeof plannedPayments>>();

  const billsFor = (year: number, month: number) => {
    const key = `${year}-${month}`;
    let list = billMonths.get(key);
    if (!list) {
      engine ??= buildEngine(ds);
      list = engine.scheduledBills(year, month);
      billMonths.set(key, list);
    }
    return list;
  };

  const paymentsNear = (scheme: IncomeScheme, day: number) => {
    const from = isoOf(day - BENEFIT_DAY_TOLERANCE * DAY);
    const to = isoOf(day + BENEFIT_DAY_TOLERANCE * DAY);
    const key = `${scheme}|${from}|${to}`;
    let payments = paymentWindows.get(key);
    if (!payments) {
      // A zero-amount row carries no money, so the bank's credit is the only
      // record of that payment and has to be added rather than unticked.
      payments = plannedPayments(ds, scheme, from, to).filter((payment) => payment.amountPence > 0);
      paymentWindows.set(key, payments);
    }
    return payments;
  };

  function isScheduledBenefitRow(row: ScheduleRow): boolean {
    const kind = benefitSchemeFor(row);
    if (!kind) return false;
    const day = dayTime(String(row.date ?? ''));
    if (!Number.isFinite(day)) return false;
    const schemes: IncomeScheme[] = kind === 'dwp' ? ['pip', 'uc'] : [kind];
    const payments = schemes.flatMap((scheme) => paymentsNear(scheme, day));
    if (payments.length === 0) return false;
    // A named scheme is the payment itself; a generic DWP credit needs the
    // amount to match one of the PIP or UC payments already on the plan.
    return kind !== 'dwp' || payments.some((payment) => paymentAmountMatches(payment.amountPence, row.amountPence));
  }

  /**
   * True when the bank debit is a scheduled bill the Bills page already counts.
   * The date, account, name and amount follow the engine's own rule: a payment
   * settles the bill in its own month, or next month's bill when taken within a
   * week before that bill is due, at no less than four fifths of the plan.
   */
  function isScheduledBillRow(row: ScheduleRow): boolean {
    if (row.type !== 'Expense') return false;
    const date = String(row.date ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    if (!Array.isArray(ds.bills) || ds.bills.length === 0) return false;
    if (!ds.settings) return false;
    const rowDay = dayTime(date);
    if (!Number.isFinite(rowDay)) return false;

    const year = Number(date.slice(0, 4));
    const month = Number(date.slice(5, 7));
    const current = billsFor(year, month);
    const [nextYear, nextMonthNumber] = nextMonth(year, month);
    const following = billsFor(nextYear, nextMonthNumber);
    const names = new Set([...current.map((bill) => bill.name), ...following.map((bill) => bill.name)]);
    const account = String(row.account ?? '').trim();
    const amount = row.amountPence !== undefined && Number.isFinite(row.amountPence)
      ? Math.abs(Number(row.amountPence))
      : null;

    for (const name of names) {
      const thisMonth = current.find((bill) => bill.name === name);
      const next = following.find((bill) => bill.name === name);
      // Mirror the engine's paymentDueDate: an early payment belongs to the
      // next month's bill, while any other payment belongs to its own month.
      let scheduled = thisMonth;
      if (next) {
        const nextDue = dayTime(next.dueDate);
        if (Number.isFinite(nextDue)
          && rowDay >= nextDue - EARLY_BILL_DAYS * DAY
          && rowDay < nextDue) {
          scheduled = next;
        }
      }
      if (!scheduled || scheduled.amountPence <= 0) continue;
      if (account && scheduled.account !== account) continue;
      if (amount !== null && amount < Math.ceil(scheduled.amountPence * BILL_PAYMENT_COVERAGE)) continue;
      if (billNameMatches(row.description, name)) return true;
    }
    return false;
  }

  return { isScheduledBenefitRow, isScheduledBillRow };
}

/** True when the bank credit is a benefit payment the Income page already counts. */
export function isScheduledBenefitRow(ds: Dataset, row: ScheduleRow): boolean {
  return scheduleChecker(ds).isScheduledBenefitRow(row);
}

/** True when the bank debit is a scheduled bill the Bills page already counts. */
export function isScheduledBillRow(ds: Dataset, row: ScheduleRow): boolean {
  return scheduleChecker(ds).isScheduledBillRow(row);
}
