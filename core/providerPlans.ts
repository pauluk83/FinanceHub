/**
 * Repeat a provider sheet's newest year through a plan year.
 *
 * The imported sheets stop at their 2027/2028 blocks, so a trip, a bill or a
 * balance beyond that had no rows to read. The next year's figures are the best
 * picture of the future the budget has, so every missing year copies them and
 * chains from the year before. O2, Virgin Media and Pure Cremation are contracts
 * with their own end dates and are deliberately left alone.
 *
 * Pure: no I/O, no clock reads, integer pence only.
 */
import { MONTHS, type Dataset } from './engine.ts';
import { baselineFor, billPeriodEndMonth, recalculate, sortRows, type LedgerSpec } from './providerLedger.ts';
import { carryForwardProviderYears } from './providerCarry.ts';

/** Every year the provider sheets are kept up to. */
export const PLAN_LAST_YEAR = 2040;

/** The sheets that follow a monthly or annual pattern and can be repeated. */
export const PLAN_PROVIDERS: Record<string, LedgerSpec> = {
  water: { rowsKey: 'statement', formula: 'cashflow', monthly: true },
  ovo: { rowsKey: 'statement', formula: 'cashflow', monthly: true },
  parkXmas: { rowsKey: 'statement', formula: 'savings', monthly: true },
  councilTax: { rowsKey: 'entries', formula: 'amount', monthly: false },
  rent: { rowsKey: 'entries', formula: 'amount', monthly: false },
};

const DAY = 86_400_000;
const dayOf = (date: unknown) => Date.parse(`${String(date ?? '')}T00:00:00Z`);
const isoOf = (time: number) => new Date(time).toISOString().slice(0, 10);

/** Rows of one kind seven days apart: the rent's weekly charge series. */
function weeklyAt(rows: readonly { date?: string; ref?: string; description?: string }[], index: number): boolean {
  const label = (row?: { ref?: string; description?: string }) => `${row?.ref ?? ''}|${row?.description ?? ''}`;
  const time = dayOf(rows[index]?.date);
  if (!Number.isFinite(time)) return false;
  return [index - 1, index + 1].some((other) => {
    const neighbour = rows[other];
    const neighbourTime = dayOf(neighbour?.date);
    return Number.isFinite(neighbourTime)
      && label(neighbour) === label(rows[index])
      && Math.round(Math.abs(neighbourTime - time) / DAY) === 7;
  });
}

/**
 * The template's dates moved into another year. A row that sits in a weekly
 * series (the rent charges) keeps its weekday, so the rent stays on Mondays; a
 * monthly or annual row (council tax, a 27th payment) keeps its day of the month.
 */
export function repeatedDates(rows: readonly { date?: string; ref?: string; description?: string }[], year: number): string[] {
  return rows.map((row, index) => {
    const time = dayOf(row.date);
    if (!Number.isFinite(time)) return String(row.date ?? '');
    const source = new Date(time);
    const base = Date.UTC(year, source.getUTCMonth(), source.getUTCDate());
    if (!weeklyAt(rows, index)) return isoOf(base);
    const drift = (source.getUTCDay() - new Date(base).getUTCDay() + 7) % 7;
    return isoOf(base + (drift > 3 ? drift - 7 : drift) * DAY);
  });
}

function highestRowNumber(provider: any): number {
  const numbers: number[] = [];
  const collect = (rows: unknown) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) if (Number.isFinite(row?.row)) numbers.push(Number(row.row));
  };
  collect(provider?.statement);
  collect(provider?.entries);
  for (const block of Object.values(provider?.years ?? {})) collect((block as any)?.rows);
  return Math.max(0, ...numbers);
}

/** One year of rows: the template's amounts with the year's dates and fresh row numbers. */
export function repeatYear(rows: any[], year: number, spec: LedgerSpec, nextRow: () => number): any[] {
  const copy = rows.map((row) => {
    const next = { ...row, balancePence: 0, row: nextRow() };
    delete next.balanceOverridePence;
    delete next.totalPaidOverridePence;
    return next;
  });
  if (!spec.monthly) {
    const dates = repeatedDates(rows, year);
    copy.forEach((row, index) => {
      row.date = dates[index];
      if ('matched' in row) row.matched = '';
    });
    copy.sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')));
  }
  return copy;
}

