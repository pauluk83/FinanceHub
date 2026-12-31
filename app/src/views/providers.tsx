import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { ViewProps } from '../types';
import { Badge, Empty, Field, Section, Table } from '../components';
import { dateUk, download, gbp, MONTHS, MONTH_LONG, parseMoney, toCsv, todayIso } from '../format';
import { PAID_MARK, appendRow, balanceAsOf, baselineFor, billedTotalPence, billingCadenceMonths, billingMonthsFor, blankCell, clearRowOrder, hasManualOrder, isOpeningRow, isPaidValue, markPaidRows, paidThroughDate, quietPlanRows, recalculate, remainingPaymentsFor, reorderRows, sortRows, usagePenceFor, type LedgerColumn, type LedgerConfig } from '../providerLedger';
import { recalculateTelco, telcoRemainingMonths } from '../../../core/telco';
import { paymentPlan, type PaymentPlan } from '../../../core/paymentPlan';
import { applyProviderDueDay, providerBilling } from '../providerSetup';
import { sheetNameForProviderKey } from '../billSheets';
import { ensureRowsForEdit, rowsForEdit, rowsForYear } from '../../../core/providerYears';
import { carryForwardProviderYears } from '../../../core/providerCarry';
import { applyProviderPayment, PAYMENT_PLANS } from '../../../core/providerBillLink';
import { applyMonthlyPaymentChange, applyMonthlyRentChange, rentBalanceThrough, rentChangeTargets, rentPaymentTargets, weeklyRentPence } from '../../../core/rent';
import { buildExcelWorkbook, buildPrintReport } from '../../../core/exporters';
import { printHtml } from '../print';
import type { VaultSecrets } from '../vault';
import { useToday } from '../useToday';

const asset = (file: string) => `${import.meta.env.BASE_URL}${file}`;

/** A provider can carry its own uploaded logo; fall back to the bundled mark. */
const providerLogoSrc = (provider: any, fallback: string) =>
  typeof provider?.logoData === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/.test(provider.logoData)
    ? provider.logoData
    : asset(fallback);

const providerCustomLogo = (provider: any) =>
  typeof provider?.logoData === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/.test(provider.logoData)
    ? provider.logoData as string
    : undefined;

type AutoPayment = { bill: string; amountPence: number; dueDate: string; paid: boolean; fromLog?: boolean };
type ContractTier = { label: string; amountPence: number };
type ProviderContract = {
  accountName?: string;
  accountNumber?: string;
  mobileNumber?: string;
  length?: string;
  remaining?: string;
  endDate?: string;
  tiers?: ContractTier[];
  contractAmountPence?: number;
  paymentsPence?: number;
  remainingPaymentsPence?: number;
};

const RENT_CONFIG: LedgerConfig = {
  rowsKey: 'entries',
  formula: 'amount',
  monthly: false,
  note: 'Edit or remove any rent line; balances recalculate in date order.',
  defaults: { date: '', ref: 'Rent Due', description: 'Rent Charge', amountPence: '0.00', matched: '' },
  columns: [
    { key: 'date', label: 'Date', edit: 'date' },
    { key: 'ref', label: 'Ref', edit: 'text' },
    { key: 'description', label: 'Description', edit: 'text', options: ['Rent Charge', 'Payment', 'Rent Free Week', 'Adjustment'] },
    { key: 'amountPence', label: 'Amount', money: true, edit: 'money', blankZero: true },
    { key: 'balancePence', label: 'Balance', money: true, edit: 'money' },
    // A tick is matched, an empty box is not; the older "No" rows read as unticked.
    { key: 'matched', label: 'Matched', edit: 'check' },
  ],
};

/** The next 1 April after the as-of date: when a rent review is usually applied. */
function nextAprilDate(asOfDate: string): string {
  const year = Number(asOfDate.slice(0, 4)) || new Date().getFullYear();
  const month = Number(asOfDate.slice(5, 7)) || 1;
  return `${month >= 4 ? year + 1 : year}-04-01`;
}

export const CONFIG: Record<string, LedgerConfig> = {
  water: {
    rowsKey: 'statement',
    formula: 'cashflow',
    monthly: true,
    markPaidByDate: true,
    note: 'Monthly plan; bill periods arrive half-yearly. Balance = previous + payment − bill.',
    defaults: { month: 'Jan', billPeriod: '', billAmountPence: '0.00', paymentPence: '44.00' },
    columns: [
      { key: 'month', label: 'Month', edit: 'month' },
      { key: 'billPeriod', label: 'Bill period', edit: 'text' },
      // Bills arrive half-yearly, so a month without one reads empty: type the
      // figure on the month the bill lands.
      { key: 'billAmountPence', label: 'Bill', money: true, edit: 'money', blankZero: true },
      { key: 'paymentPence', label: 'Payment', money: true, edit: 'money' },
      { key: 'balancePence', label: 'Balance', money: true, edit: 'money' },
      // Ticked by the linked bill's due date, not typed.
      { key: 'paid', label: 'Paid', readOnlyBlank: true },
    ],
  },
  ovo: {
    rowsKey: 'statement',
    formula: 'cashflow',
    monthly: true,
    markPaidByDate: true,
    note: 'Statement periods run 17th to 16th and sit in the month the bill is produced (17 Nov - 16 Dec is in Dec). Balance = previous + payment + credit − bill − refund. The bill is what the period used; a refund is money Ovo paid back for credit you held.',
    defaults: { month: 'Jan', billPeriod: '', billAmountPence: '0.00', creditPence: '0.00', refundPence: '0.00', paymentPence: '109.00' },
    columns: [
      { key: 'month', label: 'Month', edit: 'month' },
      { key: 'billPeriod', label: 'Bill period', edit: 'text' },
      { key: 'billAmountPence', label: 'Bill', money: true, edit: 'money', blankZero: true },
      { key: 'creditPence', label: 'Credit', money: true, edit: 'money', blankZero: true },
      { key: 'refundPence', label: 'Refund', money: true, edit: 'money', blankZero: true },
      { key: 'paymentPence', label: 'Payment', money: true, edit: 'money' },
      { key: 'balancePence', label: 'Balance', money: true, edit: 'money' },
      // Ticked by the linked bill's due date, not typed.
      { key: 'paid', label: 'Paid', readOnlyBlank: true },
    ],
  },
  parkXmas: {
    rowsKey: 'statement',
    formula: 'savings',
    monthly: true,
    note: 'Savings plan; balance falls as payments are made and total paid accumulates.',
    markPaidByDate: true,
    quietUntilPaid: true,
    defaults: { month: 'Jan', paymentPence: '50.00', status: 'Owed' },
    columns: [
      { key: 'month', label: 'Month', edit: 'month' },
      // The plan is paid off each August from 2027, so the rest of that year and
      // every later year opens blank until a new plan's figures are typed.
      { key: 'paymentPence', label: 'Payment', money: true, edit: 'money', blankZeroFrom: '2027-09' },
      { key: 'balancePence', label: 'Balance', money: true, edit: 'money', blankZeroFrom: '2027-09' },
      { key: 'totalPaidPence', label: 'Total paid', money: true, edit: 'money', blankZeroFrom: '2027-09' },
      // Marked by the bill's due date, so a month that has not arrived says nothing.
      { key: 'paid', label: 'Paid', readOnlyBlank: true },
    ],
  },
  pureCremation: {
    rowsKey: 'statement',
    formula: 'savings',
    monthly: true,
    note: 'Starts in August 2026; earlier months are zero. Balance falls as payments are made.',
    markPaidByDate: true,
    quietUntilPaid: true,
    defaults: { month: 'Aug', paymentPence: '106.66', status: 'Owed' },
    columns: [
      { key: 'month', label: 'Month', edit: 'month' },
      { key: 'paymentPence', label: 'Payment', money: true, edit: 'money' },
      { key: 'balancePence', label: 'Balance', money: true, edit: 'money' },
      { key: 'totalPaidPence', label: 'Total paid', money: true, edit: 'money' },
      // Marked by the bill's due date, so a month that has not arrived says nothing.
      { key: 'paid', label: 'Paid', readOnlyBlank: true },
    ],
  },
  o2: {
    rowsKey: 'statement',
    formula: 'telco',
    monthly: true,
    markPaidByDate: true,
    note: 'Contract amounts by month. Balance = previous + payment − bill.',
    defaults: { month: 'Jan', amountPence: '0.00', paymentPence: '0.00' },
    columns: [
      { key: 'month', label: 'Month', edit: 'month' },
      { key: 'amountPence', label: 'Bill', money: true, edit: 'money', blankZero: true },
      // Blank until the bill is paid on its date, so an unpaid month shows the
      // contract's figure and the balance it leaves rather than a zero.
      { key: 'paymentPence', label: 'Payment', money: true, edit: 'money', blankZero: true },
      { key: 'balancePence', label: 'Balance', money: true, edit: 'money', blankZero: true },
      // Ticked by the linked bill's due date, not typed.
      { key: 'paid', label: 'Paid', readOnlyBlank: true },
    ],
  },
  virgin: {
    rowsKey: 'statement',
    formula: 'telco',
    monthly: true,
    markPaidByDate: true,
    note: 'Contract amounts by month; £32.99 from Oct 2026. Balance = previous + payment − bill.',
    defaults: { month: 'Jan', amountPence: '0.00', paymentPence: '0.00' },
    columns: [
      { key: 'month', label: 'Month', edit: 'month' },
      // The contract ends in September 2028, so nothing is left to show after it.
      { key: 'amountPence', label: 'Bill', money: true, edit: 'money', blankZero: true },
      { key: 'paymentPence', label: 'Payment', money: true, edit: 'money', blankZero: true },
      { key: 'balancePence', label: 'Balance', money: true, edit: 'money', blankZero: true, blankFrom: '2028-10' },
      // Ticked by the linked bill's due date, not typed.
      { key: 'paid', label: 'Paid', readOnlyBlank: true },
    ],
  },
  councilTax: {
    rowsKey: 'entries',
    formula: 'amount',
    monthly: false,
    note: 'Direct debit on the 27th; charge rows carry the annual opening balance. Balances recalculate in date order.',
    defaults: { date: '', ref: 'Direct Debit', description: '', amountPence: '0.00' },
    columns: [
      { key: 'date', label: 'Date', edit: 'date' },
      { key: 'ref', label: 'Ref', edit: 'text' },
      { key: 'description', label: 'Description', edit: 'text' },
      { key: 'amountPence', label: 'Amount', money: true, edit: 'money', blankZero: true },
      { key: 'balancePence', label: 'Balance', money: true, edit: 'money', blankZero: true },
    ],
  },
};

/** Field order for the compact phone cards, one array per line on the card. */
const PHONE_CARD_LINES: Record<string, string[][]> = {
  rent: [['date', 'ref', 'description'], ['amountPence', 'balancePence', 'matched']],
  water: [['month', 'billPeriod', 'billAmountPence'], ['paymentPence', 'balancePence', 'paid']],
  councilTax: [['date', 'ref', 'description'], ['amountPence', 'balancePence', 'paid']],
  parkXmas: [['month', 'paymentPence', 'balancePence'], ['totalPaidPence', 'paid']],
  pureCremation: [['month', 'paymentPence', 'balancePence'], ['totalPaidPence', 'paid']],
  ovo: [['month', 'billPeriod', 'billAmountPence'], ['creditPence', 'refundPence', 'paymentPence', 'balancePence']],
  o2: [['month', 'amountPence', 'paymentPence'], ['balancePence', 'paid']],
  virgin: [['month', 'amountPence', 'paymentPence'], ['balancePence', 'paid']],
};

