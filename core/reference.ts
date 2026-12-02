/**
 * Documented adjustments to the retired workbook's own figures.
 *
 * The workbook is no longer the running truth: it counted movements between the
 * user's own accounts as income and spending, and entries were recorded after it
 * was retired. The parity gate and the reconciliation report must apply the same
 * adjustments, or they disagree about a budget that is actually correct. Keeping
 * them here means there is one list to change, not two.
 *
 * Nothing in this module changes a budget figure; it only states what the
 * workbook baseline is expected to become.
 */

export type MonthAdjustment = { incomePence: number; expensesPence: number };

/** Money moved between the user's own bank accounts, booked as income/expense. */
export const INTERNAL_TRANSFERS: Record<number, MonthAdjustment> = {
  2: { incomePence: 67500, expensesPence: 0 },
  3: { incomePence: 109419, expensesPence: 0 },
  4: { incomePence: 33000, expensesPence: 11821 },
  5: { incomePence: 10000, expensesPence: 12394 },
  7: { incomePence: 0, expensesPence: 1000 },
  8: { incomePence: 0, expensesPence: 2000 },
  9: { incomePence: 3000, expensesPence: 20000 },
  10: { incomePence: 57000, expensesPence: 25000 },
};

/**
 * Entries recorded after the workbook was retired (November 2026).
 *
 * £38.45 of spending was posted by hand before the As-Of date, then the
 * November Starling statement arrived. It adds £191.17 of income (cash
 * deposits of £130.00 and £40.00, a £10.17 Amazon refund and an £11.00 lottery
 * win) and moves expenses by £1,288.79:
 *
 *   - 1-7 November: £161.61 the workbook had recorded in October (the 1 November
 *     O2, Greene King and Amazon payments and the £5 lottery), plus the four
 *     7 November rows;
 *   - 8-27 November: £883.26 of card spending, £130.18 of Dan cash, £90.00 of
 *     Steve's loans and £55.94 of fuel;
 *   - 29-30 November: £8.17 Tesco, £37.39 Virgin Media and £30.00 to Dan;
 *   - Metlife's £11.00 was taken after all, and Virgin's November amount is
 *     £37.39, so the plan and the logged payment both carry the new figures;
 *   - the two Zable purchases the November repayments cleared (£42.10 and
 *     £57.94), which a Starling export never carries.
 *
 * The £10 received from Revolut on 13 November is income here rather than a
 * transfer, because Revolut has no opening balance in the budget to take it from.
 */
export const LIVE_TRANSACTIONS: Record<number, MonthAdjustment> = {
  11: { incomePence: 20117, expensesPence: 155044 },
};

/**
 * Of November's live rows, the ones dated on or before the workbook's own As-Of
 * date (2026-11-07, not the dataset's later one). Only these already move the
 * 7 November balance: the statement rows land after it.
 */
export const NOVEMBER_THROUGH_ASOF_PENCE = 2950;

/**
 * The £6.50 Dan payment, the four 7 November rows that changed owed, and the
 * £90.00 of Steve's loans the statement added.
 */
export const LIVE_OWED_PENCE = 10500;

/** The November rent payment was skipped because the account was in credit. */
export const NOVEMBER_RENT_SKIPPED_PENCE = 50000;

const ZERO: MonthAdjustment = { incomePence: 0, expensesPence: 0 };

export const internalTransferTotals = Object.values(INTERNAL_TRANSFERS).reduce(
  (sum, month) => ({
    incomePence: sum.incomePence + month.incomePence,
    expensesPence: sum.expensesPence + month.expensesPence,
  }),
  { incomePence: 0, expensesPence: 0 },
);

const liveTotals = Object.values(LIVE_TRANSACTIONS).reduce(
  (sum, month) => ({
    incomePence: sum.incomePence + month.incomePence,
    expensesPence: sum.expensesPence + month.expensesPence,
  }),
  { incomePence: 0, expensesPence: 0 },
);

export type WorkbookMonth = {
  month: number;
  incomePence: number;
  expensesPence: number;
  netPence?: number;
  owedPence: number;
};

/** What one month's income, expenses, net and owed should be once adjusted. */
export function adjustedMonth(month: WorkbookMonth) {
  const internal = INTERNAL_TRANSFERS[month.month] ?? ZERO;
  const live = LIVE_TRANSACTIONS[month.month] ?? ZERO;
  const rentSkip = month.month === 11 ? NOVEMBER_RENT_SKIPPED_PENCE : 0;
  const incomePence = month.incomePence - internal.incomePence + live.incomePence;
  const expensesPence = month.expensesPence - internal.expensesPence + live.expensesPence - rentSkip;
  return {
    incomePence,
    expensesPence,
    netPence: incomePence - expensesPence,
    owedPence: month.owedPence + (month.month >= 11 ? LIVE_OWED_PENCE : 0),
  };
}

export type WorkbookYtd = { incomePence: number; expensesPence: number; totalOwedPence: number };

/** Year-to-date expectations for the as-of month. */
export function adjustedYtd(ytd: WorkbookYtd) {
  const incomePence = ytd.incomePence - internalTransferTotals.incomePence + liveTotals.incomePence;
  const expensesPence = ytd.expensesPence - internalTransferTotals.expensesPence + liveTotals.expensesPence - NOVEMBER_RENT_SKIPPED_PENCE;
  return {
    incomePence,
    expensesPence,
    netPence: incomePence - expensesPence,
    totalOwedPence: ytd.totalOwedPence + LIVE_OWED_PENCE,
  };
}

export type WorkbookCurrentMonth = { incomePence: number; expensesPence: number; owedPence: number };

/** The current-month dashboard block (Monthly_Overview U9/U10/U13/U15). */
export function adjustedCurrentMonth(view: WorkbookCurrentMonth) {
  const live = LIVE_TRANSACTIONS[11] ?? ZERO;
  const incomePence = view.incomePence + live.incomePence;
  const expensesPence = view.expensesPence + live.expensesPence - NOVEMBER_RENT_SKIPPED_PENCE;
  return {
    incomePence,
    expensesPence,
    netPence: incomePence - expensesPence,
    owedPence: view.owedPence + LIVE_OWED_PENCE,
  };
}