/**
 * Fill every missing year up to `lastYear` from the newest block and chain the
 * balances. Returns the years it created, so a caller can report or test them.
 */
export function extendProviderYears(provider: any, spec: LedgerSpec, lastYear = PLAN_LAST_YEAR): number[] {
  const years = provider?.years;
  if (!provider || !years || typeof years !== 'object') return [];
  const known = Object.keys(years).map(Number).filter((year) => Number.isInteger(year)).sort((a, b) => a - b);
  const templateYear = known.at(-1);
  if (templateYear === undefined) return [];
  const template = years[String(templateYear)]?.rows;
  if (!Array.isArray(template) || template.length === 0) return [];

  let rowNumber = highestRowNumber(provider) + 1;
  const created: number[] = [];
  for (let year = templateYear + 1; year <= lastYear; year += 1) {
    const existing = years[String(year)];
    if (Array.isArray(existing?.rows) && existing.rows.length > 0) continue;
    years[String(year)] = {
      year,
      openingPence: 0,
      closingPence: 0,
      rows: repeatYear(template, year, spec, () => {
        rowNumber += 1;
        return rowNumber;
      }),
    };
    created.push(year);
  }
  if (created.length > 0) {
    // Each new year starts where the year before it closed.
    carryForwardProviderYears(provider, spec, templateYear, template, years[String(templateYear)]?.openingPence);
  }
  return created;
}

/** Extend every plan provider on the dataset; excluded sheets are never touched. */
/**
 * Pure Cremation is paid off in December 2027, so the plan stops there.
 *
 * The bill is removed with an ordinary dated bill change from 2028 onwards, so
 * the Bills page hides it for that year and later, the engine stops scheduling
 * it, and Bill changes can bring it back if the plan is ever reopened.
 */
export function endPureCremationPlan(dataset: Dataset) {
  const provider = dataset.providers?.pureCremation as { paymentsRemaining?: number } | undefined;
  if (provider) provider.paymentsRemaining = 0;
  const bill = (dataset.bills ?? []).find((entry) => /pure\s*cremation/i.test(entry.name));
  if (!bill) return;
  const changes = dataset.billChanges ?? [];
  if (changes.some((change) => change.bill === bill.name && change.skip === true && !change.appliesTo)) return;
  dataset.billChanges = [...changes, {
    bill: bill.name,
    appliesFrom: '2028-01-01',
    appliesTo: '',
    amountOverridePence: null,
    dueDateOverride: '',
    dueDayOverride: null,
    changeType: 'Plan paid off',
    note: 'Paid off in December 2027',
    skip: true,
  }];
}

/** The Pure Cremation bill exactly as its sheet defines it. */
export const PURE_CREMATION_BILL = {
  row: 54,
  name: 'Pure Cremation',
  amountPence: 10666,
  dueDayLabel: '27th',
  dueDay: 27,
  linkedSheet: 'Pure Cremation',
  frequency: 'Monthly',
  latestBalancePence: 138668,
  latestPaymentPence: 10666,
  sortOrder: 5,
  active: true,
  effectiveFrom: '',
  paymentMethod: 'Standing Order',
  baseAmountPence: 10666,
  baseDueDay: 27,
};

/**
 * Put the Pure Cremation bill back when it was deleted from every year.
 *
 * Removing a bill from a future year is a dated skip, and this plan's skip runs
 * from 2028. A whole-bill delete takes the record and that skip with it, which
 * drops the bill out of 2026 and 2027 as well — the years it is actually paid.
 * Restoring the record and re-applying the payoff leaves the plan exactly as it
 * should be: paid in 2026 and 2027, gone from 2028 on.
 */
export function restorePureCremationBill(dataset: Dataset): boolean {
  if (!dataset.providers?.pureCremation) return false;
  const bills = (dataset.bills ??= []);
  if (bills.some((entry) => /pure\s*cremation/i.test(String(entry.name ?? '')))) return false;
  bills.push({ ...PURE_CREMATION_BILL });
  endPureCremationPlan(dataset);
  return true;
}