const penceInput = (value: unknown) => (typeof value === 'number' ? (value / 100).toFixed(2) : '');
const withCurrentOption = (options: string[], value: unknown) => {
  const current = String(value ?? '');
  return current && !options.includes(current) ? [current, ...options] : options;
};
/** Row closest to the as-of date; ties go to the row already reached. */
function nearestDateRowIndex(rows: any[], asOfDate: string) {
  const target = Date.parse(asOfDate);
  if (!Number.isFinite(target)) return -1;
  let best = -1;
  let bestScore = Infinity;
  rows.forEach((row, index) => {
    const iso = String(row.date ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return;
    const time = Date.parse(iso);
    if (!Number.isFinite(time)) return;
    const score = Math.abs(time - target) + (time > target ? 0.5 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = index;
    }
  });
  return best;
}

/** Show a scheduled payment only when the provider has no actual payment for that month. */
/** The month a row covers: the monthly label, or a dated row's month. */
function monthOf(row: any): number | undefined {
  // A plan's opening balance sits after August, where the new plan starts.
  if (row?.opening === true) return 9;
  const index = MONTHS.indexOf(String(row?.month ?? '')) + 1;
  if (index > 0) return index;
  const fromDate = Number(String(row?.date ?? '').slice(5, 7));
  return Number.isInteger(fromDate) && fromDate > 0 ? fromDate : undefined;
}

function effectiveRowsFor(cfg: LedgerConfig, rows: any[], autoPayments?: Record<string, AutoPayment>, openingPence?: number, autoBills?: Record<string, number>) {
  if (!cfg.monthly) return rows;
  const hasOpening = rows.some((row) => row.opening === true);
  if (!autoPayments && !autoBills && !hasOpening) return rows;
  let changed = false;
  const display = rows.map((row) => {
    const next = { ...row };
    const bill = row.month && autoBills ? autoBills[row.month] : undefined;
    if (bill && (Number(row.amountPence) || 0) === 0) {
      next.amountPence = bill;
      changed = true;
    }
    const auto = row.month && autoPayments ? autoPayments[row.month] : undefined;
    const current = Number(row.paymentPence) || 0;
    if (!auto) return next;
    // A logged payment is what really left the bank, so it replaces the figure
    // on the sheet; a due bill only fills a month nothing has been typed into.
    if (!auto.fromLog && current !== 0) return next;
    if (current === auto.amountPence) return next;
    changed = true;
    return { ...next, paymentPence: auto.amountPence };
  });
  if (!changed && !hasOpening) return rows;
  recalculate(cfg, display, baselineFor(cfg, rows, openingPence));
  return display;
}

type UsagePoint = { label: string; billPence: number; usagePence: number; balancePence: number };

/**
 * Bars are the energy used in each period, the line is the running balance.
 * One pence scale spans both, with a zero line, so credit reads as easily as debt.
 */
function UsageBalanceChart({ points, title }: { points: UsagePoint[]; title: string }) {
  const width = 720;
  const height = 220;
  const padX = 20;
  const padTop = 18;
  const padBottom = 34;
  const plotHeight = height - padTop - padBottom;
  const max = Math.max(0, ...points.map((point) => Math.max(point.usagePence, point.balancePence)));
  const min = Math.min(0, ...points.map((point) => point.balancePence));
  const span = max - min || 1;
  const slot = (width - padX * 2) / points.length;
  const barWidth = Math.max(6, Math.min(26, slot * 0.5));
  const x = (index: number) => padX + slot * (index + 0.5);
  const y = (value: number) => padTop + ((max - value) / span) * plotHeight;
  const zero = y(0);
  const line = points.map((point, index) => `${index ? 'L' : 'M'}${x(index).toFixed(1)},${y(point.balancePence).toFixed(1)}`).join(' ');
  // Only months with a bill have a usage figure; unbilled months would drag the
  // average down and make the line look lower than real use.
  const billed = points.filter((point) => point.billPence > 0);
  const averagePence = billed.length
    ? Math.round(billed.reduce((total, point) => total + point.usagePence, 0) / billed.length)
    : 0;
  return (
    <div className="usage-chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${title}: monthly usage against running balance`}>
        <line className="chart-zero" x1={padX} x2={width - padX} y1={zero} y2={zero} />
        {averagePence > 0 && (
          <line className="usage-average" x1={padX} x2={width - padX} y1={y(averagePence)} y2={y(averagePence)}>
            <title>{`Average usage: ${gbp(averagePence)} over ${billed.length} billed month${billed.length === 1 ? '' : 's'}`}</title>
          </line>
        )}
        <path className="usage-line" d={line} fill="none" />
        {points.map((point, index) => {
          const top = y(Math.max(point.usagePence, 0));
          const tooltip = `${point.label} usage: ${gbp(point.usagePence)}`;
          return (
            <g key={point.label}>
              <rect className="usage-bar" x={x(index) - barWidth / 2} y={top} width={barWidth} height={Math.max(1, zero - top)} rx={2}>
                <title>{tooltip}</title>
              </rect>
              <circle className="usage-dot" cx={x(index)} cy={y(point.balancePence)} r={3.5}>
                <title>{`${point.label} balance: ${gbp(point.balancePence)}`}</title>
              </circle>
            </g>
          );
        })}
      </svg>
      <div className="chart-labels usage-labels">
        {points.map((point) => <span key={point.label}>{point.label}</span>)}
      </div>
      <div className="chart-legend">
        <span><i className="legend-bar" /> Usage</span>
        <span><i className="legend-line" /> Balance</span>
        {averagePence > 0 && (
          <span><i className="legend-average" /> Average {gbp(averagePence)} · {billed.length} month{billed.length === 1 ? '' : 's'}</span>
        )}
      </div>
    </div>
  );
}

/**
 * Turns recorded usage and the current balance into a monthly payment. Read-only:
 * it explains the figure but never changes a bill, a payment or a balance.
 */
function PaymentPlanReview({ plan, currentPaymentPence, balancePence, latestLabel, billedMonths, settleMonths, onSettleMonthsChange, onApply, yearlyBillPence, yearlyBills, year }: {
  plan: PaymentPlan;
  currentPaymentPence: number;
  balancePence: number;
  latestLabel: string;
  billedMonths: number;
  settleMonths: number;
  onSettleMonthsChange: (months: number) => void;
  onApply: (amountPence: number) => void;
  /** Every bill on the year's sheet added up; shown when the sheet has any. */
  yearlyBillPence?: number;
  /** Every year's bill total, one card each. */
  yearlyBills?: readonly { year: number; billPence: number }[];
  year?: number;
}) {
  const yearCards = yearlyBills ?? (typeof yearlyBillPence === 'number' && typeof year === 'number'
    ? [{ year, billPence: yearlyBillPence }]
    : []);
  const [amount, setAmount] = useState(() => (plan.recommendedPence / 100).toFixed(2));
  useEffect(() => setAmount((plan.recommendedPence / 100).toFixed(2)), [plan.recommendedPence]);
  const typedPence = Math.max(0, parseMoney(amount));
  const difference = plan.recommendedPence - currentPaymentPence;
  const matches = typedPence > 0 && typedPence === currentPaymentPence;
  return (
    <Section
      title="Payment plan review"
      sub={plan.carryCredit
        ? `Billed every ${plan.cadenceMonths} months, so the monthly figure is average use across ${billedMonths} months of bills. The credit already held is kept for the next bill.`
        : `What ${billedMonths} billed month${billedMonths === 1 ? '' : 's'} suggest you pay. The plan keeps about one month of usage in credit instead of building a balance.`}
      actions={(
        <div className="page-actions">
          {plan.carryCredit ? (
            <span className="muted small">Billed every {plan.cadenceMonths} months · credit kept for the next bill</span>
          ) : (
            <label className="muted small" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              Return credit over
              <select
                className="select compact"
                aria-label="Months to return the credit over"
                value={settleMonths}
                onChange={(event) => onSettleMonthsChange(Number(event.target.value))}
              >
                <option value={6}>6 months</option>
                <option value={12}>12 months</option>
                <option value={24}>24 months</option>
              </select>
            </label>
          )}
          <label className="muted small" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            Monthly payment
            <input
              className="input compact"
              style={{ width: 92 }}
              inputMode="decimal"
              aria-label="Monthly payment to apply"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
          <button className="btn primary" type="button" onClick={() => onApply(typedPence)} disabled={typedPence <= 0 || matches}>
            {matches ? 'Payment matches plan' : `Apply ${gbp(typedPence)} monthly`}
          </button>
        </div>
      )}
    >
      <div className="metric-list" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
        <div className="metric"><span>Average usage</span><strong>{gbp(plan.monthlyUsagePence)}</strong></div>
        {yearCards.map((entry) => (
          <div className="metric" key={entry.year}><span>Yearly bill {entry.year}</span><strong>{gbp(entry.billPence)}</strong></div>
        ))}
        <div className="metric"><span>{latestLabel}</span><strong>{gbp(balancePence)}</strong></div>
        <div className="metric"><span>Usage-only payment</span><strong>{gbp(plan.monthlyUsagePence)}</strong></div>
        <div className="metric"><span>Recommended payment</span><strong className="pos">{gbp(plan.recommendedPence)}</strong></div>
        <div className="metric"><span>Current payment</span><strong>{gbp(currentPaymentPence)}</strong></div>
      </div>
      <div style={{ padding: '0 16px 16px' }}>
        <div className="notice info">
          {plan.carryCredit && balancePence >= 0 ? (
            <>
              Paying {gbp(plan.recommendedPence)} a month covers the average bill. The {gbp(balancePence)} credit stays on the account for the next bill;
              about {gbp(plan.bufferPence)} is one {plan.cadenceMonths}-month bill at this use.
            </>
          ) : (
            <>
              Paying {gbp(plan.recommendedPence)} a month would move the balance from {gbp(balancePence)} to about {gbp(plan.projectedPence)} in {plan.settleMonths} months,
              against an average bill of {gbp(plan.monthlyUsagePence)} and a buffer of {gbp(plan.bufferPence)}.
            </>
          )}
          {difference === 0
            ? ' That is what you pay now.'
            : ` That is ${gbp(Math.abs(difference))} ${difference < 0 ? 'less' : 'more'} than the current ${gbp(currentPaymentPence)}.`}
          {plan.floored && ` The recommendation is held at ${gbp(plan.floorPence)}, a quarter of usage, so accepting the plan can never set a £0 payment.`}
        </div>
      </div>
    </Section>
  );
}

/** The shared day lookup: the linked bill's own day wins over the provider's. */
function providerDueDayState(ds: ViewProps['ds'], provider: string) {
  const sheetName = sheetNameForProviderKey(provider);
  const linked = ds.bills.filter((bill) => bill.providerKey === provider || (sheetName && bill.linkedSheet === sheetName));
  const current = Math.min(28, Math.max(1, linked[0]?.dueDay ?? providerBilling(ds.providers[provider] ?? {}).paymentDay));
  return { linked, current };
}

/**
 * The provider owns its due date. Editing the day here writes it to the provider
 * record and to every linked bill, where the Bills tab shows it read-only. The
 * compact form is the Rent summary tile; the section form serves the other
 * provider pages.
 */
function DueDayEditor({ ds, provider, title, update, notify, compact = false, state }: Pick<ViewProps, 'ds' | 'update' | 'notify'> & { provider: string; title: string; compact?: boolean; state?: ReturnType<typeof providerDueDayState> }) {
  const { linked, current } = state ?? providerDueDayState(ds, provider);
  const [draft, setDraft] = useState(String(current));
  useEffect(() => setDraft(String(current)), [current]);
  const commit = () => {
    const day = Math.min(28, Math.max(1, Math.round(Number(draft)) || current));
    setDraft(String(day));
    if (day === current) return;
    update((d) => applyProviderDueDay(d, provider, day));
    notify(`${title} is paid on day ${day}${linked.length ? ' — the linked bill follows' : ''}`);
  };
  const input = (className: string) => (
    <input
      className={className}
      type="number"
      min={1}
      max={28}
      aria-label={`${title} due day`}
      title="1–28"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
    />
  );
  if (compact) {
    return (
      <div className="due-day-metric">
        <strong className="due-day-value">Day {input('input due-day-input')}</strong>
        <small className="due-day-hint">{linked.length ? '1–28 · linked bill follows' : '1–28 · no linked bill yet'}</small>
      </div>
    );
  }
  return (
    <div className="inline-form">
      <Field label="Paid on day" hint="1–28, so every month has the day">
        {input('input')}
      </Field>
      <span className="muted small">
        {linked.length
          ? `Linked bill${linked.length === 1 ? '' : 's'}: ${linked.map((bill) => bill.name).join(', ')}`
          : 'No linked bill yet — the day is kept on the provider.'}
      </span>
    </div>
  );
}

function ProviderDueDayCard({ ds, provider, title, update, notify }: Pick<ViewProps, 'ds' | 'update' | 'notify'> & { provider: string; title: string }) {
  const state = providerDueDayState(ds, provider);
  const { current } = state;
  return (
    <Section
      title="Due date"
      sub={`The day of the month ${title} is paid. Changing it here copies the same day to the linked bill on the Bills tab, where the amount and due day are read-only.`}
      actions={<Badge tone="blue">{`Day ${current}`}</Badge>}
    >
      <DueDayEditor ds={ds} provider={provider} title={title} update={update} notify={notify} state={state} />
    </Section>
  );
}

/** A ticked box means matched; the workbook's older "No" rows read as unticked. */
const isMatched = (value: unknown) => value === true || /^(✓\s*)?(yes|y|matched)$/i.test(String(value ?? '').trim());

function CellInput({ value, onCommit, kind, label }: { value: string; onCommit: (value: string) => void; kind: 'text' | 'date' | 'money' | 'month'; label: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = (raw: string) => {
    const next = raw.trim();
    if (next === value) return;
    if (kind === 'date' && !next) { setDraft(value); return; }
    onCommit(next);
  };
  return (
    <input
      className="table-input"
      aria-label={label}
      type={kind === 'date' ? 'date' : 'text'}
      inputMode={kind === 'money' ? 'decimal' : undefined}
      style={{ minWidth: kind === 'date' ? 132 : kind === 'money' ? 88 : kind === 'month' ? 74 : 120 }}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => commit(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); commit(e.currentTarget.value); }
        if (e.key === 'Escape') { e.currentTarget.value = value; setDraft(value); e.currentTarget.blur(); }
      }}
    />
  );
}