/**
 * Re-align a later block's month and bill period to the sheet it repeats.
 *
 * An early carry forward copied the wrong labels into the future blocks, so a
 * year could show January's bill period on March's row. Position is the month
 * order, so labels only ever move — a balance never does.
 */
export function alignMonthsToTemplate(rows: any[], template: any[]): boolean {
  if (!Array.isArray(rows) || !Array.isArray(template) || rows.length !== template.length) return false;
  let changed = false;
  rows.forEach((row, index) => {
    const source = template[index];
    if (!source) return;
    if (source.month && row.month !== source.month) {
      row.month = source.month;
      changed = true;
    }
    if (source.billPeriod && row.billPeriod !== source.billPeriod) {
      row.billPeriod = source.billPeriod;
      changed = true;
    }
  });
  return changed;
}

/**
 * Put every monthly statement row in the month its bill period ends in.
 *
 * Ovo issues a statement after its 17th-16th period closes, so 17 Nov - 16 Dec
 * belongs to December and 17 Dec - 16 Jan to January. The imported sheet filed
 * each row under the month the period started. Amounts stay with their period;
 * only the month label and row order change, and the balances are re-chained
 * so each year still closes on the same figure. Returns true when a row moved.
 */
export function realignMonthsToBillEnd(provider: any, spec: LedgerSpec, liveYear: number): boolean {
  const statement = provider?.[spec.rowsKey];
  const liveRows: any[] = Array.isArray(statement) ? statement : [];
  const opening = liveRows.length > 0
    ? baselineFor(spec, liveRows, provider?.ledgerOpeningPence)
    : Number.isFinite(provider?.openingPence) ? Number(provider.openingPence) : 0;

  const relabel = (rows: any[]): boolean => {
    let moved = false;
    for (const row of rows) {
      if (!row || !(MONTHS as readonly string[]).includes(String(row.month ?? ''))) continue;
      const end = billPeriodEndMonth(row.billPeriod);
      if (!end || row.month === end) continue;
      row.month = end;
      moved = true;
    }
    return moved;
  };

  let changed = false;
  if (liveRows.length > 0 && relabel(liveRows)) {
    sortRows(liveRows, spec);
    recalculate(spec, liveRows, opening);
    changed = true;
  }
  for (const block of Object.values(provider?.years ?? {}) as any[]) {
    if (!Array.isArray(block?.rows) || block.rows.length === 0) continue;
    if (relabel(block.rows)) {
      sortRows(block.rows, spec);
      changed = true;
    }
  }
  if (!changed) return false;

  carryForwardProviderYears(provider, spec, liveYear, liveRows, opening);
  return true;
}

/**
 * Lay out every later year from the reference sheet, with the bill left blank.
 *
 * The generated years only carried the standing order, and a repeated bill
 * would be a guess at a statement that has not arrived. So each month from
 * `fromYear` onwards keeps the worksheet's month, bill period and payment, has
 * its bill cleared to nothing for the owner to type in, and chains its balance
 * from the reference year's close.
 *
 * Pure: no I/O, no clock reads, integer pence only.
 */
export function blankYearBills(
  provider: any,
  spec: LedgerSpec,
  fromYear: number,
  lastYear = PLAN_LAST_YEAR,
): number[] {
  const template: any[] = provider?.[spec.rowsKey] ?? [];
  const rows = template.filter((row) => row && row.month && row.month !== 'Opening Balance');
  if (rows.length === 0) return [];

  const byMonth = new Map<string, { billPeriod?: string; payment: number }>();
  for (const row of rows) {
    byMonth.set(String(row.month), {
      billPeriod: typeof row.billPeriod === 'string' ? row.billPeriod : undefined,
      payment: Number(row.paymentPence) || 0,
    });
  }

  const changed: number[] = [];
  for (let year = fromYear; year <= lastYear; year += 1) {
    const block = provider?.years?.[String(year)];
    if (!block || !Array.isArray(block.rows) || block.rows.length === 0) continue;
    let touched = false;
    for (const row of block.rows) {
      if ((Number(row.billAmountPence) || 0) !== 0) {
        row.billAmountPence = 0;
        touched = true;
      }
      // Credit and a refund both come from a statement that has not arrived.
      if ((Number(row.creditPence) || 0) !== 0) {
        row.creditPence = 0;
        touched = true;
      }
      if ((Number(row.refundPence) || 0) !== 0) {
        row.refundPence = 0;
        touched = true;
      }
      const source = byMonth.get(String(row.month));
      if (!source) continue;
      if (source.billPeriod && row.billPeriod !== source.billPeriod) {
        row.billPeriod = source.billPeriod;
        touched = true;
      }
      if ((Number(row.paymentPence) || 0) !== source.payment) {
        row.paymentPence = source.payment;
        touched = true;
      }
    }
    if (!touched) continue;
    block.totalPaymentPence = block.rows.reduce((sum: number, row: any) => sum + (Number(row.paymentPence) || 0), 0);
    block.totalPaidPence = 0;
    changed.push(year);
  }

  if (changed.length > 0) {
    // The reference year's close is where the first blank year opens.
    carryForwardProviderYears(provider, spec, fromYear - 1, template);
  }
  return changed;
}

/**
 * The rows a missing year is patterned on: the newest block that still has
 * rows, or the sheet itself when no block does. The year those rows belong to
 * is where the plan starts, so the year after it is the first one to lay out.
 */
function patternFor(provider: any, spec: LedgerSpec): { firstYear: number; rows: any[] } | null {
  const years = provider?.years ?? {};
  const known = Object.keys(years).map(Number).filter((year) => Number.isInteger(year)).sort((a, b) => a - b);
  let newest: number | undefined;
  for (let index = known.length - 1; index >= 0; index -= 1) {
    const candidate = years[String(known[index])]?.rows;
    if (Array.isArray(candidate) && candidate.length > 0) {
      newest = known[index];
      break;
    }
  }
  const sheet = provider?.[spec.rowsKey];
  const rows = newest !== undefined ? years[String(newest)].rows : Array.isArray(sheet) ? sheet : [];
  if (!Array.isArray(rows) || rows.length === 0) return null;
  // The live year comes from the sheet, so the plan starts the year after it —
  // even when the block for that next year was saved without rows.
  const stated = Number(provider?.year ?? provider?.targetYear);
  const firstYear = Number.isInteger(stated) && stated > 0
    ? stated + 1
    : newest !== undefined
      ? newest + 1
      : known[0];
  if (!Number.isInteger(firstYear) || firstYear <= 0) return null;
  return { firstYear, rows };
}

/**
 * Fill a year block that exists but carries no rows, and any year missing after
 * the sheet's own year.
 *
 * A saved budget can hold a block with the right year and no rows (an earlier
 * extension skipped it, because it only ever appended after the newest block),
 * which opens on an empty statement. The rows are patterned on the newest block
 * that has them, so the months, bill periods and payments come back, and the
 * balances are chained from the sheet. Existing rows are never replaced, so a
 * typed statement is safe.
 */
export function fillEmptyProviderYears(
  provider: any,
  spec: LedgerSpec,
  lastYear = PLAN_LAST_YEAR,
): number[] {
  const years = provider?.years;
  if (!provider || !years || typeof years !== 'object') return [];
  const pattern = patternFor(provider, spec);
  if (!pattern || pattern.firstYear > lastYear) return [];

  let rowNumber = highestRowNumber(provider) + 1;
  const filled: number[] = [];
  for (let year = pattern.firstYear; year <= lastYear; year += 1) {
    const existing = years[String(year)];
    if (Array.isArray(existing?.rows) && existing.rows.length > 0) continue;
    years[String(year)] = {
      year,
      openingPence: Number(existing?.openingPence) || 0,
      closingPence: 0,
      rows: repeatYear(pattern.rows, year, spec, () => {
        rowNumber += 1;
        return rowNumber;
      }),
    };
    filled.push(year);
  }

  if (filled.length > 0) {
    const fromYear = pattern.firstYear - 1;
    const fromRows = years[String(fromYear)]?.rows ?? provider?.[spec.rowsKey] ?? pattern.rows;
    carryForwardProviderYears(provider, spec, fromYear, fromRows, years[String(fromYear)]?.openingPence);
  }
  return filled;
}