function LedgerEditor({ ds, provider, title, cfg, year, update, notify, autoPayments, autoBills }: Pick<ViewProps, 'ds' | 'update' | 'notify'> & { provider: string; title: string; cfg: LedgerConfig; year: number; autoPayments?: Record<string, AutoPayment>; autoBills?: Record<string, number> }) {
  const p = ds.providers[provider];
  const edit = rowsForEdit(p, cfg.rowsKey, year);
  const rows = edit?.rows ?? [];
  const openingPence = edit?.openingPence ?? p?.ledgerOpeningPence;
  const effectiveRows = effectiveRowsFor(cfg, rows, autoPayments, openingPence, autoBills);
  // The linked bills' own due dates tick a month off on its real day; a plan
  // without one falls back to the month itself.
  const dueDates = Object.fromEntries(Object.entries(autoPayments ?? {}).map(([month, auto]) => [month, auto.dueDate]));
  const paidThrough = paidThroughDate(ds.settings.asOfDate, todayIso());
  const displayRows = cfg.markPaidByDate ? markPaidRows(effectiveRows, year, paidThrough, dueDates) : effectiveRows;
  // A plan that was paid off prints nothing for months nobody has filled in yet.
  const quietRows = cfg.quietUntilPaid ? quietPlanRows(displayRows) : [];
  const editable = cfg.columns.filter((c) => c.edit);
  const manualOrder = hasManualOrder(rows);
  const liveYear = Number(p?.year ?? ds.settings.targetYear);
  const laterYears = Object.keys(p?.years ?? {})
    .map(Number)
    .filter((value) => Number.isInteger(value) && value > liveYear)
    .sort((a, b) => a - b);
  const baselineForProvider = (prov: any, list: any[], stored: number | undefined, isBlock: boolean) => {
    const baseline = baselineFor(cfg, list, stored);
    if (!isBlock && typeof prov.ledgerOpeningPence !== 'number') prov.ledgerOpeningPence = baseline;
    return baseline;
  };
  const [draft, setDraft] = useState<Record<string, string>>(() => ({ ...cfg.defaults }));
  const tableWrapRef = useRef<HTMLDivElement>(null);
  const ledgerCardsRef = useRef<HTMLDivElement>(null);
  const nearestScrollKey = useRef('');

  // The rent ledger spans several years, so open on the entry closest to the
  // as-of date rather than making every visit scroll down from the first charge.
  useEffect(() => {
    if (provider !== 'rent') return;
    const key = `${provider}|${ds.settings.asOfDate}`;
    if (nearestScrollKey.current === key) return;
    const index = nearestDateRowIndex(displayRows, ds.settings.asOfDate);
    if (index < 0) return;
    // A phone shows the compact ledger cards instead of the table.
    const cards = ledgerCardsRef.current;
    const card = cards && cards.offsetParent !== null
      ? cards.querySelectorAll('.ledger-card')[index] as HTMLElement | undefined
      : undefined;
    if (card) {
      card.scrollIntoView({ block: 'center' });
      nearestScrollKey.current = key;
      return;
    }
    const wrap = tableWrapRef.current;
    if (!wrap) return;
    const target = wrap.querySelectorAll('tbody tr')[index] as HTMLElement | undefined;
    if (!target) return;
    const head = wrap.querySelector('thead') as HTMLElement | null;
    const offset = target.getBoundingClientRect().top - wrap.getBoundingClientRect().top - (head?.offsetHeight ?? 0);
    wrap.scrollTop = Math.max(0, wrap.scrollTop + offset);
    nearestScrollKey.current = key;
  }, [provider, ds.settings.asOfDate, displayRows]);

  const mutateRows = (mutator: (list: any[], baseline: number, prov: any, dataset: typeof ds) => void) => {
    update((d) => {
      const prov = d.providers[provider];
      const target = ensureRowsForEdit(prov, cfg.rowsKey, year);
      const list = target.rows;
      const baseline = baselineForProvider(prov, list, target.openingPence, target.block);
      mutator(list, baseline, prov, d);
      sortRows(list, cfg);
      recalculate(cfg, list, baseline);
      if (!target.block && cfg.formula === 'telco') recalculateTelco(prov, baseline);
      if (target.block) {
        const block = prov.years?.[String(year)];
        const last = list[list.length - 1];
        if (block) block.closingPence = typeof last?.balancePence === 'number' ? last.balancePence : baseline;
      }
      carryForwardProviderYears(prov, cfg, year, list, baseline);
    });
  };

  const patch = (index: number, key: string, raw: string) => {
    if (key === 'date' && raw.trim() && !raw.startsWith(`${year}-`)) return notify(`Choose a date in ${year}`);
    mutateRows((list, _baseline, _prov, dataset) => {
      if (!list[index]) return;
      if (key === 'balancePence') {
        if (raw.trim()) list[index].balanceOverridePence = parseMoney(raw);
        else delete list[index].balanceOverridePence;
      } else if (key === 'totalPaidPence') {
        if (raw.trim()) list[index].totalPaidOverridePence = parseMoney(raw);
        else delete list[index].totalPaidOverridePence;
      } else {
        list[index][key] = key.endsWith('Pence') ? parseMoney(raw) : raw;
        if (key === 'paymentPence') {
          list[index].paymentEdited = true;
          // Ovo's payment is the Ovo bill: typing it here records the same change
          // on the Bills tab, from this month onwards.
          const month = MONTHS.indexOf(String(list[index].month ?? '')) + 1;
          if (month > 0 && PAYMENT_PLANS[provider]) {
            // Ovo included: the amount typed here is the bill's amount from this
            // month onwards, exactly as the Bills tab does it.
            applyProviderPayment(dataset, provider, year, month, Number(list[index].paymentPence) || 0);
          }
        }
      }
    });
    if (key === 'balancePence') notify(raw.trim() ? 'Balance set as a new anchor; later rows recalculated' : 'Balance returned to automatic');
    if (key === 'totalPaidPence') notify(raw.trim() ? 'Total paid set; later rows accumulate from it' : 'Total paid returned to automatic');
  };

  const move = (index: number, delta: number) => {
    const row = displayRows[index];
    const target = index + delta;
    if (!row || target < 0 || target >= displayRows.length) return;
    mutateRows((list) => { reorderRows(list, index, delta); });
    notify(`${row.month || dateUk(row.date)} entry moved ${delta < 0 ? 'up' : 'down'}`);
  };

  const resetOrder = () => {
    mutateRows((list) => { clearRowOrder(list, cfg); });
    notify(cfg.monthly ? 'Ledger sorted by month' : 'Ledger sorted by date');
  };

  const recalculateLaterYears = () => {
    if (laterYears.length === 0) return;
    update((d) => {
      const prov = d.providers[provider];
      const liveRows = prov?.[cfg.rowsKey] as any[] | undefined;
      if (!prov || !Array.isArray(liveRows)) return;
      carryForwardProviderYears(prov, cfg, liveYear, liveRows, prov.ledgerOpeningPence);
    });
    notify(`Later years recalculated from the live ${liveYear} close`);
  };

  const remove = (index: number) => {
    const row = rows[index];
    if (!row) return;
    if (!confirm(`Remove the ${row.month || dateUk(row.date)} entry?`)) return;
    mutateRows((list) => { list.splice(index, 1); });
    notify(`${row.month || dateUk(row.date)} entry removed`);
  };

  const phoneLines = PHONE_CARD_LINES[provider] ?? [cfg.columns.map((column) => column.key)];
  const phoneColumn = (key: string): LedgerColumn | undefined => (
    cfg.columns.find((column) => column.key === key) ??
    (key === 'paid' ? { key: 'paid', label: 'Paid', readOnlyBlank: true } : undefined)
  );
  const shownFor = (column: LedgerColumn, value: unknown, row: any, index: number) => {
    if (!column.money) return false;
    if (cfg.quietUntilPaid && quietRows[index] === true) return true;
    return blankCell(column, value, year, monthOf(row));
  };

  const add = () => {
    const row: Record<string, any> = { ...cfg.defaults };
    for (const c of editable) {
      if (c.key === 'balancePence') {
        const raw = (draft[c.key] ?? '').trim();
        if (raw) row.balanceOverridePence = parseMoney(raw);
        continue;
      }
      if (c.key === 'totalPaidPence') {
        const raw = (draft[c.key] ?? '').trim();
        if (raw) row.totalPaidOverridePence = parseMoney(raw);
        continue;
      }
      row[c.key] = c.edit === 'money' ? parseMoney(draft[c.key] ?? '') : (draft[c.key] ?? '').trim();
      if (c.key === 'paymentPence') row.paymentEdited = true;
    }
    if (cfg.monthly) {
      if (!row.month) return notify('Choose a month');
      if (rows.some((r) => r.month === row.month)) return notify(`${row.month} already has an entry — edit that row instead`);
    } else if (!row.date) return notify('Choose a date');
    else if (!String(row.date).startsWith(`${year}-`)) return notify(`Choose a date in ${year}`);
    mutateRows((list) => { appendRow(list, row, cfg); });
    setDraft({ ...cfg.defaults });
    notify(`${row.month || dateUk(row.date)} entry added`);
  };

  return (
    <Section
      title={`${title} ${year} ${cfg.rowsKey === 'entries' ? 'ledger' : 'statement'}`}
      sub={`${displayRows.length} entries · ${cfg.note}${cfg.monthly && Object.keys(autoPayments ?? {}).length ? ' · Linked bills fill the payment.' : ''} · Edits carry the new close into later years. Type a balance or total paid to anchor it; clear the cell for automatic. Move rows with ↑/↓.`}
      actions={(manualOrder || laterYears.length > 0) ? (
        <div className="page-actions">
          {laterYears.length > 0 && (
            <button
              className="btn ghost sm"
              type="button"
              onClick={recalculateLaterYears}
              title={`Rebuild ${laterYears.join(', ')} from the live ${liveYear} closing balance`}
            >
              Recalculate later years
            </button>
          )}
          {manualOrder && <button className="btn ghost sm" type="button" onClick={resetOrder}>Sort automatically</button>}
        </div>
      ) : undefined}
    >
      <div className="inline-form">
        {editable.map((column) => (
          <Field key={column.key} label={column.label}>
            {column.edit === 'check' ? (
              <input
                type="checkbox"
                aria-label={column.label}
                checked={isMatched(draft[column.key])}
                onChange={(e) => setDraft({ ...draft, [column.key]: e.target.checked ? '✓ Yes' : '' })}
              />
            ) : column.options ? (
              <select
                className="input"
                value={draft[column.key] ?? ''}
                onChange={(e) => setDraft({ ...draft, [column.key]: e.target.value })}
              >
                <option value="">Choose {column.label.toLowerCase()}</option>
                {column.options.map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
            ) : (
              <input
                className="input"
                type={column.edit === 'date' ? 'date' : 'text'}
                inputMode={column.edit === 'money' ? 'decimal' : undefined}
                placeholder={column.key === 'balancePence' || column.key === 'totalPaidPence' ? 'Automatic' : undefined}
                value={draft[column.key] ?? ''}
                onChange={(e) => setDraft({ ...draft, [column.key]: e.target.value })}
              />
            )}
          </Field>
        ))}
        <button className="btn primary" onClick={add}>Add entry</button>
      </div>
      <div className="ledger-cards" ref={ledgerCardsRef}>
        {displayRows.map((row, index) => {
          const rowLabel = row.month || row.date || index + 1;
          return (
            <article key={`${row.month ?? row.date ?? 'row'}-${index}`} className="ledger-card">
              {phoneLines.map((line, lineIndex) => (
                <div key={lineIndex} className={`ledger-card-line ledger-card-line-${line.length}`}>
                  {line.map((key) => {
                    const column = phoneColumn(key);
                    if (!column) return null;
                    const value = row[column.key];
                    if (column.key === 'paid') {
                      return (
                        <div key={column.key} className="ledger-card-field">
                          <span className="ledger-card-label">{column.label}</span>
                          <span className="ledger-card-value">{isPaidValue(value) ? PAID_MARK : ''}</span>
                        </div>
                      );
                    }
                    if (column.edit === 'check') {
                      return (
                        <label key={column.key} className="ledger-card-field ledger-card-check">
                          <span className="ledger-card-label">{column.label}</span>
                          <input
                            type="checkbox"
                            aria-label={`${column.label} ${rowLabel}`}
                            checked={isMatched(value)}
                            onChange={(e) => patch(index, column.key, e.target.checked ? '✓ Yes' : '')}
                          />
                        </label>
                      );
                    }
                    if (!column.edit) {
                      return (
                        <div key={column.key} className="ledger-card-field">
                          <span className="ledger-card-label">{column.label}</span>
                          <span className="ledger-card-value">{value ?? ''}</span>
                        </div>
                      );
                    }
                    if (column.options) {
                      return (
                        <label key={column.key} className="ledger-card-field">
                          <span className="ledger-card-label">{column.label}</span>
                          <select
                            className="table-input"
                            aria-label={`${column.label} ${rowLabel}`}
                            value={String(value ?? '')}
                            onChange={(e) => patch(index, column.key, e.target.value)}
                          >
                            {!value && <option value="">Select…</option>}
                            {withCurrentOption(column.options, value).map((option) => (
                              <option key={option} value={option}>{option}</option>
                            ))}
                          </select>
                        </label>
                      );
                    }
                    const kind = column.edit === 'date' ? 'date' : column.edit === 'money' ? 'money' : column.edit === 'month' ? 'month' : 'text';
                    return (
                      <label key={column.key} className="ledger-card-field">
                        <span className="ledger-card-label">{column.label}</span>
                        <CellInput
                          label={`${column.label} ${rowLabel}`}
                          kind={kind}
                          value={column.money && shownFor(column, value, row, index) ? '' : column.money ? penceInput(value) : String(value ?? '')}
                          onCommit={(next) => patch(index, column.key, next)}
                        />
                      </label>
                    );
                  })}
                </div>
              ))}
              <div className="ledger-card-line ledger-card-actions">
                <button className="btn ghost sm" type="button" title="Move up" aria-label={`Move ${rowLabel} up`} disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
                <button className="btn ghost sm" type="button" title="Move down" aria-label={`Move ${rowLabel} down`} disabled={index === displayRows.length - 1} onClick={() => move(index, 1)}>↓</button>
                <button className="btn ghost sm" type="button" onClick={() => remove(index)}>Remove</button>
              </div>
            </article>
          );
        })}
      </div>
      <Table head={[...cfg.columns.map((c) => c.label), '']} className="ledger-table-start statement-list phone-ledger-table" wrapRef={tableWrapRef}>
        {displayRows.map((row, index) => {
          return (
          <tr key={`${row.month ?? row.date ?? 'row'}-${index}`}>
            {cfg.columns.map((column) => {
              const value = row[column.key];
              if (!column.edit) {
                if (column.money) return <td key={column.key} className={`num ${typeof value === 'number' && value < 0 ? 'amount neg' : ''}`}>{typeof value === 'number' ? gbp(value) : '—'}</td>;
                // Every provider prints the same single mark, whatever the saved
                // sheet happened to record ("✓ Yes", "No", "Paid").
                if (column.key === 'paid') return <td key={column.key} className="muted">{isPaidValue(value) ? PAID_MARK : ''}</td>;
                if (column.readOnlyBlank) return <td key={column.key} className="muted">{value ? String(value) : ''}</td>;
                if (column.key === 'date') return <td key={column.key} className="muted">{dateUk(value)}</td>;
                return <td key={column.key} className={column.key === 'month' ? 'nowrap' : 'muted'}>{value ?? '—'}</td>;
              }
              return (
                <td key={column.key} className={column.money ? 'num' : ''}>
                  {column.edit === 'check' ? (
                    <input
                      type="checkbox"
                      aria-label={`${column.label} ${row.date || row.month || index + 1}`}
                      checked={isMatched(value)}
                      onChange={(e) => patch(index, column.key, e.target.checked ? '✓ Yes' : '')}
                    />
                  ) : column.options ? (
                    <select
                      className="table-input"
                      aria-label={`${column.label} ${row.month || row.date || index + 1}`}
                      style={{ minWidth: 150 }}
                      value={String(value ?? '')}
                      onChange={(e) => patch(index, column.key, e.target.value)}
                    >
                      {!value && <option value="">Select…</option>}
                      {withCurrentOption(column.options, value).map((option) => <option key={option} value={option}>{option}</option>)}
                    </select>
                  ) : (
                    <CellInput
                      label={`${column.label} ${row.month || row.date || index + 1}`}
                      kind={column.edit}
                      value={column.money && shownFor(column, value, row, index) ? '' : column.money ? penceInput(value) : String(value ?? '')}
                      onCommit={(next) => patch(index, column.key, next)}
                    />
                  )}
                </td>
              );
            })}
            <td>
              <div className="row-actions">
                <button className="btn ghost sm" type="button" title="Move up" aria-label={`Move ${row.month || dateUk(row.date)} up`} disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
                <button className="btn ghost sm" type="button" title="Move down" aria-label={`Move ${row.month || dateUk(row.date)} down`} disabled={index === displayRows.length - 1} onClick={() => move(index, 1)}>↓</button>
                <button className="btn ghost sm" type="button" onClick={() => remove(index)}>Remove</button>
              </div>
            </td>
          </tr>
          );
        })}
      </Table>
      {displayRows.length === 0 && <Empty>No entries yet. Add the first line below.</Empty>}
    </Section>
  );
}

function ArchivedLedger({ title, cfg, rows, year }: { title: string; cfg: LedgerConfig; rows: any[]; year: number }) {
  return (
    <Section
      title={`${title} ${year} ${cfg.rowsKey === 'entries' ? 'ledger' : 'statement'}`}
      sub={`Imported ${year} block — read-only. Roll the target year to ${year} to edit it.`}
    >
      <Table head={cfg.columns.map((column) => column.label)} className="statement-list">
        {rows.map((row, index) => (
          <tr key={`${row.month ?? row.date ?? 'row'}-${index}`}>
            {cfg.columns.map((column) => {
              const value = row[column.key];
              if (column.key === 'date') return <td key={column.key} className="muted nowrap">{dateUk(value)}</td>;
              if (column.edit === 'check') return <td key={column.key}>{isMatched(value) ? '✓' : ''}</td>;
              if (column.money) {
                return (
                  <td key={column.key} className={`num ${typeof value === 'number' && value < 0 ? 'amount neg' : ''}`}>
                    {typeof value === 'number' ? gbp(value) : '—'}
                  </td>
                );
              }
              if (column.key === 'paid') return <td key={column.key} className="muted">{isPaidValue(value) ? PAID_MARK : ''}</td>;
              return <td key={column.key} className="muted">{value ?? '—'}</td>;
            })}
          </tr>
        ))}
      </Table>
      {rows.length === 0 && <Empty>This year block has no rows.</Empty>}
    </Section>
  );
}

function DetailEditor({ label, value, onCommit, multiline = false, type = 'text' }: { label: string; value: string; onCommit: (value: string) => void; multiline?: boolean; type?: 'text' | 'date' }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  if (multiline) {
    return (
      <textarea
        className="input detail-input detail-textarea"
        aria-label={label}
        rows={2}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
      />
    );
  }
  return (
    <input
      className="input detail-input"
      aria-label={label}
      type={type}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
    />
  );
}

function AccountDetails({ heading = 'Account details', details, actions, children, renderDetail, metricListClassName }: { heading?: string; details: [string, string | undefined][]; actions?: ReactNode; children?: ReactNode; renderDetail?: (label: string, value: string | undefined) => ReactNode; metricListClassName?: string }) {
  const visible = details.filter(([, value]) => value !== undefined && value !== '');
  if (visible.length === 0) return null;
  return (
    <Section title={heading} actions={actions} className="account-details">
      {children}
      <div className={`metric-list ${metricListClassName ?? ''}`} style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
        {visible.map(([label, value]) => (
          <div className="metric" key={label}><span>{label}</span>{renderDetail?.(label, value) ?? <strong>{value}</strong>}</div>
        ))}
      </div>
    </Section>
  );
}

function VaultLocked({ go, actions }: { go: (view: string) => void; actions?: ReactNode }) {
  return (
    <Section title="Account access" sub="Unlock the encrypted credential vault to show provider logins" actions={actions}>
      <div style={{ padding: 16, display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <div className="muted">Credentials are stored as ciphertext. They are never kept in the budget or backups as plaintext.</div>
        <button className="btn" onClick={() => go('settings')}>Open credential vault</button>
      </div>
    </Section>
  );
}

function AccessDetails({ items, actions, logo, empty }: { items: { label: string; value?: string; secret?: boolean }[]; actions?: ReactNode; logo?: { src: string; href: string; label: string }; empty?: ReactNode }) {
  const visible = items.filter((item) => item.value !== undefined && item.value !== '');
  const [shown, setShown] = useState<Record<string, boolean>>({});
  if (visible.length === 0 && !logo) {
    if (!empty) return null;
    return (
      <Section title="Account access" sub="Provider login details from the encrypted vault" actions={actions}>
        {empty}
      </Section>
    );
  }
  return (
    <Section title="Account access" sub="Provider login details from the encrypted vault" actions={actions}>
      <div className="metric-list" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
        {logo && (
          <a className="metric account-logo-card" href={logo.href} target="_blank" rel="noreferrer" aria-label={`Open ${logo.label} website`}>
            <span>{logo.label}</span>
            <img src={logo.src} alt={`${logo.label} logo`} />
          </a>
        )}
        {visible.map(({ label, value, secret }) => (
          <div className="metric" key={label}>
            <span>{label}</span>
            <div className="credential-value">
              <strong className={secret ? 'credential-secret' : undefined}>{secret && !shown[label] ? '••••••••••' : value}</strong>
              {secret && (
                <button className="btn ghost sm" onClick={() => setShown({ ...shown, [label]: !shown[label] })}>
                  {shown[label] ? 'Hide' : 'Show'}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </Section>
  );
}

function providerAccessDetails(provider: string, secrets: VaultSecrets | undefined): { label: string; value?: string; secret?: boolean }[] {
  const secret = secrets?.[provider] ?? {};
  switch (provider) {
    case 'rent':
      return [
        { label: 'Username', value: secret.username },
        { label: 'Password', value: secret.password, secret: true },
        { label: 'Charge letter password', value: secret.chargeLetterPassword, secret: true },
      ];
    case 'water':
      return [
        { label: 'Username', value: secret.username },
        { label: 'Password', value: secret.password, secret: true },
      ];
    case 'councilTax':
      return [
        { label: 'Council Tax Bill password', value: secret.accessBill, secret: true },
        { label: 'Username', value: secret.username },
        { label: 'Password', value: secret.password, secret: true },
      ];
    case 'parkXmas':
      return [
        { label: 'Username', value: secret.username },
        { label: 'Password', value: secret.password, secret: true },
      ];
    case 'ovo':
      return [
        { label: 'Username', value: secret.username },
        { label: 'Password', value: secret.password, secret: true },
      ];
    case 'o2':
    case 'virgin':
      return [
        { label: 'Username', value: secret.username },
      ];
    default:
      return [];
  }
}

function rentAccountDetails(rent: any, dueDay: number): [string, string | undefined][] {
  return [
    ['Provider', rent.providerName],
    ['Due date', `Day ${dueDay}`],
    ['Rent breakdown', rent.rentBreakdown],
    ['Payment plan', rent.paymentPlan],
    ['Agreement', rent.agreement],
    ['Tenancy reference', rent.reference],
  ];
}

export function Rent({ ds, engine, year, go, update, notify, vaultSession }: ViewProps) {
  const rent = ds.providers.rent;
  // A dated change rewrites the future rent rows only, so passed history stays.
  const [rentChange, setRentChange] = useState(() => ({
    amount: typeof rent?.monthlyRentPence === 'number' ? (rent.monthlyRentPence / 100).toFixed(2) : '',
    payment: typeof rent?.monthlyPaymentPence === 'number' ? (rent.monthlyPaymentPence / 100).toFixed(2) : '',
    from: nextAprilDate(ds.settings.asOfDate),
  }));
  if (!rent) {
    return (
      <Section title="Rent" sub="No rent ledger yet" actions={<button className="btn primary" onClick={() => go('setup')}>Open setup</button>}>
        <Empty>Add a Rent bill in Set up, or import a workbook that contains a Rent sheet.</Empty>
      </Section>
    );
  }
  const rentDueDayState = providerDueDayState(ds, 'rent');
  const rentDueDay = rentDueDayState.current;
  const resolved = rowsForYear(rent, 'entries', year);
  const entries = resolved?.rows ?? [];
  const editableYear = year >= ds.settings.targetYear;
  const today = useToday();
  // The card follows the calendar: a charge dated this week belongs in the
  // current balance even before the As-of date is moved forward.
  const ledger = engine.rentLedger(rentBalanceThrough({
    year,
    targetYear: ds.settings.targetYear,
    asOfDate: ds.settings.asOfDate,
    today,
  }));
  const updateRentField = (field: string, value: string) => {
    update((d) => {
      const current = d.providers.rent;
      current[field] = value;
      current.detailsEdited = true;
    });
  };
  const renderRentDetail = (label: string) => {
    if (label === 'Due date') {
      return <DueDayEditor ds={ds} provider="rent" title="Rent" update={update} notify={notify} compact state={rentDueDayState} />;
    }
    if (label === 'Provider' && rent.providerUrl) {
      return (
        <a className="account-link provider-link" href={rent.providerUrl} target="_blank" rel="noreferrer" aria-label="Swindon Borough Council website">
          <img src={providerLogoSrc(rent, 'swindon-borough-council.svg')} alt="Swindon Borough Council" />
        </a>
      );
    }
    if (label === 'Rent breakdown') return <DetailEditor label={label} multiline value={rent.rentBreakdown ?? ''} onCommit={(value) => updateRentField('rentBreakdown', value)} />;
    if (label === 'Payment plan') return <DetailEditor label={label} multiline value={rent.paymentPlan ?? ''} onCommit={(value) => updateRentField('paymentPlan', value)} />;
    if (label === 'Agreement') return <DetailEditor label={label} multiline value={rent.agreement ?? ''} onCommit={(value) => updateRentField('agreement', value)} />;
    return null;
  };
  const rentMonthlyDraft = parseMoney(rentChange.amount);
  const rentPaymentDraft = parseMoney(rentChange.payment);
  const rentWeeklyDraft = weeklyRentPence(rentMonthlyDraft);
  const rentTargets = rentChange.from
    ? rentChangeTargets((rent.entries ?? []) as any[], ds.settings.asOfDate, rentChange.from)
    : [];
  const rentPaymentRows = rentChange.from
    ? rentPaymentTargets((rent.entries ?? []) as any[], ds.settings.asOfDate, rentChange.from)
    : [];

  const applyRentChange = () => {
    if (!rentChange.from) return notify('Choose the date the new rent starts');
    if (rentMonthlyDraft <= 0) return notify('Enter a monthly rent above zero');
    if (!confirm(
      `Change the monthly rent to ${gbp(rentMonthlyDraft)} from ${dateUk(rentChange.from)}?\n\n`
      + `The weekly charge will be ${gbp(rentWeeklyDraft)}. ${rentTargets.length} future Rent Charge row${rentTargets.length === 1 ? '' : 's'} will update; `
      + `entries on or before ${dateUk(ds.settings.asOfDate)} stay unchanged.`,
    )) return;
    update((d) => {
      applyMonthlyRentChange(d.providers.rent, d.settings.asOfDate, rentMonthlyDraft, rentChange.from);
    });
    setRentChange({ ...rentChange, amount: (rentMonthlyDraft / 100).toFixed(2) });
    notify(rentTargets.length
      ? `Rent updated — ${rentTargets.length} future weekly charge${rentTargets.length === 1 ? '' : 's'} changed`
      : 'Rent updated — no future weekly charges matched');
  };

  const applyRentPaymentChange = () => {
    if (!rentChange.from) return notify('Choose the date the new payment starts');
    if (rentPaymentDraft <= 0) return notify('Enter a monthly payment above zero');
    if (!confirm(
      `Change the monthly Rent payment to ${gbp(rentPaymentDraft)} from ${dateUk(rentChange.from)}?\n\n`
      + `${rentPaymentRows.length} future rent payment row${rentPaymentRows.length === 1 ? '' : 's'} will update. `
      + 'Earlier payment rows and earlier Rent bill months stay unchanged.',
    )) return;
    update((d) => {
      applyMonthlyPaymentChange(d.providers.rent, d.settings.asOfDate, rentPaymentDraft, rentChange.from);
      const rentBill = d.bills.find((bill) => bill.name === 'Rent');
      if (rentBill) {
        rentBill.baseAmountPence = rentPaymentDraft;
        rentBill.amountPence = rentPaymentDraft;
      }
    });
    setRentChange({ ...rentChange, payment: (rentPaymentDraft / 100).toFixed(2) });
    notify(rentPaymentRows.length
      ? `Rent payment updated — ${rentPaymentRows.length} future payment row${rentPaymentRows.length === 1 ? '' : 's'} changed`
      : 'Rent payment updated — no future payment rows matched');
  };
  return (
    <>
      <AccountDetails
        heading="Rent account"
        details={rentAccountDetails(rent, rentDueDay)}
        renderDetail={renderRentDetail}
        actions={(
          <div className="page-actions">
            {rent.chargeLetterUrl ? <a className="btn primary" href={rent.chargeLetterUrl} target="_blank" rel="noreferrer">View rent charge letter</a> : null}
          </div>
        )}
      >
        <div className="kpi-grid" style={{ padding: '14px 16px 0' }}>
          <div className="card"><div className="card-title">Monthly rent</div><div className="kpi-value">{gbp(rent.monthlyRentPence)}</div><div className="card-sub">{rent.address}</div></div>
          <div className="card"><div className="card-title">Weekly charge</div><div className="kpi-value">{gbp(Math.abs(rent.weeklyChargePence))}</div><div className="card-sub">Every Monday</div></div>
          <div className="card"><div className="card-title">Monthly payment</div><div className="kpi-value">{gbp(rent.monthlyPaymentPence)}</div><div className="card-sub">Contractual</div></div>
          <div className="card"><div className="card-title">Balance</div><div className="kpi-value pos">{gbp(ledger.balancePence)}</div><div className="card-sub">{ledger.balancePence >= 0 ? 'Credit' : 'Debt'}</div></div>
        </div>
      </AccountDetails>
      <div className="rent-pair">
        <Section title="Change the rent" sub="A dated change rewrites only the future rent rows; what has already passed stays as it is.">
          <div className="inline-form">
            <Field label="Monthly rent £" hint={`Current ${gbp(rent.monthlyRentPence ?? 0)}`}>
              <input
                className="input"
                aria-label="Monthly rent"
                inputMode="decimal"
                value={rentChange.amount}
                onChange={(e) => setRentChange({ ...rentChange, amount: e.target.value })}
              />
            </Field>
            <Field label="Apply from" hint="Passed and free-week rows stay untouched">
              <input
                className="input"
                aria-label="Rent change effective date"
                type="date"
                value={rentChange.from}
                onChange={(e) => setRentChange({ ...rentChange, from: e.target.value })}
              />
            </Field>
            <button className="btn primary" onClick={applyRentChange}>Update future rent</button>
          </div>
          <div className="muted small" style={{ padding: '0 16px 12px' }}>
            Weekly charge {gbp(rentWeeklyDraft)} (monthly rent ÷ 4) · {rentTargets.length} future Rent Charge row{rentTargets.length === 1 ? '' : 's'} will update.
          </div>
          <div className="inline-form" style={{ borderTop: '1px solid var(--line)' }}>
            <Field label="Monthly payment £" hint={`Current ${gbp(rent.monthlyPaymentPence ?? 0)}`}>
              <input
                className="input"
                aria-label="Monthly payment"
                inputMode="decimal"
                value={rentChange.payment}
                onChange={(e) => setRentChange({ ...rentChange, payment: e.target.value })}
              />
            </Field>
            <button className="btn primary" onClick={applyRentPaymentChange}>Update future payment</button>
          </div>
          <div className="muted small" style={{ padding: '0 16px 16px' }}>
            {rentPaymentRows.length} future payment row{rentPaymentRows.length === 1 ? '' : 's'} will update; the Rent bill follows from {rentChange.from ? dateUk(rentChange.from) : 'the chosen date'}.
          </div>
        </Section>
        {vaultSession ? (
          <AccessDetails
            items={providerAccessDetails('rent', vaultSession.secrets)}
            actions={rent.portalUrl ? <a className="btn primary" href={rent.portalUrl} target="_blank" rel="noreferrer">Login to your 'My Housing Tenancy'</a> : null}
            empty={(
              <div style={{ padding: 16, display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <div className="muted">No Rent login is stored yet. Add it in the credential vault.</div>
                <button className="btn" onClick={() => go('settings')}>Add login details</button>
              </div>
            )}
          />
        ) : (
          <VaultLocked go={go} actions={rent.portalUrl ? <a className="btn primary" href={rent.portalUrl} target="_blank" rel="noreferrer">Login to your 'My Housing Tenancy'</a> : null} />
        )}
      </div>
      {editableYear ? (
        <LedgerEditor ds={ds} provider="rent" title="Rent" cfg={RENT_CONFIG} year={year} update={update} notify={notify} />
      ) : resolved ? (
        <ArchivedLedger title="Rent" cfg={RENT_CONFIG} rows={entries} year={year} />
      ) : (
        <Section title={`Rent ${year}`} sub="No rent ledger for this year">
          <Empty>No rent entries for {year}.</Empty>
        </Section>
      )}
    </>
  );
}

function ContractDetails({ title, contract, logo, monthly, latest, latestLabel = 'Latest balance', showAccount = true }: { title: string; contract?: ProviderContract; logo?: { src: string; href: string; label: string; className: string }; monthly?: number; latest?: any; latestLabel?: string; showAccount?: boolean }) {
  if (!contract) return null;
  const details: [string, string][] = [
    ...(showAccount ? [['Account', contract.accountName || title] as [string, string]] : []),
    ['Account number', contract.accountNumber || '—'],
    ['Mobile number', contract.mobileNumber || '—'],
    ['Contract length', contract.length || '—'],
    ['Remaining months', contract.remaining || '—'],
    ['Contract end', contract.endDate ? dateUk(contract.endDate) : '—'],
    ['Contract amount', contract.contractAmountPence === undefined ? '—' : gbp(contract.contractAmountPence)],
    ['Payments made', contract.paymentsPence === undefined ? '—' : gbp(contract.paymentsPence)],
    ['Remaining payments', contract.remainingPaymentsPence === undefined ? '—' : gbp(contract.remainingPaymentsPence)],
  ];
  const visibleDetails = details.filter(([, value]) => value !== '—');
  const tiers = contract.tiers ?? [];
  return (
    <Section title="Contract details">
      <div className="metric-list" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
        {logo && (
          <div className="metric">
            <span>Provider</span>
            <a className={`account-link provider-link ${logo.className}`} href={logo.href} target="_blank" rel="noreferrer" aria-label={`${logo.label} website`}>
              <img src={logo.src} alt={`${logo.label} logo`} />
            </a>
          </div>
        )}
        {visibleDetails.map(([label, value]) => (
          <div className="metric" key={label}><span>{label}</span><strong>{value}</strong></div>
        ))}
        {monthly !== undefined && <div className="metric"><span>Monthly payment</span><strong>{gbp(monthly)}</strong></div>}
        {latest && typeof latest.balancePence === 'number' && <div className="metric"><span>{latestLabel}</span><strong>{gbp(latest.balancePence)}</strong></div>}
        {tiers.map((tier) => (
          <div className="metric" key={tier.label}><span>{tier.label}</span><strong>{gbp(tier.amountPence)}</strong></div>
        ))}
      </div>
    </Section>
  );
}

/** The supply contract Ovo runs for electricity and gas (both fuels share it). */
type OvoSupply = {
  planName?: string;
  startDate?: string;
  endDate?: string;
  exitFeePence?: number;
  electricity?: OvoFuelInfo;
  gas?: OvoFuelInfo;
};

/** Each fuel keeps its own plan, dates, exit fee and rates. */
type OvoFuelInfo = {
  planName?: string;
  startDate?: string;
  endDate?: string;
  exitFeePence?: number;
  annualKwh?: number;
  standingChargePence?: number;
  unitRatePence?: number;
};

type OvoFuel = OvoFuelInfo;

/** A contract cell that commits on Enter or blur, like the ledger cells do. */
function SupplyInput({ value, onCommit, label, type = 'text', minWidth = 150 }: { value: string; onCommit: (value: string) => void; label: string; type?: 'text' | 'date'; minWidth?: number }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = (raw: string) => {
    const next = raw.trim();
    if (next !== value) onCommit(next);
  };
  return (
    <input
      className="table-input"
      aria-label={label}
      type={type}
      inputMode={type === 'text' ? 'decimal' : undefined}
      value={draft}
      style={{ minWidth, textAlign: 'left' }}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={(event) => commit(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') { event.preventDefault(); commit(event.currentTarget.value); }
        if (event.key === 'Escape') { setDraft(value); event.currentTarget.blur(); }
      }}
    />
  );
}

const sizeText = (value?: number) => (typeof value === 'number' ? String(value) : '');
const rateText = (value?: number) => (typeof value === 'number' ? value.toFixed(2) : '');
const numberOrUndefined = (raw: string, decimals = 0) => {
  const parsed = Number(raw.replace(/[^0-9.-]/g, ''));
  if (!raw.trim() || !Number.isFinite(parsed)) return undefined;
  return decimals === 0 ? Math.round(parsed) : Math.round(parsed * 10 ** decimals) / 10 ** decimals;
};

/**
 * Each fuel keeps its own plan, dates, exit fee, consumption and rates, so the
 * two can renew on different dates. Every figure is editable in place.
 */
function OvoSupplyContract({ supply, onChange }: { supply: OvoSupply; onChange: (mutate: (supply: OvoSupply) => void) => void }) {
  const fuels = ['electricity', 'gas'] as const;
  const fuel = (key: typeof fuels[number]): OvoFuel => supply[key] ?? {};
  const setFuel = (key: typeof fuels[number], field: keyof OvoFuel, value: string | number | undefined) => {
    onChange((next) => {
      next[key] = { ...(next[key] ?? {}), [field]: value };
    });
  };
  // A contract saved before each fuel had its own plan still holds shared
  // figures, so both columns read those until that fuel is edited.
  const shared = (key: typeof fuels[number], field: 'planName' | 'startDate' | 'endDate' | 'exitFeePence') =>
    fuel(key)[field] ?? supply[field];
  const textRow = (label: string, field: 'planName' | 'startDate' | 'endDate', type: 'text' | 'date', minWidth: number) => (
    <tr>
      <td><strong>{label}</strong></td>
      {fuels.map((key) => (
        <td key={key}>
          <SupplyInput
            label={`${key} ${label.toLowerCase()}`}
            type={type}
            minWidth={minWidth}
            value={String(shared(key, field) ?? '')}
            onCommit={(next) => setFuel(key, field, next || undefined)}
          />
        </td>
      ))}
    </tr>
  );
  const numberCell = (key: typeof fuels[number], field: 'annualKwh' | 'standingChargePence' | 'unitRatePence', decimals: number, unit: string) => (
    <td key={key}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <SupplyInput
          label={`${key} ${field === 'annualKwh' ? 'annual consumption' : field === 'standingChargePence' ? 'standing charge' : 'unit rate'}`}
          value={decimals === 0 ? sizeText(fuel(key).annualKwh) : rateText(fuel(key)[field])}
          onCommit={(raw) => setFuel(key, field, numberOrUndefined(raw, decimals))}
          minWidth={110}
        />
        <span className="muted small">{unit}</span>
      </span>
    </td>
  );
  return (
    <Section title="Supply contract">
      <Table head={['', 'Electricity', 'Gas']}>
        {textRow('Plan name', 'planName', 'text', 220)}
        {textRow('Contract start date', 'startDate', 'date', 150)}
        {textRow('Contract end date', 'endDate', 'date', 150)}
        <tr>
          <td><strong>Exit fee</strong></td>
          {fuels.map((key) => {
            const fee = shared(key, 'exitFeePence');
            return (
              <td key={key}>
                <SupplyInput label={`${key} exit fee`} minWidth={110}
                  value={typeof fee === 'number' ? (fee / 100).toFixed(2) : ''}
                  onCommit={(next) => setFuel(key, 'exitFeePence', next ? parseMoney(next) : undefined)} />
              </td>
            );
          })}
        </tr>
        <tr><td><strong>Future annual consumption</strong></td>{fuels.map((key) => numberCell(key, 'annualKwh', 0, 'kWh'))}</tr>
        <tr><td><strong>Standing charge</strong></td>{fuels.map((key) => numberCell(key, 'standingChargePence', 2, 'p per day'))}</tr>
        <tr><td><strong>Unit rate</strong></td>{fuels.map((key) => numberCell(key, 'unitRatePence', 2, 'p per kWh'))}</tr>
      </Table>
    </Section>
  );
}

function providerAccountDetails(provider: string, p: any): [string, string | undefined][] {
  switch (provider) {
    case 'water':
      return [
        ['Account', p.accountName],
        ['Payment plan', p.paymentPlan],
        ['Monthly payment', p.monthlyPaymentPence === undefined ? undefined : gbp(p.monthlyPaymentPence)],
        ['Account number', p.accountNumber],
      ];
    case 'ovo':
      return [
        ['Provider', p.accountName || 'Ovo Energy'],
        ['Payment plan', p.plan],
        ['Account number', p.accountNumber],
      ];
    case 'parkXmas':
      return [
        ['Provider', 'Park Christmas Savings'],
        ['Account number', p.accountNo],
        ['Monthly payments remaining', p.paymentsRemaining === undefined ? undefined : String(p.paymentsRemaining)],
      ];
    case 'pureCremation':
      return [
        ['Provider account', p.accountName || 'Pure Cremation'],
        ['Payment account', p.paymentAccount],
        ['Monthly payments remaining', p.paymentsRemaining === undefined ? undefined : String(p.paymentsRemaining)],
      ];
    case 'councilTax':
      return [
        ['Provider', p.providerName],
        ['Address', p.address],
        ['Tenancy start', p.tenancyStart ? dateUk(p.tenancyStart) : undefined],
        ['Payment plan', p.paymentPlan],
        ['Reference', p.reference],
      ];
    default:
      return [];
  }
}

export function ProviderView({ ds, engine, year, provider, title, subtitle, go, update, notify, vaultSession }: ViewProps & { provider: string; title: string; subtitle: string }) {
  const [settleMonths, setSettleMonths] = useState(12);
  const p = ds.providers[provider];
  const cfg = CONFIG[provider];
  if (!p || !cfg) {
    return (
      <Section title={title} sub={subtitle} actions={<button className="btn primary" onClick={() => go('setup')}>Open setup</button>}>
        <Empty>No {title} ledger yet. Add a bill linked to {title} in Set up, or import a workbook with this sheet.</Empty>
      </Section>
    );
  }
  // A later year reads and writes its own block; earlier years stay read-only.
  const resolvedRows = rowsForYear(p, cfg.rowsKey, year);
  const rows: any[] = resolvedRows?.rows ?? [];
  const editableYear = year >= ds.settings.targetYear;
  const edit = rowsForEdit(p, cfg.rowsKey, year);
  const openingPence = edit?.openingPence ?? p?.ledgerOpeningPence;
  const contract = p.contract as ProviderContract | undefined;
  // Months left are worked out from the contract end date rather than stored,
  // so O2 (whose workbook cell says 0) and Virgin stay correct as time passes.
  const remainingMonths = contract ? telcoRemainingMonths(p, ds.settings.asOfDate) : null;
  const contractView = contract && remainingMonths !== null ? { ...contract, remaining: String(remainingMonths) } : contract;
  const autoPayments = editableYear ? engine.providerBillPayments(provider, year) : undefined;
  // A telco contract runs for months the sheet has not been filled in for, so
  // its bill comes from the linked bill until the month has its own figure.
  const autoBills = editableYear && cfg.formula === 'telco' ? engine.providerBillAmounts(provider, year) : undefined;
  const displayRows = effectiveRowsFor(cfg, rows, autoPayments, openingPence, autoBills);
  const statementYear = year;
  const comparisonDate = year === ds.settings.targetYear ? ds.settings.asOfDate : `${year}-12-31`;
  const latest = balanceAsOf(displayRows, statementYear, comparisonDate);
  const latestLabel = `Balance at ${dateUk(comparisonDate)}`;
  // The months after the as-of date, in order, from this year's rows and every
  // later block: the payments still to come on the plan.
  const futurePlanPayments = () => {
    const asOfMonth = ds.settings.asOfDate.slice(0, 7);
    const entries: { key: string; paymentPence: number }[] = [];
    const collect = (list: any[], listYear: number) => {
      for (const row of list) {
        if (isOpeningRow(row)) continue;
        const monthIndex = MONTHS.indexOf(String(row?.month ?? '')) + 1;
        if (monthIndex < 1) continue;
        const key = `${listYear}-${String(monthIndex).padStart(2, '0')}`;
        if (key <= asOfMonth) continue;
        entries.push({ key, paymentPence: Number(row?.paymentPence) || 0 });
      }
    };
    collect(displayRows, year);
    for (const key of Object.keys(p.years ?? {}).map(Number).sort((a, b) => a - b)) {
      if (key <= year) continue;
      const block = (p.years as any)[String(key)];
      if (Array.isArray(block?.rows)) collect(block.rows, key);
    }
    return entries.sort((a, b) => a.key.localeCompare(b.key)).map((entry) => entry.paymentPence);
  };
  const monthly = p.monthlyPaymentPence ?? contract?.tiers?.[0]?.amountPence ?? displayRows[displayRows.length - 1]?.paymentPence ?? 0;
  const billedThisYear = billedTotalPence(displayRows);
  const ovoYearlyBills = provider === 'ovo'
    ? (() => {
      const years = new Set<number>();
      const targetYear = Number(p.targetYear ?? year);
      if (Number.isInteger(targetYear)) years.add(targetYear);
      for (const key of Object.keys(p.years ?? {})) {
        if (/^\d{4}$/.test(key)) years.add(Number(key));
      }
      return [...years].sort((a, b) => a - b).map((entryYear) => ({
        year: entryYear,
        billPence: billedTotalPence(rowsForYear(p, cfg.rowsKey, entryYear)?.rows ?? []),
      }));
    })()
    : undefined;
  const accountDetails = providerAccountDetails(provider, p);
  // Both savings plans count their own remaining payments from the balance the
  // latest plan has reached, so a stored workbook figure cannot go stale.
  if (provider === 'pureCremation' || provider === 'parkXmas') {
    const remainingIndex = accountDetails.findIndex(([label]) => label === 'Monthly payments remaining');
    if (remainingIndex >= 0) {
      accountDetails[remainingIndex] = [
        'Monthly payments remaining',
        String(remainingPaymentsFor(latest?.balancePence ?? 0, futurePlanPayments())),
      ];
    }
  }
  if (provider === 'water') {
    accountDetails.push([latestLabel, latest ? gbp(latest.balancePence) : undefined]);
  }
  if (provider === 'councilTax') {
    accountDetails.push(
      ['Monthly payment', gbp(monthly)],
      [latestLabel, latest ? gbp(latest.balancePence) : undefined],
    );
  }
  if (provider === 'parkXmas') {
    accountDetails.push(
      ['Monthly payment', gbp(monthly)],
      [latestLabel, latest ? gbp(latest.balancePence) : undefined],
    );
  }
  if (provider === 'pureCremation') {
    accountDetails.push(
      ['Monthly payment', gbp(monthly)],
      [latestLabel, latest ? gbp(latest.balancePence) : undefined],
    );
  }
  if (provider === 'ovo') {
    accountDetails.push(
      ['Monthly payment', gbp(monthly)],
      [latestLabel, latest ? gbp(latest.balancePence) : undefined],
      // The year's spend closes the account summary, so it reads like the other
      // figures instead of sitting in a tile of its own above them.
      [`Total billed ${year}`, gbp(billedThisYear)],
    );
  }
  const billing = providerBilling(p);
  if (billing.contractDetails) accountDetails.push(['Contract details', billing.contractDetails]);
  const renderProviderDetail = (label: string, value: string | undefined) => {
    if (provider === 'water' && label === 'Account number' && p.portalUrl) {
      return <a className="account-link" href={p.portalUrl} target="_blank" rel="noreferrer"><strong>{value}</strong></a>;
    }
    if (provider === 'councilTax' && label === 'Provider' && p.providerUrl) {
      return (
        <a className="account-link provider-link" href={p.providerUrl} target="_blank" rel="noreferrer" aria-label="Swindon Borough Council website">
          <img src={providerLogoSrc(p, 'swindon-borough-council.svg')} alt="Swindon Borough Council" />
        </a>
      );
    }
    if (provider === 'parkXmas' && label === 'Provider') {
      return (
        <a className="account-link provider-link park-xmas-link" href={p.portalUrl || 'https://www.getpark.co.uk/budgeting/login.jsp'} target="_blank" rel="noreferrer" aria-label="Park Christmas Savings website">
          <img src={providerLogoSrc(p, 'park-christmas-savings.svg')} alt="Park Christmas Savings" />
        </a>
      );
    }
    if (provider === 'ovo' && label === 'Provider') {
      return (
        <a className="account-link provider-link ovo-link" href={p.portalUrl || 'https://www.ovoenergy.com/'} target="_blank" rel="noreferrer" aria-label="OVO Energy website">
          <img src={providerLogoSrc(p, 'ovo-logo.svg')} alt="OVO Energy" />
        </a>
      );
    }
    if (provider === 'councilTax' && label === 'Address') {
      return <strong className="metric-address" title={value}>{value}</strong>;
    }
    return null;
  };
  const accountActions = provider === 'councilTax' && p.billUrl ? (
    <div className="page-actions">
      <a className="btn primary" href={p.billUrl} target="_blank" rel="noreferrer">View current bill</a>
    </div>
  ) : undefined;
  const accessActions = provider === 'councilTax' && p.portalUrl ? (
    <a className="btn primary" href={p.portalUrl} target="_blank" rel="noreferrer">View Council Tax account</a>
  ) : provider === 'parkXmas' && p.portalUrl ? (
    <a className="btn primary" href={p.portalUrl} target="_blank" rel="noreferrer">View account</a>
  ) : provider === 'o2' && p.portalUrl ? (
    <a className="btn" href={p.portalUrl} target="_blank" rel="noreferrer">Visit O2 website</a>
  ) : provider === 'virgin' && p.portalUrl ? (
    <a className="btn" href={p.portalUrl} target="_blank" rel="noreferrer">Visit Virgin Media website</a>
  ) : undefined;
  const contractLogo = provider === 'o2'
    ? { src: providerLogoSrc(p, 'o2-logo.svg'), href: p.portalUrl || 'https://www.o2.co.uk/', label: 'O2', className: 'o2-link' }
    : provider === 'virgin'
      ? { src: providerLogoSrc(p, 'virgin-media-logo.png'), href: p.portalUrl || 'https://www.virginmedia.com/', label: 'Virgin Media', className: 'virgin-link' }
      : undefined;

  const usagePoints: UsagePoint[] = provider === 'ovo'
    ? displayRows
      .filter((row) => typeof row.month === 'string' && row.month !== '')
      .map((row) => ({
        label: String(row.month),
        billPence: Number(row.billAmountPence) || 0,
        usagePence: usagePenceFor(row),
        balancePence: Number(row.balancePence) || 0,
      }))
    : [];

  // Usage-billed providers get a payment review from the months that actually
  // have a bill; unbilled months would make the average look too low. A bill
  // period can cover several months: Water's covers six, so its average is per
  // month of service rather than per bill, and its credit is kept for the
  // next bill instead of being paid back.
  const billedRows = displayRows.filter((row) => (Number(row.billAmountPence) || 0) > 0);
  const usageMonths = billingMonthsFor(billedRows) || billedRows.length;
  const cadenceMonths = billingCadenceMonths(billedRows);
  const plan = (provider === 'ovo' || provider === 'water') && latest && billedRows.length > 0
    ? paymentPlan({
      usagePence: billedRows.reduce((total, row) => total + usagePenceFor(row), 0),
      billedMonths: usageMonths,
      balancePence: Number(latest.balancePence) || 0,
      settleMonths,
      cadenceMonths,
    })
    : null;
  const applyPlan = (amount: number) => {
    if (!plan || amount <= 0) {
      notify('Choose a monthly payment above £0.00');
      return;
    }
    const underUsage = amount < plan.monthlyUsagePence;
    if (underUsage && !window.confirm(
      `Set the ${title} monthly payment to ${gbp(amount)}? That is below the ${gbp(plan.monthlyUsagePence)} average bill, so the account will draw on its balance every month.`,
    )) return;
    const sheetName = sheetNameForProviderKey(provider);
    update((d) => {
      const prov = d.providers[provider];
      if (prov) prov.monthlyPaymentPence = amount;
      for (const bill of d.bills) {
        if (bill.providerKey === provider || (sheetName && bill.linkedSheet === sheetName)) {
          bill.amountPence = amount;
          bill.baseAmountPence = amount;
        }
      }
    });
    const linked = ds.bills.filter((bill) => bill.providerKey === provider || (sheetName && bill.linkedSheet === sheetName)).length;
    notify(linked > 0
      ? `Monthly payment set to ${gbp(amount)} and ${linked} linked bill${linked === 1 ? '' : 's'} updated`
      : `Monthly payment set to ${gbp(amount)}; no linked bill was found to update`);
  };

  const customLogo = providerCustomLogo(p);

  return (
    <>
      {customLogo ? (
        <div className="provider-brand">
          <img src={customLogo} alt={`${title} logo`} />
          <div>
            <strong>{title}</strong>
            <span className="muted small">Custom logo from Set up</span>
          </div>
        </div>
      ) : null}
      {provider !== 'water' && provider !== 'councilTax' && provider !== 'parkXmas' && provider !== 'pureCremation' && provider !== 'ovo' && provider !== 'o2' && provider !== 'virgin' && (
        <div className="kpi-grid">
          <div className="card"><div className="card-title">Provider</div><div className="kpi-value" style={{ fontSize: 18 }}>{p.accountName || contract?.accountName || p.address || title}</div><div className="card-sub">{subtitle}</div></div>
          <div className="card"><div className="card-title">Monthly payment</div><div className="kpi-value">{gbp(monthly)}</div><div className="card-sub">{p.plan || p.paymentPlan || '—'}</div></div>
          <div className="card"><div className="card-title">Latest balance</div><div className="kpi-value">{latest ? gbp(latest.balancePence) : '—'}</div><div className="card-sub">{latest?.date ? dateUk(latest.date) : latest?.month || '—'}</div></div>
        </div>
      )}
      <ProviderDueDayCard ds={ds} provider={provider} title={title} update={update} notify={notify} />
      {/* O2 and Virgin keep only the contract and ledger: their account fields and
          vault logins are not used, so the two summary sections would be empty noise. */}
      {provider !== 'o2' && provider !== 'virgin' && (
        <AccountDetails details={accountDetails} renderDetail={renderProviderDetail} actions={accountActions} metricListClassName={provider === 'councilTax' ? 'council-tax-details' : undefined} />
      )}
      {provider !== 'pureCremation' && provider !== 'o2' && provider !== 'virgin' && (vaultSession ? (
        <AccessDetails
          items={providerAccessDetails(provider, vaultSession.secrets)}
          actions={accessActions}
          logo={provider === 'water' ? {
            src: providerLogoSrc(p, 'thames-water-logo.svg'),
            href: p.portalUrl || 'https://www.thameswater.co.uk/',
            label: 'Thames Water',
          } : undefined}
        />
      ) : (
        <VaultLocked go={go} actions={accessActions} />
      ))}
      <ContractDetails title={title} contract={contractView} logo={contractLogo} monthly={monthly} latest={latest} latestLabel={latestLabel} showAccount={provider !== 'o2' && provider !== 'virgin'} />
      {provider === 'ovo' && p.supply && (
        <OvoSupplyContract
          supply={p.supply as OvoSupply}
          onChange={(mutate) => update((d) => {
            const ovo = (d.providers as Record<string, { supply?: OvoSupply }>).ovo;
            if (!ovo) return;
            ovo.supply = ovo.supply ?? {};
            mutate(ovo.supply);
          })}
        />
      )}
      {provider === 'ovo' && usagePoints.length > 0 && (
        <Section
          title="Usage vs balance"
          sub={`Energy used each period against the running balance for ${year}. A refund is its own row after the bill, so it never shows as usage. ${latestLabel}: ${latest ? gbp(latest.balancePence) : '—'}.`}
          actions={<Badge tone="blue">{usagePoints.length} month{usagePoints.length === 1 ? '' : 's'}</Badge>}
        >
          <UsageBalanceChart points={usagePoints} title={`${title} ${year}`} />
        </Section>
      )}
      {plan && latest && (
        <PaymentPlanReview
          plan={plan}
          billedMonths={usageMonths}
          currentPaymentPence={monthly}
          balancePence={Number(latest.balancePence) || 0}
          latestLabel={latestLabel}
          settleMonths={settleMonths}
          onSettleMonthsChange={setSettleMonths}
          onApply={applyPlan}
          year={year}
          yearlyBillPence={provider === 'water' ? billedThisYear : undefined}
          yearlyBills={ovoYearlyBills}
        />
      )}
      {editableYear ? (
        <LedgerEditor ds={ds} provider={provider} title={title} cfg={cfg} year={year} update={update} notify={notify} autoPayments={autoPayments} autoBills={autoBills} />
      ) : resolvedRows ? (
        <ArchivedLedger title={title} cfg={cfg} rows={rows} year={year} />
      ) : (
        <Section title={`${title} ${year}`} sub="No ledger for this year">
          <Empty>No {title} entries for {year}.</Empty>
        </Section>
      )}
    </>
  );
}

export function Statements({ ds, engine, year, availableYears, go, notify }: ViewProps) {
  const options = [
    ...ds.accounts.map((a) => a.name),
    ...ds.people.filter((p) => p.active !== false).map((p) => p.shortName),
    ...ds.cards.map((c) => c.name),
  ];
  const [account, setAccount] = useState(options[0] ?? '');
  const [m, setM] = useState('All');
  const [reportYear, setReportYear] = useState(String(year));
  useEffect(() => setReportYear(String(year)), [year]);
  useEffect(() => {
    if (options.length > 0 && !options.includes(account)) setAccount(options[0]);
  }, [account, ds.accounts, ds.people, ds.cards]);
  if (options.length === 0) {
    return (
      <Section title="Statement" sub="No accounts to report on yet" actions={<button className="btn primary" onClick={() => go('setup')}>Open setup</button>}>
        <Empty>Add a bank account in Set up to see its statement and running balance.</Empty>
      </Section>
    );
  }
  const selectedYear = reportYear === 'All' ? null : Number(reportYear);
  const st = engine.statement(account, selectedYear, m === 'All' ? null : Number(m));
  const repaid = st.lines.filter((l) => l.type === 'Income');
  const lent = st.lines.filter((l) => l.type === 'Expense');
  const primaryAccount = ds.settings.primaryAccount || ds.accounts[0]?.name || '';
  const anchorAdjusted = account === primaryAccount;
  const isPerson = ds.people.some((p) => p.shortName === account);
  // A row on a person's account is a loan unless a description was entered.
  const descriptionOf = (l: { comments?: string | null }) => String(l.comments ?? '').trim() || (isPerson ? 'Loan' : '');

  const statementRows = st.lines.map((l) => [
    l.date,
    descriptionOf(l),
    l.type === 'Income' ? (l.amountPence / 100).toFixed(2) : '',
    l.type === 'Expense' ? (l.amountPence / 100).toFixed(2) : '',
    (l.runningPence / 100).toFixed(2),
  ]);
  const safeAccount = account.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'account';
  const exportStatement = () => download(`statement-${account}-${reportYear}.csv`, toCsv([
    ['Date', 'Description', 'Repaid', 'Lent', 'Balance'],
    ...statementRows,
  ]));
  const exportExcel = () => {
    download(
      `statement-${safeAccount}-${reportYear}.xls`,
      buildExcelWorkbook([{ name: 'Statement', plainList: true, rows: [['Date', 'Description', 'Repaid', 'Lent', 'Balance'], ...statementRows] }]),
      'application/vnd.ms-excel',
    );
    notify(`Excel statement exported for ${account}`);
  };
  const printStatement = () => {
    const html = buildPrintReport({
      title: 'FinanceHub statement',
      subtitle: `${account} · ${m === 'All' ? 'All months' : MONTH_LONG[Number(m) - 1]} · ${reportYear === 'All' ? 'All years' : reportYear}`,
      summary: [
        ['Opening balance', gbp(st.openingPence)],
        ['Total repaid', gbp(st.totalRepaidPence)],
        ['Total lent', gbp(st.totalLentPence)],
        ['Closing balance', gbp(st.closingPence)],
      ],
      head: ['Date', 'Description', 'Repaid', 'Lent', 'Balance'],
      rows: st.lines.map((l) => [
        l.date,
        descriptionOf(l) || '—',
        l.type === 'Income' ? gbp(l.amountPence) : '',
        l.type === 'Expense' ? gbp(l.amountPence) : '',
        gbp(l.runningPence),
      ]),
    });
    if (!printHtml(html, `financehub-statement-${account}-${reportYear}.pdf`)) notify('The print view could not be opened');
  };

  return (
    <>
      <Section
        title="Statement"
        sub="Opening balance, total repaid/lent and running balance for the selected account"
        actions={<div className="page-actions">
          <button className="btn" onClick={exportStatement}>Export CSV</button>
          <button className="btn" onClick={exportExcel}>Export Excel</button>
          <button className="btn" onClick={printStatement}>Print / Save PDF</button>
        </div>}
      >
        <div className="toolbar">
          <select className="select" value={account} onChange={(e) => setAccount(e.target.value)} aria-label="Account">
            {options.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
          <select className="select" value={m} onChange={(e) => setM(e.target.value)} aria-label="Month">
            <option value="All">All months</option>
            {MONTH_LONG.map((label, i) => <option key={label} value={i + 1}>{label}</option>)}
          </select>
          <select className="select" value={reportYear} onChange={(e) => setReportYear(e.target.value)} aria-label="Statement year">
            <option value="All">All years</option>
            {availableYears.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
          <span className="muted small">{st.lines.length} transactions</span>
        </div>
        <div className="metric-list" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
          <div className="metric"><span>Opening balance</span><strong>{gbp(st.openingPence)}</strong></div>
          <div className="metric"><span>Total repaid</span><strong className="amount pos">{gbp(st.totalRepaidPence)}</strong></div>
          <div className="metric"><span>Total lent</span><strong className="amount neg">{gbp(st.totalLentPence)}</strong></div>
          <div className="metric"><span>Closing balance</span><strong>{gbp(st.closingPence)}</strong></div>
        </div>
        <Table head={['Date', 'Description', 'Repaid', 'Lent', 'Balance']} numHead={[2, 3, 4]} className="statement-list">
          {st.lines.map((l) => (
            <tr key={l.row}>
              <td className="muted nowrap">{dateUk(l.date)}</td>
              <td>{descriptionOf(l) || '—'}</td>
              <td className="num amount pos">{l.type === 'Income' ? gbp(l.amountPence) : ''}</td>
              <td className="num amount neg">{l.type === 'Expense' ? gbp(l.amountPence) : ''}</td>
              <td className="num"><strong>{gbp(l.runningPence)}</strong></td>
            </tr>
          ))}
        </Table>
        {st.lines.length === 0 && <Empty>No transactions for this account in the selected period.</Empty>}
        <div style={{ padding: '10px 16px' }} className="muted small">
          Repaid rows: {repaid.length} · Lent rows: {lent.length} · Closing includes the opening balance. {reportYear === 'All' ? 'All years are shown in date order; the opening balance is the account opening.' : ''}
          {anchorAdjusted && ' This statement adds scheduled bills, people cash and Backup Space on the same dates as the Dashboard, so the closing balance matches the account balance.'}
        </div>
      </Section>
    </>
  );
}