/**
 * Keep every plan provider laid out through the plan year, on every load.
 *
 * This is not a data fix: a build can only record a fix once, so a budget that
 * ran one on an already-empty block would stay empty for good. Healing the
 * shape each time the budget is read means the statement is there whichever
 * build saved it, and Ovo's future bills stay blank for the owner to type.
 */
export function fillPlanYears(
  dataset: { providers?: Record<string, any>; settings?: { targetYear?: number } },
  lastYear = PLAN_LAST_YEAR,
): Record<string, number[]> {
  const filled: Record<string, number[]> = {};
  for (const [key, spec] of Object.entries(PLAN_PROVIDERS)) {
    const provider = dataset.providers?.[key];
    if (!provider) continue;
    const years = fillEmptyProviderYears(provider, spec, lastYear);
    if (key === 'ovo' && years.length > 0) {
      const target = Number(dataset.settings?.targetYear) || 0;
      blankYearBills(provider, spec, target > 0 ? target + 1 : years[0]);
    }
    filled[key] = years;
  }
  return filled;
}

/** The last year a paid-off plan runs. */
export const PURE_CREMATION_END_YEAR = 2027;

/**
 * Record which year the live rows belong to, when the sheet never said.
 *
 * A sheet with no year reads its live rows for every year picked, so a plan
 * that ended in 2027 kept showing its last statement in 2030. Recording the
 * live year makes later years read their own block — and blank when there is
 * none.
 */
export function recordLiveYear(provider: any, year: number): boolean {
  if (!provider || !Number.isInteger(year)) return false;
  if (provider.year !== undefined || provider.targetYear !== undefined) return false;
  provider.year = year;
  return true;
}

/** Remove the year blocks after a plan's last year; returns the years removed. */
export function dropYearsAfter(provider: any, endYear: number): number[] {
  const years = provider?.years;
  if (!years || typeof years !== 'object') return [];
  const dropped: number[] = [];
  for (const key of Object.keys(years)) {
    const year = Number(key);
    if (!Number.isInteger(year) || year <= endYear) continue;
    delete years[key];
    dropped.push(year);
  }
  return dropped;
}

/**
 * Give a plan that is paid off in the summer a fresh opening balance line.
 *
 * Park Xmas clears its balance in August and a new plan starts in the autumn,
 * so each later year keeps an "Opening Balance" line after August for the owner
 * to fill in: the months after it stay empty until a payment is typed, and the
 * balance follows from the opening figure. Months that no longer carry a
 * payment stop saying "Paid Off", so the empty rows read blank.
 */
export function shapeRestartYear(provider: any, year: number, firstRestartYear: number): boolean {
  const rows = provider?.years?.[String(year)]?.rows;
  if (!Array.isArray(rows) || rows.length === 0) return false;
  const label = `${year} Opening Balance`;
  let changed = false;

  const augIndex = rows.findIndex((row) => String(row?.month ?? '') === 'Aug');
  const hasOpening = rows.some((row) => row?.opening === true || String(row?.month ?? '') === label);
  if (!hasOpening && augIndex >= 0) {
    rows.splice(augIndex + 1, 0, {
      month: label,
      opening: true,
      paymentPence: 0,
      balancePence: 0,
      totalPaidPence: 0,
      status: '',
    });
    changed = true;
  }

  for (const row of rows) {
    const month = (['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']).indexOf(String(row?.month ?? ''));
    if (month < 0 || String(row?.status ?? '') !== 'Paid Off') continue;
    if (year > firstRestartYear || month > 7) {
      row.status = '';
      changed = true;
    }
  }
  return changed;
}

export function extendProvidersToPlanYear(
  dataset: { providers?: Record<string, any> },
  lastYear = PLAN_LAST_YEAR,
): Record<string, number[]> {
  const created: Record<string, number[]> = {};
  for (const [key, spec] of Object.entries(PLAN_PROVIDERS)) {
    const provider = dataset.providers?.[key];
    if (!provider) continue;
    created[key] = extendProviderYears(provider, spec, lastYear);
  }
  return created;
}
