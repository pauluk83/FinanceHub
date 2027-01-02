import { useEffect, useRef, useState } from 'react';
import type { ViewProps } from '../types';
import { Badge, Bar, Card, Donut, Empty, Field, Money, Section, Table } from '../components';
import { dateTimeUk, dateUk, gbp, MONTHS, MONTH_LONG, parseMoney, pct, todayIso } from '../format';
import { countdownLabel, daysUntil, incomeCountdownLabel } from '../../../core/countdowns';
import { latestTransactionDate, type ScheduleRow } from '../../../core/engine';
import { groupHolidayTrips } from '../../../core/holidays';
import { plannedPayments } from '../../../core/incomePlan';
import { accountsNeedingReview } from '../../../core/accounts';
import { providerBalancesForYear } from '../../../core/providerSnapshot';
import { monthLockNetWorthSnapshot } from '../../../core/assets';
import { targetsSummary } from '../../../core/reports';
import { buildStatementChecks, reconciliationGate, reconciliationKey, reconciliationRows } from '../../../core/reconciliation';
import { applyIncomeRateChange, incomeRateTargets } from '../incomeSchedule';
import { explainMonth, type ExplainWhich } from '../../../core/explain';
import { ExplainPanel } from '../explainFigure';
import { buildMoneyBrief } from '../../../core/moneyBrief';
import { MoneyBriefList } from '../moneyBriefView';
import { buildMonthEndGuide, type MonthEndGuide } from '../../../core/monthEndGuide';
import { billSheetsFor } from '../billSheets';

/** A headline figure stays a figure; the only clue is a quiet dotted underline. */
const FIGURE_BUTTON = {
  background: 'none', border: 0, padding: 0, margin: 0, font: 'inherit',
  color: 'inherit', textAlign: 'left' as const, cursor: 'pointer',
};
const FIGURE_NUMBER = { textDecoration: 'underline dotted', textUnderlineOffset: '5px' };
const EXPLAIN_LABEL: Record<ExplainWhich, string> = { income: 'Income', expenses: 'Expenses', net: 'Net' };

/**
 * One glanceable judgment instead of three figures to combine in your head. A
 * locked month reports its final net; an open month reports whether spending
 * is still inside the income. Shared by Dashboard and Monthly so the two
 * pages never disagree about what the month means.
 */
function monthVerdict(locked: boolean, netPence: number, spentShare: number, incomePence: number, expensePence: number, label: string) {
  if (locked) {
    return {
      tone: 'amber' as const,
      title: `${label} is locked`,
      detail: `Final figures — net ${gbp(netPence, { sign: true })} on ${gbp(incomePence)} income.`,
    };
  }
  if (netPence < 0) {
    return {
      tone: 'red' as const,
      title: `Over budget by ${gbp(-netPence)}`,
      detail: `${gbp(expensePence)} out of ${gbp(incomePence)} income — the shortfall comes from savings or next month.`,
    };
  }
  if (spentShare > 0.9 && incomePence > 0) {
    return {
      tone: 'amber' as const,
      title: 'Close to the line',
      detail: `${pct(spentShare, 0)} of ${gbp(incomePence)} income is already spent or scheduled.`,
    };
  }
  return {
    tone: 'green' as const,
    title: 'On track',
    detail: incomePence > 0
      ? `${gbp(incomePence - expensePence, { sign: true })} still unspent from ${gbp(incomePence)} income.`
      : 'No income recorded yet — add PIP, Universal Credit or account income on Income.',
  };
}

export function Dashboard({ ds, engine, year, month, setMonth, go, lastSavedAt, feedbackItems, openFeedback, userEmail }: ViewProps) {
  const d = engine.dashboard(year, month);
  // The figure, the trail behind it, and the button that opened the trail, so
  // closing the panel puts the reader back where they were.
  const [explain, setExplain] = useState<ExplainWhich | null>(null);
  const explainTrigger = useRef<HTMLElement | null>(null);
  const openExplain = (which: ExplainWhich, element: HTMLElement | null) => {
    explainTrigger.current = element;
    setExplain(which);
  };
  const closeExplain = () => {
    setExplain(null);
    explainTrigger.current?.focus();
    explainTrigger.current = null;
  };
  const explained = explain ? explainMonth(ds, engine, year, month, explain) : null;
  const today = todayIso();
  // Latest recorded date: the dataset's as-of date, or the newest real ledger
  // row on or before today. Planned and generated rows never move it.
  const latestRow = latestTransactionDate(ds, today);
  const recordedThrough = latestRow > ds.settings.asOfDate ? latestRow : ds.settings.asOfDate;
  // The balance tiles read the dashboard's As-Of cutoff, never today's clock, so
  // the "As of" date and the figures agree with the account table below.
  const balanceThrough = d.asOf;
  const starlingLive = engine.starlingBalance(balanceThrough);
  // The account total reads the same cutoff, so the two tiles always agree.
  const accountsRecorded = d.accounts;
  const accountTotalRecorded = d.totalAccountBalancePence;
  const categoryTargets = targetsSummary(ds, year, month);

  const ytd = d.ytd;
  const refMonths = (ds.reference?.months ?? []) as any[];
  // Reconciliation against the workbook uses the uncorrected ledger: the months
  // shown deliberately exclude internal transfers, but the import itself should
  // still reproduce what the workbook recorded.
  const parity = refMonths.filter((m) => {
    const s = engine.monthlySummary(year, m.month);
    const income = engine.monthlyIncome(year, m.month, true).total;
    const expenses = engine.monthlyExpenses(year, m.month, true).total;
    return income === m.incomePence && expenses === m.expensesPence && income - expenses === m.netPence && s.owedPence === m.owedPence;
  }).length;
  const cells = MONTHS.map((label, i) => ({ label, ...engine.monthlySummary(year, i + 1) }));
  const start = new Date(`${year}-01-01`).getTime();
  const end = new Date(`${year}-12-31`).getTime();
  const now = new Date(ds.settings.asOfDate).getTime();
  const yearProgress = Math.max(0, Math.min(1, (now - start) / (end - start)));

  const needsReview = accountsNeedingReview(ds.transactions, ds, d.asOf);
  const peopleOwed = d.owedByPerson
    .filter((person) => person.balancePence > 0)
    .sort((a, b) => b.balancePence - a.balancePence);
  // Breakdown rings are built from the live ledger so an open month shows
  // exactly what produced its income and expenses. Refunds are netted off card
  // spend because a ring cannot draw a negative slice.
  const mainAccount = ds.settings.primaryAccount || ds.accounts[0]?.name || 'Main account';
  const incomeMix = engine.monthlyIncome(year, month);
  const expenseMix = engine.monthlyExpenses(year, month);
  const incomeSlices = [
    { label: 'PIP', value: incomeMix.pip, tone: 'accent' },
    { label: 'Universal Credit', value: incomeMix.uc, tone: 'blue' },
    { label: `${mainAccount} income`, value: incomeMix.starlingIncome, tone: 'violet' },
    { label: 'People repayments', value: incomeMix.peopleIncome, tone: 'amber' },
  ];
  const expenseSlices = [
    { label: 'Scheduled bills', value: expenseMix.bills, tone: 'violet' },
    { label: 'People', value: expenseMix.people, tone: 'blue' },
    { label: `${mainAccount} cash`, value: expenseMix.starling, tone: 'accent' },
    { label: 'Petrol / other', value: expenseMix.pseudo, tone: 'amber' },
    { label: 'Card spend', value: Math.max(0, expenseMix.cardSpend - expenseMix.cardRefunds), tone: 'red' },
  ];
  const incomeTotal = incomeSlices.reduce((sum, slice) => sum + Math.max(0, slice.value), 0);
  const expenseTotal = expenseSlices.reduce((sum, slice) => sum + slice.value, 0);
  const spentShare = incomeTotal === 0 ? 0 : expenseTotal / incomeTotal;
  const topIncome = incomeSlices
    .filter((slice) => slice.value > 0)
    .sort((a, b) => b.value - a.value)[0];
  const unreadFeedback = feedbackItems
    .filter((item) => !item.readAt)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const latestFeedback = unreadFeedback[0];
  // Savings and debts live on their own pages; the tiles are links to them so the
  // figure is read here and edited where it belongs.
  const savingsAccounts = ds.savings ?? [];
  const savingsTotal = savingsAccounts.reduce((sum, account) => sum + Math.max(0, account.balancePence || 0), 0);
  const debts = ds.debts ?? [];
  const debtsTotal = debts.reduce((sum, debt) => sum + Math.max(0, debt.balancePence || 0), 0);
  const debtsMonthly = debts.reduce((sum, debt) => sum + (debt.monthlyPaymentPence || 0), 0);
  const feedbackWho = latestFeedback?.person === userEmail ? 'you' : latestFeedback?.person ?? 'someone';
  const verdict = monthVerdict(d.current.locked, d.current.netPence, spentShare, incomeTotal, expenseTotal, MONTH_LONG[month - 1]);
  // The money brief is computed from the same engine as the tiles, so the
  // proactive points never disagree with the Dashboard. The Assistant expands
  // the same brief, adds suggested questions and asks the agent for prose.
  const moneyBrief = buildMoneyBrief(ds, engine, today);
  // The rail answers "what needs me next": unpaid bills first, soonest due
  // date first. The full schedule stays in the Bills due table below.
  const dueNext = [...d.bills]
    .filter((bill) => !bill.paid)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .slice(0, 4);

  return (
    <>
      <section className="hero">
        <div className="hero-main">
          <span className="eyebrow">Current month // FH telemetry</span>
          <h2>{MONTH_LONG[month - 1]} {year}</h2>
          <div className="hero-figures">
            <button
              type="button" className="hero-figure" style={FIGURE_BUTTON}
              aria-label="Explain income" title="Show the rows behind this figure"
              onClick={(event) => openExplain('income', event.currentTarget)}
            >
              <span>Income</span>
              <strong className="amount pos" style={FIGURE_NUMBER}>{gbp(d.current.incomePence)}</strong>
            </button>
            <button
              type="button" className="hero-figure" style={FIGURE_BUTTON}
              aria-label="Explain expenses" title="Show the rows behind this figure"
              onClick={(event) => openExplain('expenses', event.currentTarget)}
            >
              <span>Expenses</span>
              <strong className="amount neg" style={FIGURE_NUMBER}>{gbp(d.current.expensesPence)}</strong>
            </button>
            <button
              type="button" className="hero-figure" style={FIGURE_BUTTON}
              aria-label="Explain net" title="Show the rows behind this figure"
              onClick={(event) => openExplain('net', event.currentTarget)}
            >
              <span>Net</span>
              <strong className={`amount ${d.current.netPence < 0 ? 'neg' : 'pos'}`} style={FIGURE_NUMBER}>{gbp(d.current.netPence, { sign: true })}</strong>
            </button>
          </div>
        </div>
        <div className="hero-side">
          <Badge tone={d.current.locked ? 'amber' : 'green'}>{d.current.locked ? '🔒 Month locked' : '● Open month'}</Badge>
          <div className="muted">Year-to-date savings rate <strong>{pct(ytd.savingsRate)}</strong></div>
          <div className="muted">{pct(yearProgress, 0)} of the year elapsed</div>
          <div className="saved-meta">
            <span>Data as of <strong>{dateUk(ds.settings.asOfDate)}</strong></span>
            <span>Last saved <strong>{lastSavedAt ? dateTimeUk(lastSavedAt) : '—'}</strong></span>
          </div>
        </div>
        {explain && explained && (
          <ExplainPanel label={EXPLAIN_LABEL[explain]} figure={explained} onClose={closeExplain} />
        )}
        <div className="hero-telemetry" aria-hidden="true">
          <span className="hero-telemetry-label">YEAR {pct(yearProgress, 0)}</span>
          <Bar value={yearProgress} tone="accent" />
          <span className="hero-telemetry-label">RECORDED {dateUk(recordedThrough)}</span>
          <span className="hero-telemetry-label">YTD {pct(ytd.savingsRate)}</span>
        </div>
      </section>

      {latestFeedback && (
        <div className="notice info feedback-notice" role="status">
          <div className="feedback-notice-copy">
            <strong>{unreadFeedback.length === 1 ? 'New feedback message' : `${unreadFeedback.length} new feedback messages`}</strong>
            <span>From {feedbackWho}: “{feedbackExcerpt(latestFeedback.message)}”</span>
          </div>
          <button className="btn ghost sm" type="button" onClick={() => openFeedback('inbox')}>
            Read feedback
          </button>
        </div>
      )}

      {needsReview.length > 0 && (
        <Section
          title="Needs review"
          sub="These rows use account names that are not a bank, person, card or pseudo-account. They stay in the log but are excluded from totals until mapped."
          actions={<button className="btn ghost sm" onClick={() => go('accounts')}>Review in Accounts</button>}
        >
          <Table head={['Account', 'Rows', 'Expense total', 'State']} numHead={[1, 2]}>
            {needsReview.map((account) => (
              <tr key={account.name}>
                <td><strong>{account.name}</strong></td>
                <td className="num">{account.rows}</td>
                <td className="num">{gbp(account.expensePence)}</td>
                <td><Badge tone="amber">Not counted</Badge></td>
              </tr>
            ))}
          </Table>
        </Section>
      )}

      <section className="verdict" data-tone={verdict.tone} aria-label="Month verdict">
        <span className="verdict-mark" aria-hidden="true" />
        <div className="verdict-copy">
          <strong>{verdict.title}</strong>
          <span>{verdict.detail}</span>
        </div>
        {!d.current.locked && incomeTotal > 0 && (
          <div className="verdict-meter">
            <Bar value={Math.min(spentShare, 1)} tone={spentShare > 0.9 ? 'red' : spentShare > 0.75 ? 'amber' : 'accent'} />
            <span>{pct(spentShare, 0)} spent</span>
          </div>
        )}
      </section>

      <div className="deck-grid">
        <div className="deck-main">
      <div className="kpi-cluster">
        <div className="kpi-cluster-head"><span>Cash on hand</span></div>
        <div className="kpi-grid">
          <Card title="Account balance" value={gbp(accountTotalRecorded)} sub={`Across ${accountsRecorded.length} bank accounts`} />
          <Card
            title={`${mainAccount} balance`}
            value={gbp(starlingLive)}
            sub={`As of ${dateUk(balanceThrough)}`}
            tone={starlingLive < 0 ? 'neg' : 'pos'}
          />
          {savingsAccounts.length > 0 && (
            <Card
              title="Savings"
              value={gbp(savingsTotal)}
              sub={`${savingsAccounts.length} savings ${savingsAccounts.length === 1 ? 'account' : 'accounts'}`}
              tone={savingsTotal > 0 ? 'pos' : 'neutral'}
              onClick={() => go('savings')}
            />
          )}
        </div>
      </div>
      <div className="kpi-cluster">
        <div className="kpi-cluster-head"><span>Owed and owing</span></div>
        <div className="kpi-grid">
          <Card title="Total owed" value={gbp(d.totalOwedPence)} sub="People accounts, opening + lent − repaid" />
          <Card title="Card balance" value={gbp(d.cardBalancePence)} sub={`${pct(d.cardUtilisation)} of ${gbp(d.cardLimitPence)}`} tone={d.cardBalancePence > 0 ? 'warn' : 'neutral'} />
          {debts.length > 0 && (
            <Card
              title="Debts"
              value={gbp(debtsTotal)}
              sub={`${gbp(debtsMonthly)} a month`}
              tone={debtsTotal > 0 ? 'warn' : 'neutral'}
              onClick={() => go('debts')}
            />
          )}
          <Card title="Bills this month" value={gbp(d.billsTotalPence)} sub={`${d.bills.length} scheduled bills`} />
        </div>
      </div>
      <div className="kpi-cluster">
        <div className="kpi-cluster-head"><span>Year so far</span></div>
        <div className="kpi-grid">
          <Card title="YTD income" value={gbp(ytd.incomePence)} sub={`${MONTHS[month - 1]} ${year} year to date`} tone="pos" />
          <Card title="YTD expenses" value={gbp(ytd.expensesPence)} sub="Bills, people, cards and cash" tone="neg" />
          <Card title="Net" value={gbp(ytd.netPence, { sign: true })} sub="Income minus expenses" tone={ytd.netPence < 0 ? 'neg' : 'pos'} />
        </div>
      </div>

      <div className="grid cols-2">
        <section className="panel">
          <header className="panel-head">
            <div>
              <h2>Income breakdown</h2>
              <p>Where {MONTH_LONG[month - 1]}’s income came from</p>
            </div>
          </header>
          <Donut
            slices={incomeSlices}
            totalLabel="Income"
            totalSub={gbp(incomeTotal)}
            emptyLabel={`No income recorded for ${MONTH_LONG[month - 1]} ${year}`}
          />
          {topIncome && (
            <div className="donut-foot">
              <div className="donut-foot-head">
                <span>Largest source</span>
                <strong>{topIncome.label} · {pct(topIncome.value / incomeTotal, 0)}</strong>
              </div>
              <Bar value={topIncome.value / incomeTotal} tone={topIncome.tone} />
            </div>
          )}
        </section>

        <section className="panel">
          <header className="panel-head">
            <div>
              <h2>Expenses breakdown</h2>
              <p>Where {MONTH_LONG[month - 1]}’s spending went</p>
            </div>
          </header>
          <Donut
            slices={expenseSlices}
            totalLabel="Spent"
            totalSub={gbp(expenseTotal)}
            emptyLabel={`No spending recorded for ${MONTH_LONG[month - 1]} ${year}`}
          />
          {incomeTotal > 0 && expenseTotal > 0 && (
            <div className="donut-foot">
              <div className="donut-foot-head">
                <span>Spent vs income</span>
                <strong>{pct(spentShare, 0)} of income</strong>
              </div>
              <Bar value={spentShare} tone={spentShare > 0.9 ? 'red' : spentShare > 0.75 ? 'amber' : 'accent'} />
            </div>
          )}
        </section>
      </div>

      <Section
        title="Year at a glance"
        sub="Every month, newest lock state first — click a month to inspect it"
        actions={<Badge tone={refMonths.length === 0 ? 'neutral' : parity === 12 ? 'green' : 'amber'}>{refMonths.length === 0 ? 'Custom budget' : `${parity}/12 months match workbook`}</Badge>}
      >
        <div style={{ padding: 14 }}>
          <div className="month-strip">
            {cells.map((c) => (
              <button
                key={c.label}
                className={`month-btn ${month === c.month ? 'active' : ''}`}
                onClick={() => setMonth(c.month)}
                onDoubleClick={() => { setMonth(c.month); go('monthly'); }}
                title={`${c.label}: net ${gbp(c.netPence)}`}
              >
                <div className="month-name">{c.label}</div>
                <div className="month-net">{gbp(c.netPence)}</div>
                <span className="month-lock">{c.locked ? '🔒' : ' '}</span>
              </button>
            ))}
          </div>
        </div>
      </Section>      <Section
        title="Account reconciliation"
        sub="Expected balance at As-Of, with this month's flow, against target"
        actions={<button className="btn ghost sm" onClick={() => go('accounts')}>View accounts</button>}
      >
          <Table className="dash-accounts-table" head={['Account', 'Flow', 'Balance', 'Target', 'Difference', '']} numHead={[1, 2, 3, 4]}>
            {d.accounts.map((a) => {
              const diff = a.targetPence - a.balancePence;
              return (
                <tr key={a.name}>
                  <td>{a.name}</td>
                  <td className="num"><Money pence={engine.accountFlow(a.name, year, month)} sign /></td>
                  <td className="num"><strong>{gbp(a.balancePence)}</strong></td>
                  <td className="num muted">{gbp(a.targetPence)}</td>
                  <td className={`num ${diff < 0 ? 'amount neg' : 'amount pos'}`}>{gbp(diff, { sign: true })}</td>
                  <td style={{ width: 90 }}><Bar value={a.targetPence === 0 ? 0 : a.balancePence / a.targetPence} tone={diff < 0 ? 'amber' : 'accent'} /></td>
                </tr>
              );
            })}
          </Table>
          {/* One card per account on a phone, so a long name is never squeezed into
              a narrow table column. */}
          <div className="row-cards dash-account-cards">
            {d.accounts.map((a) => {
              const diff = a.targetPence - a.balancePence;
              return (
                <article className="row-card" key={`dash-account-${a.name}`}>
                  <header>
                    <strong className="row-card-name">{a.name}</strong>
                    <strong className="row-card-amount">{gbp(a.balancePence)}</strong>
                  </header>
                  <div className="row-card-meta">
                    <span>Flow {gbp(engine.accountFlow(a.name, year, month), { sign: true })}</span>
                    <span>Target {gbp(a.targetPence)}</span>
                    <span className={diff < 0 ? 'amount neg' : 'amount pos'}>{gbp(diff, { sign: true })}</span>
                  </div>
                  <Bar value={a.targetPence === 0 ? 0 : a.balancePence / a.targetPence} tone={diff < 0 ? 'amber' : 'accent'} />
                </article>
              );
            })}
          </div>
          {d.accounts.length === 0 && <Empty>No accounts yet — open Set up to add your first account.</Empty>}
      </Section>

      <div className="two-col">
        <Section
          title="Credit cards"
          sub="Opening + charges − refunds/payments"
          actions={<button className="btn ghost sm" onClick={() => go('cards')}>View cards</button>}
        >
          <Table className="dash-cards-table" head={['Card', 'Balance', 'Limit', 'Used', '']} numHead={[1, 2, 3]}>
            {d.cards.map((c) => (
              <tr key={c.name}>
                <td>{c.name}</td>
                <td className="num"><strong>{gbp(c.balancePence)}</strong></td>
                <td className="num muted">{gbp(c.limitPence)}</td>
                <td className="num">{pct(c.utilisation)}</td>
                <td style={{ width: 80 }}><Bar value={c.utilisation} tone={c.utilisation > 0.5 ? 'red' : 'accent'} /></td>
              </tr>
            ))}
          </Table>
          <div className="row-cards dash-card-cards">
            {d.cards.map((c) => (
              <article className="row-card" key={`dash-card-${c.name}`}>
                <header>
                  <strong className="row-card-name">{c.name}</strong>
                  <strong className="row-card-amount">{gbp(c.balancePence)}</strong>
                </header>
                <div className="row-card-meta">
                  <span>Limit {gbp(c.limitPence)}</span>
                  <span>{pct(c.utilisation)} used</span>
                </div>
                <Bar value={c.utilisation} tone={c.utilisation > 0.5 ? 'red' : 'accent'} />
              </article>
            ))}
          </div>
          {d.cards.length === 0 && <Empty>No credit cards yet — add one in Set up.</Empty>}
        </Section>

        <Section
          title="People who owe me"
          sub="Positive balances only, as of the selected month"
          actions={<button className="btn ghost sm" onClick={() => go('people')}>View people</button>}
        >
          <div className="people-owed-grid">
            {peopleOwed.map((person) => (
              <div className="people-owed-item" key={person.shortName} title={person.fullName}>
                <span className="name">{person.shortName}</span>
                <span className="amount">{gbp(person.balancePence)}</span>
              </div>
            ))}
          </div>
          {peopleOwed.length === 0 && <Empty>No one owes you for this month.</Empty>}
        </Section>
      </div>

        <Section
          title="Bills due"
          sub={`Resolved for ${MONTH_LONG[month - 1]} — paid automatically on the due date`}
          actions={<button className="btn ghost sm" onClick={() => go('bills')}>View bills</button>}
        >
          <Table className="dash-bills-table ledger-table-start" head={['Bill', 'Due', 'Countdown', 'Method', 'Amount']} numHead={[4]}>
            {d.bills.map((b) => {
              const days = daysUntil(b.dueDate, today);
              const tone = b.paid ? 'green' : days < 0 ? 'red' : days <= 7 ? 'amber' : 'neutral';
              return (
                <tr key={b.name}>
                  <td>{b.name}</td>
                  <td className="muted">{dateUk(b.dueDate)}</td>
                  <td><Badge tone={tone}>{b.paid ? 'Paid' : countdownLabel(days)}</Badge></td>
                  <td className="muted small">{b.paymentMethod || '—'}</td>
                  <td className="num"><strong>{gbp(b.amountPence)}</strong></td>
                </tr>
              );
            })}
          </Table>
          <div className="row-cards dash-bills-cards">
            {d.bills.map((b) => {
              const days = daysUntil(b.dueDate, today);
              const tone = b.paid ? 'green' : days < 0 ? 'red' : days <= 7 ? 'amber' : 'neutral';
              return (
                <article className="row-card" key={b.name}>
                  <header>
                    <strong className="row-card-name">{b.name}</strong>
                    <strong className="row-card-amount">{gbp(b.amountPence)}</strong>
                  </header>
                  <div className="row-card-meta">
                    <span>Due {dateUk(b.dueDate)}</span>
                    <Badge tone={tone}>{b.paid ? 'Paid' : countdownLabel(days)}</Badge>
                    <span>{b.paymentMethod || '—'}</span>
                  </div>
                </article>
              );
            })}
          </div>
          {d.bills.length === 0 && <Empty>No bills scheduled for this month.</Empty>}
        </Section>


      {categoryTargets.targets.length > 0 && (
        <Section
          title="Category targets"
          sub={`Report-only progress for ${MONTH_LONG[month - 1]} ${year}; targets never change a balance`}
          actions={<button className="btn ghost sm" onClick={() => go('reports')}>Open reports</button>}
        >
          <Table head={['Category', 'Spent', 'Target', 'Remaining', 'Progress']} numHead={[1, 2, 3]}>
            {categoryTargets.targets.slice(0, 6).map((entry) => (
              <tr key={entry.category}>
                <td><strong>{entry.category}</strong></td>
                <td className="num">{gbp(entry.spentPence)}</td>
                <td className="num">{gbp(entry.targetPence)}</td>
                <td className="num">{gbp(entry.remainingPence)}</td>
                <td style={{ minWidth: 120 }}>
                  <Bar value={entry.ratio} tone={entry.ratio > 1 ? 'red' : entry.ratio > 0.85 ? 'amber' : 'accent'} />
                  <div className="muted small">{pct(entry.ratio, 0)}</div>
                </td>
              </tr>
            ))}
          </Table>
          {categoryTargets.exceeded > 0 && (
            <div className="notice warn" style={{ margin: 16 }}>
              {categoryTargets.exceeded} target{categoryTargets.exceeded === 1 ? ' is' : 's are'} over for this month; {gbp(categoryTargets.remainingPence)} remains across all targets.
            </div>
          )}
        </Section>
      )}
        </div>
        <aside className="deck-side" aria-label="Up next">
          <div className="deck-side-head">
            <span>Up next</span>
            <span className="deck-side-count">{dueNext.length === 0 ? 'clear' : `${dueNext.length} due`}</span>
          </div>
          <Section
            className="money-brief-panel"
            title="Money brief"
            sub="What matters now, before you ask"
            actions={<button className="btn ghost sm" type="button" onClick={() => go('assistant')}>Ask the assistant</button>}
          >
            <MoneyBriefList items={moneyBrief.items} limit={3} onOpen={(nextView) => go(nextView)} />
          </Section>
          <IncomeAndHolidayCards ds={ds} engine={engine} year={year} />
          <section className="panel due-next">
            <header className="panel-head">
              <div>
                <h2>Due next</h2>
                <p>Unpaid bills, soonest first</p>
              </div>
              <button className="btn ghost sm" onClick={() => go('bills')}>View bills</button>
            </header>
            {dueNext.length === 0 ? (
              <Empty>Nothing due — every bill is paid.</Empty>
            ) : (
              <div className="list">
                {dueNext.map((bill) => {
                  const days = daysUntil(bill.dueDate, today);
                  return (
                    <div className="list-row" key={bill.name}>
                      <div className="title">{bill.name}<div className="sub">{dateUk(bill.dueDate)} · {gbp(bill.amountPence)}</div></div>
                      <Badge tone={days < 0 ? 'red' : days <= 7 ? 'amber' : 'neutral'}>{countdownLabel(days)}</Badge>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </aside>
      </div>
    </>
  );
}

/**
 * The two small cards shared by Dashboard and Monthly: the next PIP and UC dates,
 * and the days until the next holiday with where it is.
 */
export function IncomeAndHolidayCards({ ds, engine, year, compact = false }: Pick<ViewProps, 'ds' | 'engine' | 'year'> & { compact?: boolean }) {
  const today = todayIso();
  const nextIncome = nextIncomeDates(ds, year, today);
  // One line per source, soonest first: "PIP in 6 days", "UC passed". A payment
  // whose date has gone shows "passed" rather than a countdown running backwards.
  const payments = nextIncome
    .filter((entry) => entry.date)
    .map((entry) => ({ label: entry.key === 'pip' ? 'PIP' : 'UC', date: entry.date!, days: daysUntil(entry.date!, today) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  // Kept short so the value stays on one KPI line: "PIP 6 days", "UC today",
  // "PIP passed" once that month's date has gone.
  const paymentStatus = (entry: { label: string; days: number }) => {
    const when = entry.days < 0 ? 'passed' : entry.days === 0 ? 'today' : `${entry.days} day${entry.days === 1 ? '' : 's'}`;
    return `${entry.label} ${when}`;
  };
  const nextPayment = payments[0] ?? null;
  const laterPayment = payments[1] ?? null;
  // Trips arrive ongoing first, then upcoming by start, so the first match is the countdown target.
  const nextHoliday = groupHolidayTrips(engine.holidays(ds.settings.asOfDate), (holiday) => holiday)
    .find((trip) => trip.headline.ongoing || trip.headline.upcoming) ?? null;
  return (
    <>
      {/* One value per card, like the rest of the KPI row: no action button and no
          per-source rows, because either one made the tile taller than its
          neighbours. The PIP and UC dates stay on Income. */}
      <Card
        className="kpi-compact"
        title="Income due"
        sub={compact ? undefined : laterPayment ? paymentStatus(laterPayment) : 'No UC date this year'}
        value={nextPayment ? paymentStatus(nextPayment) : '—'}
        tone={nextPayment && nextPayment.days >= 0 ? 'pos' : 'neutral'}
      />
      <Card
        className="kpi-compact"
        title="Next holiday"
        sub={compact ? undefined : nextHoliday ? `${nextHoliday.headline.event} · ${dateUk(nextHoliday.start)}` : 'No trip booked'}
        value={nextHoliday ? (nextHoliday.headline.ongoing ? 'Away now' : `${nextHoliday.headline.daysToGo} days`) : '—'}
        tone={nextHoliday ? 'pos' : 'neutral'}
      />
    </>
  );
}

/**
 * The next dated payment for each income source in the selected year. When every
 * date has passed, the last one is shown rather than an empty card.
 */
function nextIncomeDates(ds: ViewProps['ds'], year: number, today: string) {
  const source = (key: 'pip' | 'uc', entry: ScheduleRow) =>
    year === 2027 ? entry.year2027 : year === 2028 ? entry.year2028 : entry.year2026;
  const datesFor = (key: 'pip' | 'uc') => plannedPayments(ds, key, `${year}-01-01`, `${year}-12-31`)
    .map((hit) => hit.date);
  return ([
    { key: 'pip', label: 'PIP' },
    { key: 'uc', label: 'Universal Credit (UC)' },
  ] as const).map(({ key, label }) => {
    const dates = datesFor(key);
    const next = dates.find((date) => date >= today) ?? dates[dates.length - 1] ?? null;
    return { key, label, date: next };
  });
}

function feedbackExcerpt(message: string, max = 150) {
  const flat = message.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function monthKey(year: number, month: number) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function monthEndIso(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

function MonthEndGuideSection({ guide, go }: { guide: MonthEndGuide; go: ViewProps['go'] }) {
  const statusLabel = (step: MonthEndGuide['steps'][number]) =>
    step.status === 'ok' ? 'Clear' : step.status === 'note' ? 'Note' : 'Review';
  const statusTone = (step: MonthEndGuide['steps'][number]) =>
    step.status === 'ok' ? 'green' : step.status === 'note' ? 'neutral' : 'amber';
  return (
    <Section
      title="Guided month-end check"
      sub="Walk through the Data Health findings for this month: unmatched bills, gaps in imports and balance drift. The checks only read the budget; open a step to fix its records."
      actions={<Badge tone={guide.status === 'ok' ? 'green' : 'amber'}>{guide.passed} of {guide.total} clear</Badge>}
    >
      <Table head={['Step', 'Status', 'What it found', 'Open']}>
        {guide.steps.map((step, index) => (
          <tr key={step.id}>
            <td><strong>{index + 1}. {step.title}</strong></td>
            <td><Badge tone={statusTone(step)}>{statusLabel(step)}</Badge></td>
            <td>
              <div>{step.summary}</div>
              {step.items.length > 0 && (
                <ul className="muted" style={{ margin: '8px 0 0 16px', padding: 0 }}>
                  {step.items.slice(0, 5).map((item, itemIndex) => <li key={`${step.id}-${itemIndex}`}>{item}</li>)}
                  {step.items.length > 5 && <li>…and {step.items.length - 5} more.</li>}
                </ul>
              )}
            </td>
            <td>
              <button className="btn ghost sm" type="button" onClick={() => go(step.action.view)}>
                {step.action.label}
              </button>
            </td>
          </tr>
        ))}
      </Table>
    </Section>
  );
}

function MonthEndClose({ ds, engine, year, month, update, notify, go }: Pick<ViewProps, 'ds' | 'engine' | 'year' | 'month' | 'update' | 'notify' | 'go'>) {
  const key = monthKey(year, month);
  const endDate = monthEndIso(year, month);
  const [confirmed, setConfirmed] = useState(false);
  const [note, setNote] = useState('');
  const localLock = ds.monthLocks?.[key];

  // Each statement figure starts at the calculated balance, as chosen for R9.
  // The draft is keyed by month so typing resets only when the month changes.
  // The lock stores dashboard(asOf), so the statement check must use the same
  // cutoff — month end only applies when the engine's own cutoff is month end.
  const closeDate = engine.throughFor(year, month);
  const statementRows = reconciliationRows(ds, engine, closeDate);
  const [statementDraft, setStatementDraft] = useState<{ key: string; values: Record<string, string> }>({ key: '', values: {} });
  const statementValues = statementDraft.key === key ? statementDraft.values : {};
  const statementValueFor = (row: typeof statementRows[number]) =>
    statementValues[reconciliationKey(row)] ?? (row.calculatedPence / 100).toFixed(2);
  const setStatementValue = (id: string, value: string) => {
    const base = statementDraft.key === key ? statementDraft.values : {};
    setStatementDraft({ key, values: { ...base, [id]: value } });
  };
  // The pre-filled figure is the checked figure: untouched rows agree by
  // construction, and only an edited value can produce a difference.
  const checks = buildStatementChecks(statementRows, Object.fromEntries(statementRows.map((row) => {
    const raw = statementValueFor(row);
    return [reconciliationKey(row), raw.trim() === '' ? null : parseMoney(raw)];
  })));
  const gate = reconciliationGate(checks, note);
  const summary = engine.monthlySummary(year, month);
  const d = engine.dashboard(year, month);
  const owedPeople = d.owedByPerson.filter((person) => person.active !== false);
  const complete = ds.settings.asOfDate >= endDate;
  const guide = buildMonthEndGuide(ds, engine, year, month, { sheets: billSheetsFor(ds) });

  useEffect(() => {
    setConfirmed(false);
    setNote('');
  }, [key]);

  const lockMonth = () => {
    if (!complete) return notify(`Set As-Of to ${dateUk(endDate)} or later before locking this month`);
    if (!confirmed) return notify('Confirm the balances before locking the month');
    if (gate.blocked) return notify('Explain the statement difference in the reconciliation note before locking');
    const lockedAt = new Date().toISOString();
    const netWorthSnapshot = monthLockNetWorthSnapshot(ds, engine, endDate);
    update((dataset) => {
      dataset.monthLocks = {
        ...(dataset.monthLocks ?? {}),
        [key]: {
          lockedAt,
          note: note.trim(),
          incomePence: summary.incomePence,
          expensesPence: summary.expensesPence,
          netPence: summary.netPence,
          owedPence: summary.owedPence,
          accounts: d.accounts.map((a) => ({ name: a.name, balancePence: a.balancePence })),
          cards: d.cards.map((c) => ({ name: c.name, balancePence: c.balancePence })),
          people: owedPeople.map((p) => ({ shortName: p.shortName, balancePence: p.balancePence })),
          bills: d.bills.map((b) => ({ name: b.name, amountPence: b.amountPence })),
          providers: providerBalancesForYear(dataset, year, endDate),
          savings: netWorthSnapshot.savings,
          debts: netWorthSnapshot.debts,
          assets: netWorthSnapshot.assets,
          excluded: netWorthSnapshot.excluded,
          statement: checks,
          reconciledNote: gate.overrideUsed ? note.trim() : '',
        },
      };
    });
    setConfirmed(false);
    setNote('');
    notify(`${MONTH_LONG[month - 1]} ${year} locked and balanced`);
  };

  const unlockMonth = () => {
    if (!localLock) return;
    if (!confirm(`Unlock ${MONTH_LONG[month - 1]} ${year}? The saved snapshot will be removed and the month will recalculate.`)) return;
    update((dataset) => {
      const next = { ...(dataset.monthLocks ?? {}) };
      delete next[key];
      dataset.monthLocks = next;
    });
    notify(`${MONTH_LONG[month - 1]} ${year} unlocked`);
  };

  const verdict = summary.locked
    ? {
        tone: 'green' as const,
        title: `${MONTH_LONG[month - 1]} ${year} is locked`,
        detail: localLock ? `Locked ${dateUk(localLock.lockedAt.slice(0, 10))} — its figures cannot change.` : 'Locked by the imported workbook.',
      }
    : !complete
      ? {
          tone: 'amber' as const,
          title: 'Not ready to lock yet',
          detail: `This month ends ${dateUk(endDate)}. Set the As-Of date to that date or later in Settings, then work the steps below.`,
        }
      : gate.blocked
        ? {
            tone: 'red' as const,
            title: `${gate.differences.length} statement difference${gate.differences.length === 1 ? '' : 's'} need${gate.differences.length === 1 ? 's' : ''} a note`,
            detail: 'Say what the statements show in the reconciliation note in step 3, then the month can lock.',
          }
        : !confirmed
          ? {
              tone: 'neutral' as const,
              title: 'Balances agree — one confirmation left',
              detail: 'Every checked balance matches its statement. Tick the confirmation in step 3 and lock the month.',
            }
          : {
              tone: 'green' as const,
              title: 'Ready to lock',
              detail: `Locking stores the ${MONTH_LONG[month - 1]} snapshot so its figures cannot change.`,
            };

  if (summary.locked) {
    return (
      <>
      <section className="verdict" data-tone={verdict.tone} aria-label="Month-end status">
        <span className="verdict-mark" aria-hidden="true" />
        <div className="verdict-copy">
          <strong>{verdict.title}</strong>
          <span>{verdict.detail}</span>
        </div>
      </section>
      <MonthEndGuideSection guide={guide} go={go} />
      <Section
        title={`Month end — ${MONTH_LONG[month - 1]} ${year}`}
        sub={localLock ? `Locked ${dateUk(localLock.lockedAt.slice(0, 10))}` : 'Locked by the imported workbook'}
        actions={<Badge tone="amber">🔒 Locked</Badge>}
      >
        <div className="metric-list" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
          <div className="metric"><span>Income</span><strong>{gbp(summary.incomePence)}</strong></div>
          <div className="metric"><span>Expenses</span><strong>{gbp(summary.expensesPence)}</strong></div>
          <div className="metric"><span>Net</span><strong>{gbp(summary.netPence, { sign: true })}</strong></div>
          <div className="metric"><span>Owed</span><strong>{gbp(summary.owedPence)}</strong></div>
        </div>
        {localLock?.note && <div style={{ padding: '0 16px 16px' }}><div className="notice info">{localLock.note}</div></div>}
        {localLock?.statement && localLock.statement.length > 0 && (
          <div style={{ padding: '0 16px 16px', display: 'grid', gap: 8 }}>
            <Table head={['Balance', 'Statement close', 'Calculated', 'Difference']} numHead={[1, 2, 3]}>
              {localLock.statement.map((check) => (
                <tr key={`${check.kind}:${check.name}`}>
                  <td>{check.name}<div className="muted small">{check.kind === 'card' ? 'Card · amount owed' : 'Bank account'}</div></td>
                  <td className="num">{gbp(check.statementPence)}</td>
                  <td className="num">{gbp(check.calculatedPence)}</td>
                  <td className="num">{check.differencePence === 0 ? <Badge tone="green">Agrees</Badge> : <Badge tone="amber">{gbp(check.differencePence, { sign: true })}</Badge>}</td>
                </tr>
              ))}
            </Table>
            {localLock.reconciledNote && <div className="notice warn">{localLock.reconciledNote}</div>}
          </div>
        )}
        {localLock && <div className="toolbar" style={{ borderBottom: 0 }}><button className="btn danger" onClick={unlockMonth}>Unlock this month</button></div>}
      </Section>
      </>
    );
  }

  const needsNote = statementRows.length > 0 && gate.differences.length > 0;
  return (
    <>
      <section className="verdict" data-tone={verdict.tone} aria-label="Month-end status">
        <span className="verdict-mark" aria-hidden="true" />
        <div className="verdict-copy">
          <strong>{verdict.title}</strong>
          <span>{verdict.detail}</span>
        </div>
      </section>
      <MonthEndGuideSection guide={guide} go={go} />
      <Section
        title={`Step 1 — Review the expected balances`}
        sub={`${MONTH_LONG[month - 1]} ${year}: check these are what the bank, cards and people records should show`}
      >
      <div className="metric-list" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
        <div className="metric"><span>Expected bank balance</span><strong>{gbp(d.totalAccountBalancePence)}</strong></div>
        <div className="metric"><span>Card balance</span><strong>{gbp(d.cardBalancePence)}</strong></div>
        <div className="metric"><span>Owed to me</span><strong>{gbp(d.totalOwedPence)}</strong></div>
        <div className="metric"><span>Bills this month</span><strong>{gbp(d.billsTotalPence)}</strong></div>
      </div>
      <Table head={['Type', 'Name', 'Expected balance']} numHead={[2]}>
        {d.accounts.map((a) => <tr key={`bank-${a.name}`}><td>Bank</td><td>{a.name}</td><td className="num"><strong>{gbp(a.balancePence)}</strong></td></tr>)}
        {d.cards.map((c) => <tr key={`card-${c.name}`}><td>Card</td><td>{c.name}</td><td className="num"><strong>{gbp(c.balancePence)}</strong></td></tr>)}
        {owedPeople.map((p) => <tr key={`person-${p.shortName}`}><td>Person</td><td>{p.shortName}</td><td className="num"><strong>{gbp(p.balancePence)}</strong></td></tr>)}
      </Table>
      {d.accounts.length + d.cards.length + owedPeople.length === 0 && <Empty>No balances to confirm yet.</Empty>}
      </Section>
      <Section
        title="Step 2 — Check the statements"
        sub={`Every figure starts at the calculated balance on the close date, ${dateUk(closeDate)} — the same cutoff the lock will store`}
      >
      <div style={{ padding: '0 16px 16px' }}>
        <p className="muted small" style={{ margin: 0 }}>
          Replace a figure with the closing balance printed on the statement.
          A difference needs a written note before the month can lock; an unchecked balance never blocks.
        </p>
      </div>
      <Table head={['Balance', 'Calculated', 'Statement close', 'Difference']} numHead={[1, 2, 3]}>
        {statementRows.map((row) => {
          const id = reconciliationKey(row);
          const raw = statementValueFor(row);
          const typed = raw.trim() === '' ? null : parseMoney(raw);
          const difference = typed === null ? null : typed - row.calculatedPence;
          return (
            <tr key={id}>
              <td><strong>{row.name}</strong><div className="muted small">{row.kind === 'card' ? 'Card · amount owed' : 'Bank account'}</div></td>
              <td className="num">{gbp(row.calculatedPence)}</td>
              <td>
                <input
                  className="input compact"
                  style={{ minWidth: 110 }}
                  inputMode="decimal"
                  aria-label={`Statement closing balance for ${row.name}`}
                  value={raw}
                  onChange={(event) => setStatementValue(id, event.target.value)}
                />
              </td>
              <td className="num">
                {difference === null ? <span className="muted small">Not checked</span>
                  : difference === 0 ? <Badge tone="green">Agrees</Badge>
                    : <Badge tone="amber">{gbp(difference, { sign: true })}</Badge>}
              </td>
            </tr>
          );
        })}
      </Table>
      {statementRows.length === 0 && <Empty>No active balances to check yet.</Empty>}
      {statementRows.length > 0 && (
        <div style={{ padding: '0 16px 16px' }}>
          <div className={`notice ${gate.blocked ? 'danger' : gate.differences.length ? 'warn' : 'info'}`}>{gate.message}</div>
        </div>
      )}
      </Section>
      <Section
        title="Step 3 — Lock the month"
        sub="Everything below shows Done and the month locks"
      >
      <Table head={['Requirement', 'Status']} numHead={[1]}>
        <tr>
          <td>As-Of reaches {dateUk(endDate)}</td>
          <td className="num">{complete ? <Badge tone="green">Done</Badge> : <Badge tone="amber">To do</Badge>}</td>
        </tr>
        <tr>
          <td>{needsNote ? `${gate.differences.length} statement difference${gate.differences.length === 1 ? '' : 's'} explained in the note` : 'Statement differences explained'}</td>
          <td className="num">{gate.blocked ? <Badge tone="amber">To do</Badge> : <Badge tone="green">Done</Badge>}</td>
        </tr>
        <tr>
          <td>Balances confirmed below</td>
          <td className="num">{confirmed ? <Badge tone="green">Done</Badge> : <Badge tone="amber">To do</Badge>}</td>
        </tr>
      </Table>
      {!complete && (
        <div style={{ padding: '0 16px 16px' }}>
          <div className="notice warn">Set the As-Of date to {dateUk(endDate)} or later in Settings before locking this month.</div>
        </div>
      )}
      <div style={{ padding: 16, display: 'grid', gap: 12 }}>
        <label className="muted small" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input id="month-end-confirm" type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          I have checked these balances against my bank, cards and people records.
        </label>
        <Field label={needsNote ? 'Reconciliation note (required — explains the difference)' : 'Reconciliation note (optional)'}>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Starling and Vanquis checked against statements" />
        </Field>
        <div><button className="btn primary" disabled={!complete || !confirmed || gate.blocked} onClick={lockMonth}>Lock {MONTH_LONG[month - 1]} {year}</button></div>
      </div>
      </Section>
    </>
  );
}

export function MonthEnd(props: ViewProps) {
  return (
    <MonthEndClose
      ds={props.ds}
      engine={props.engine}
      year={props.year}
      month={props.month}
      update={props.update}
      notify={props.notify}
      go={props.go}
    />
  );
}

export function Monthly({ ds, engine, year, month, setMonth, go }: ViewProps) {
  const s = engine.monthlySummary(year, month);
  const inc = s.breakdown.income as any;
  const exp = s.breakdown.expenses as any;
  const mainAccount = ds.settings.primaryAccount || ds.accounts[0]?.name || 'Main account';
  const asOf = engine.throughFor(year, month);
  const accounts = engine.accountBalances(asOf);
  const people = engine.owedByPerson(asOf);
  const today = todayIso();
  // The same verdict as the dashboard, read from this month's summary, and the
  // same Up next rail: the countdown cards plus this month's unpaid bills.
  const verdict = monthVerdict(s.locked, s.netPence, s.percentIncomeSpent, s.incomePence, s.expensesPence, MONTH_LONG[month - 1]);
  const monthBills = s.breakdown.bills.length ? s.breakdown.bills : engine.scheduledBills(year, month);
  const incomeSources: [string, number][] = [
    ['PIP', inc.pip],
    ['Universal Credit', inc.uc],
    [`${mainAccount} income`, inc.starlingIncome],
    ['People repayments', inc.peopleIncome],
  ];
  const expenseBuckets: [string, number, string][] = [
    ['Scheduled bills', exp.bills, 'violet'],
    ['People', exp.people, 'blue'],
    [`${mainAccount} cash`, exp.starling, 'accent'],
    ['Petrol / Other', exp.pseudo, 'amber'],
    ['Card spend', exp.cardSpend, 'red'],
    ['Card refunds', -exp.cardRefunds, 'accent'],
  ];
  const dueNext = [...monthBills]
    .filter((bill) => !bill.paid)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .slice(0, 4);

  return (
    <>
      <section className="verdict" data-tone={verdict.tone} aria-label="Month verdict">
        <span className="verdict-mark" aria-hidden="true" />
        <div className="verdict-copy">
          <strong>{verdict.title}</strong>
          <span>{verdict.detail}</span>
        </div>
        {!s.locked && s.incomePence > 0 && (
          <div className="verdict-meter">
            <Bar value={Math.min(s.percentIncomeSpent, 1)} tone={s.percentIncomeSpent > 0.9 ? 'red' : s.percentIncomeSpent > 0.75 ? 'amber' : 'accent'} />
            <span>{pct(s.percentIncomeSpent, 0)} spent</span>
          </div>
        )}
      </section>

      <div className="deck-grid">
        <div className="deck-main">
      <div className="kpi-cluster">
        <div className="kpi-cluster-head"><span>This month</span></div>
        <div className="kpi-grid">
          <Card title="Income" value={gbp(s.incomePence)} tone="pos" />
          <Card title="Expenses" value={gbp(s.expensesPence)} tone="neg" />
          <Card title="Net" value={gbp(s.netPence, { sign: true })} tone={s.netPence < 0 ? 'neg' : 'pos'} />
          <Card title="% income spent" value={pct(s.percentIncomeSpent)} tone={s.percentIncomeSpent > 1 ? 'warn' : 'neutral'} />
        </div>
      </div>

      {s.locked ? (
        <div className="notice warn">
          This month is locked. Its income, expenses, net and owed figures are saved in the month-end snapshot and cannot be edited.
          Select an open month to see the live bill engine and breakdowns.
        </div>
      ) : (
        <div className="two-col">
          <Section title="Income sources" sub="PIP is additive per month; UC is single-valued" actions={<button className="btn ghost sm" onClick={() => go('income')}>View income schedule</button>}>
            <div className="row-cards breakdown-cards">
              {incomeSources.map(([label, value]) => (
                <article className="row-card" key={`income-${label}`}>
                  <header>
                    <strong className="row-card-name">{label}</strong>
                    <strong className="row-card-amount">{gbp(Number(value))}</strong>
                  </header>
                  <Bar value={s.incomePence === 0 ? 0 : Number(value) / s.incomePence} />
                </article>
              ))}
            </div>
            <Table className="monthly-income-table" head={['Source', 'Amount', 'Share']} numHead={[1]}>
              {incomeSources.map(([label, value]) => (
                <tr key={label}>
                  <td>{label}</td>
                  <td className="num">{gbp(Number(value))}</td>
                  <td style={{ width: 130 }}><Bar value={s.incomePence === 0 ? 0 : Number(value) / s.incomePence} /></td>
                </tr>
              ))}
            </Table>
          </Section>

          <Section title="Expense composition" sub="Bills, people, cash, petrol/other and card spend">
            <div className="row-cards breakdown-cards">
              {expenseBuckets.map(([label, value, tone]) => (
                <article className="row-card" key={`expense-${label}`}>
                  <header>
                    <strong className="row-card-name">{label}</strong>
                    <strong className="row-card-amount">{gbp(Number(value))}</strong>
                  </header>
                  <Bar value={s.expensesPence === 0 ? 0 : Math.max(0, Number(value)) / s.expensesPence} tone={tone} />
                </article>
              ))}
            </div>
            <Table className="monthly-expense-table" head={['Bucket', 'Amount', 'Share']} numHead={[1]}>
              {expenseBuckets.map(([label, value, tone]) => (
                <tr key={label}>
                  <td>{label}</td>
                  <td className="num">{gbp(Number(value))}</td>
                  <td style={{ width: 130 }}><Bar value={s.expensesPence === 0 ? 0 : Math.max(0, Number(value)) / s.expensesPence} tone={tone} /></td>
                </tr>
              ))}
            </Table>
          </Section>
        </div>
      )}

      <Section title="Scheduled bills" sub="Due dates honour one-off Bill Changes; a bill whose payment is already in the transaction log says Paid from log and is counted once.">
        <div className="row-cards mini-cards monthly-bills-cards">
          {monthBills.map((b) => (
            <article className="row-card" key={`month-bill-${b.name}`}>
              <header>
                <strong className="row-card-name">{b.name}</strong>
                <strong className="row-card-amount">{gbp(b.amountPence)}</strong>
              </header>
              <div className="row-card-meta">
                <span>Due {dateUk(b.dueDate)}</span>
                {b.paymentMethod && <span>{b.paymentMethod}</span>}
                {b.account && <span>{b.account}</span>}
                {b.linkedSheet && <span>{b.linkedSheet}</span>}
                {b.paid ? <Badge tone="green">Paid</Badge> : <Badge>Scheduled</Badge>}
                {b.paidFromLog && <Badge tone="blue">Paid from log</Badge>}
              </div>
            </article>
          ))}
        </div>
        <Table className="monthly-bills-table ledger-table-start" head={['Bill', 'Due', 'Method', 'Paid from', 'Linked sheet', 'Amount', 'Status']} numHead={[5]}>
          {monthBills.map((b) => (
            <tr key={b.name}>
              <td><strong>{b.name}</strong></td>
              <td className="muted">{dateUk(b.dueDate)}</td>
              <td className="muted small">{b.paymentMethod || '—'}</td>
              <td className="muted small">{b.account || '—'}</td>
              <td className="muted small">{b.linkedSheet || '—'}</td>
              <td className="num"><strong>{gbp(b.amountPence)}</strong></td>
              <td>
                {b.paid ? <Badge tone="green">Paid</Badge> : <Badge>Scheduled</Badge>}
                {b.paidFromLog && (
                  <div
                    title="This bill's payment is already in the transaction log, so the account balance counts it once"
                    style={{ marginTop: 4 }}
                  >
                    <Badge tone="blue">Paid from log</Badge>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </Table>
        {s.breakdown.bills.length === 0 && <Empty>No bills scheduled for this month.</Empty>}
      </Section>

      <div className="two-col">
        <Section title="Accounts at month end" sub={dateUk(asOf)}>
          <div className="row-cards mini-cards monthly-account-cards">
            {accounts.map((a) => (
              <article className="row-card" key={`month-account-${a.name}`}>
                <header>
                  <strong className="row-card-name">{a.name}</strong>
                  <strong className="row-card-amount">{gbp(a.balancePence)}</strong>
                </header>
                <div className="row-card-meta"><span>Target {gbp(a.targetPence)}</span></div>
              </article>
            ))}
          </div>
          <Table className="monthly-accounts-table" head={['Account', 'Balance', 'Target']} numHead={[1, 2]}>
            {accounts.map((a) => (
              <tr key={a.name}>
                <td>{a.name}</td>
                <td className="num"><strong>{gbp(a.balancePence)}</strong></td>
                <td className="num muted">{gbp(a.targetPence)}</td>
              </tr>
            ))}
          </Table>
          {accounts.length === 0 && <Empty>No accounts yet.</Empty>}
        </Section>
        <Section title="People" sub="Owed = opening + lent − repaid">
          <div className="row-cards mini-cards monthly-people-cards">
            {people.map((p) => (
              <article className="row-card" key={`month-person-${p.shortName}`}>
                <header>
                  <strong className="row-card-name">{p.shortName}</strong>
                  <strong className="row-card-amount">{gbp(p.balancePence)}</strong>
                </header>
              </article>
            ))}
          </div>
          <Table className="monthly-people-table" head={['Person', 'Owed']} numHead={[1]}>
            {people.map((p) => (
              <tr key={p.shortName}>
                <td>{p.shortName}</td>
                <td className="num"><strong>{gbp(p.balancePence)}</strong></td>
              </tr>
            ))}
          </Table>
          {people.length === 0 && <Empty>No people added yet.</Empty>}
        </Section>
      </div>
        </div>
        <aside className="deck-side" aria-label="Up next">
          <div className="deck-side-head">
            <span>Up next</span>
            <span className="deck-side-count">{dueNext.length === 0 ? 'clear' : `${dueNext.length} due`}</span>
          </div>
          {/* Monthly's summary cards carry no subtitle, so these two drop theirs
              rather than standing a line taller than the row. */}
          <IncomeAndHolidayCards ds={ds} engine={engine} year={year} compact />
          <section className="panel due-next">
            <header className="panel-head">
              <div>
                <h2>Due next</h2>
                <p>Unpaid bills, soonest first</p>
              </div>
              <button className="btn ghost sm" onClick={() => go('bills')}>View bills</button>
            </header>
            {dueNext.length === 0 ? (
              <Empty>Nothing due — every bill is paid.</Empty>
            ) : (
              <div className="list">
                {dueNext.map((bill) => {
                  const days = daysUntil(bill.dueDate, today);
                  return (
                    <div className="list-row" key={bill.name}>
                      <div className="title">{bill.name}<div className="sub">{dateUk(bill.dueDate)} · {gbp(bill.amountPence)}</div></div>
                      <Badge tone={days < 0 ? 'red' : days <= 7 ? 'amber' : 'neutral'}>{countdownLabel(days)}</Badge>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </aside>
      </div>
    </>
  );
}

type ScheduleScheme = 'pip' | 'uc';
type ScheduleYearKey = 'year2026' | 'year2027' | 'year2028';
type ScheduleDraft = { scheme: ScheduleScheme; month: string; date: string; amount: string };

const SCHEDULE_YEARS = [2026, 2027, 2028] as const;
const scheduleYearKey = (year: number): ScheduleYearKey => year === 2027 ? 'year2027' : year === 2028 ? 'year2028' : 'year2026';
const scheduleMonthPrefix = (year: number, month: string) => `${year}-${String(MONTHS.indexOf(month) + 1).padStart(2, '0')}`;
const scheduleHasPayment = (row: any, key: ScheduleYearKey) => {
  const cell = row?.[key];
  return !!(cell?.date || cell?.amountPence);
};

function ScheduleInput({ kind, value, onCommit, label }: { kind: 'date' | 'money'; value: string; onCommit: (next: string) => boolean; label: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    const next = draft.trim();
    if (next === value) return;
    if (!onCommit(next)) setDraft(value);
  };
  return (
    <input
      className={`table-input${kind === 'date' ? ' date' : ''}`}
      aria-label={label}
      type={kind === 'date' ? 'date' : 'text'}
      inputMode={kind === 'money' ? 'decimal' : undefined}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
        if (e.key === 'Escape') { setDraft(value); }
      }}
    />
  );
}

export function Income({ ds, engine, year, month, update, notify }: ViewProps) {
  const targetYear = ds.settings.targetYear;
  // The stored schedule only covers 2026–2028. A later year is read from the
  // PIP/UC plan, so the page never shows one year's rows as another's.
  const planned = !(SCHEDULE_YEARS as readonly number[]).includes(year);
  const [draft, setDraft] = useState<ScheduleDraft>(() => ({ scheme: 'pip', month: MONTHS[month - 1], date: '', amount: '' }));
  const [rate, setRate] = useState<{ scheme: ScheduleScheme; month: string; amount: string }>(() => ({ scheme: 'pip', month: MONTHS[month - 1], amount: '' }));
  const [regular, setRegular] = useState({ name: 'Take-home pay', amount: '', day: '1' });
  const [editingIncomeId, setEditingIncomeId] = useState<string | null>(null);

  useEffect(() => setDraft((current) => ({ ...current, month: MONTHS[month - 1] })), [month]);
  useEffect(() => setRate((current) => ({ ...current, month: MONTHS[month - 1] })), [month]);

  const yearKey: ScheduleYearKey = planned ? 'year2026' : scheduleYearKey(year);
  const asOf = ds.settings.asOfDate;
  const current = engine.monthlyIncome(year, month);
  const rowsFor = (scheme: ScheduleScheme) => ds.incomeSchedules[scheme]
    .map((row, index) => ({ row, index, cell: row[yearKey] ?? { date: '', amountPence: 0 } }));
  /** The plan carries on from the 2028 payments: PIP every 28 days, UC on the 27th. */
  const planRows = (scheme: ScheduleScheme) => plannedPayments(ds, scheme, `${year}-01-01`, `${year}-12-31`)
    .map((payment, index) => ({ row: { month: MONTHS[Number(payment.date.slice(5, 7)) - 1] }, index, cell: payment }));
  const pipRows = planned ? planRows('pip') : rowsFor('pip');
  const ucRows = planned ? planRows('uc') : rowsFor('uc');
  const pipTotal = pipRows.reduce((sum, entry) => sum + (entry.cell.amountPence || 0), 0);
  const ucTotal = ucRows.reduce((sum, entry) => sum + (entry.cell.amountPence || 0), 0);
  const selectedTotal = pipTotal + ucTotal;
  const countSet = (rows: { cell: any }[]) => rows.filter(({ cell }) => !!cell?.date || !!cell?.amountPence).length;
  const paymentsSet = countSet(pipRows) + countSet(ucRows);

  const validateDate = (date: string, monthLabel: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && date.startsWith(`${scheduleMonthPrefix(year, monthLabel)}-`);

  const editDate = (scheme: ScheduleScheme, rowIndex: number, monthLabel: string, next: string) => {
    if (!validateDate(next, monthLabel)) {
      notify(`Choose a date in ${monthLabel} ${year}`);
      return false;
    }
    update((dataset) => {
      const row = dataset.incomeSchedules[scheme][rowIndex];
      if (!row[yearKey]) row[yearKey] = { date: '', amountPence: 0 };
      row[yearKey].date = next;
    });
    return true;
  };

  const editAmount = (scheme: ScheduleScheme, rowIndex: number, next: string) => {
    const cleaned = next.replace(/[£,\s]/g, '');
    if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
      notify('Enter a valid amount, for example 306.80');
      return false;
    }
    update((dataset) => {
      const row = dataset.incomeSchedules[scheme][rowIndex];
      if (!row[yearKey]) row[yearKey] = { date: '', amountPence: 0 };
      row[yearKey].amountPence = parseMoney(cleaned);
    });
    return true;
  };

  /**
   * An effective-dated rate: the chosen month and every later month with a
   * payment in the selected year take the new amount. Earlier months keep what
   * they were paid, so an April rate change never rewrites January to March.
   */
  const applyRateChange = () => {
    const amountPence = parseMoney(rate.amount);
    if (!Number.isInteger(amountPence) || amountPence <= 0) {
      notify('Enter an amount above zero');
      return;
    }
    const targets = incomeRateTargets(ds, rate.scheme, year, rate.month);
    if (targets.length === 0) {
      notify(`No ${rate.scheme === 'pip' ? 'PIP' : 'Universal Credit'} payments from ${rate.month} ${year} to change`);
      return;
    }
    update((dataset) => { applyIncomeRateChange(dataset, rate.scheme, year, rate.month, amountPence); });
    setRate((current) => ({ ...current, amount: '' }));
    notify(`${rate.scheme === 'pip' ? 'PIP' : 'Universal Credit'} set to ${gbp(amountPence)} from ${rate.month} ${year} — ${targets.length} payment${targets.length === 1 ? '' : 's'} updated`);
  };

  const addPayment = () => {
    const amountPence = parseMoney(draft.amount);
    if (!validateDate(draft.date, draft.month)) {
      notify(`Choose a ${draft.month} ${year} payment date`);
      return;
    }
    if (!Number.isInteger(amountPence) || amountPence <= 0) {
      notify('Enter an amount above zero');
      return;
    }
    if (draft.scheme === 'uc' && ds.incomeSchedules.uc.some((row) => row.month === draft.month && scheduleHasPayment(row, yearKey))) {
      notify(`UC already has a ${draft.month} ${year} payment — edit that row instead`);
      return;
    }

    update((dataset) => {
      const rows = dataset.incomeSchedules[draft.scheme];
      if (draft.scheme === 'uc') {
        const existing = rows.find((row) => row.month === draft.month);
        if (existing) {
          existing[yearKey] = { date: draft.date, amountPence };
          return;
        }
      } else {
        const blank = rows.find((row) => row.month === draft.month && !scheduleHasPayment(row, yearKey));
        if (blank) {
          blank[yearKey] = { date: draft.date, amountPence };
          return;
        }
      }
      rows.push({
        month: draft.month,
        year2026: { date: '', amountPence: 0 },
        year2027: { date: '', amountPence: 0 },
        year2028: { date: '', amountPence: 0 },
        [yearKey]: { date: draft.date, amountPence },
      });
    });
    setDraft((current) => ({ ...current, date: '', amount: '' }));
    notify(`${draft.scheme === 'pip' ? 'PIP' : 'Universal Credit'} payment added for ${draft.month} ${year}`);
  };

  const saveRegularIncome = () => {
    const amountPence = parseMoney(regular.amount);
    if (!Number.isFinite(amountPence) || amountPence <= 0) {
      notify('Enter a monthly income above zero');
      return;
    }
    const name = regular.name.trim() || 'Regular income';
    const payDay = Math.min(31, Math.max(1, Math.trunc(Number(regular.day) || 1)));
    const editing = editingIncomeId !== null;
    update((dataset) => {
      const sources = [...(dataset.incomeSources ?? [])];
      if (editing && editingIncomeId) {
        const index = sources.findIndex((source) => source.id === editingIncomeId);
        if (index >= 0) sources[index] = { ...sources[index], name, amountPence, payDay };
        dataset.incomeSources = sources;
      } else {
        dataset.incomeSources = [...sources, {
          id: `income_${Date.now().toString(36)}`,
          name,
          amountPence,
          payDay,
          active: true,
        }];
      }
    });
    setEditingIncomeId(null);
    setRegular({ name: 'Take-home pay', amount: '', day: '1' });
    notify(editing
      ? `${name} updated — the forecast and safe to spend now use it`
      : `${name} added — the forecast and safe to spend now use it`);
  };

  const editRegularIncome = (id: string) => {
    const source = (ds.incomeSources ?? []).find((entry) => entry.id === id);
    if (!source) return;
    setRegular({ name: source.name, amount: (source.amountPence / 100).toFixed(2), day: String(source.payDay || 1) });
    setEditingIncomeId(id);
  };

  const removeRegularIncome = (id: string) => {
    update((dataset) => {
      dataset.incomeSources = (dataset.incomeSources ?? []).filter((source) => source.id !== id);
    });
    if (editingIncomeId === id) {
      setEditingIncomeId(null);
      setRegular({ name: 'Take-home pay', amount: '', day: '1' });
    }
    notify('Regular income removed');
  };

  const renderScheme = (scheme: ScheduleScheme, title: string, rows: { row: any; index: number; cell: any }[], total: number) => {
    const setCount = countSet(rows);
    return (
    <Section
      title={title}
      sub={planned
        ? `${year} — ${setCount} planned payment${setCount === 1 ? '' : 's'}; the plan carries the 2028 amount forward`
        : `${year} — ${setCount} payment${setCount === 1 ? '' : 's'} set; every month's date and amount can be edited`}
    >
      <Table className="income-schedule-table" head={['Month', 'Payment date', 'Amount', 'Status']}>
        {rows.map(({ row, index, cell }) => (
          <tr key={`${scheme}-${index}`}>
            <td><strong>{row.month}</strong></td>
            <td>
              {planned ? <span className="nowrap">{dateUk(cell.date)}</span> : (
                <ScheduleInput
                  kind="date"
                  value={cell.date || ''}
                  label={`${title} ${row.month} date`}
                  onCommit={(next) => editDate(scheme, index, row.month, next)}
                />
              )}
            </td>
            <td className="num">
              {planned ? gbp(cell.amountPence) : (
                <ScheduleInput
                  kind="money"
                  value={cell.amountPence ? (cell.amountPence / 100).toFixed(2) : ''}
                  label={`${title} ${row.month} amount`}
                  onCommit={(next) => editAmount(scheme, index, next)}
                />
              )}
            </td>
            <td>{!cell?.date ? <Badge>Not set</Badge> : cell.date <= asOf ? <Badge tone="green">Paid</Badge> : <Badge>Scheduled</Badge>}</td>
          </tr>
        ))}
        {rows.length > 0 && (
          <tr>
            <td colSpan={2}><strong>Total</strong></td>
            <td className="num"><strong>{gbp(total)}</strong></td>
            <td />
          </tr>
        )}
      </Table>
      {rows.length > 0 && (
        <div className="row-cards income-schedule-cards">
          {rows.map(({ row, index, cell }) => (
            <article className="row-card income-card" key={`${scheme}-card-${index}`}>
              <div className="income-card-line">
                <div className="income-card-slot">
                  <span className="row-card-field-label">Month</span>
                  <strong className="income-card-value">{row.month}</strong>
                </div>
                <div className="income-card-slot">
                  <span className="row-card-field-label">Payment date</span>
                  {planned ? <span className="income-card-value nowrap">{dateUk(cell.date)}</span> : (
                    <ScheduleInput
                      kind="date"
                      value={cell.date || ''}
                      label={`${title} ${row.month} date`}
                      onCommit={(next) => editDate(scheme, index, row.month, next)}
                    />
                  )}
                </div>
              </div>
              <div className="income-card-line">
                <div className="income-card-slot">
                  <span className="row-card-field-label">Amount</span>
                  {planned ? <strong className="income-card-value">{gbp(cell.amountPence)}</strong> : (
                    <ScheduleInput
                      kind="money"
                      value={cell.amountPence ? (cell.amountPence / 100).toFixed(2) : ''}
                      label={`${title} ${row.month} amount`}
                      onCommit={(next) => editAmount(scheme, index, next)}
                    />
                  )}
                </div>
                <div className="income-card-slot">
                  <span className="row-card-field-label">Status</span>
                  <span>{!cell?.date ? <Badge>Not set</Badge> : cell.date <= asOf ? <Badge tone="green">Paid</Badge> : <Badge>Scheduled</Badge>}</span>
                </div>
              </div>
            </article>
          ))}
          <article className="row-card income-total-card">
            <strong>Total</strong>
            <strong>{gbp(total)}</strong>
          </article>
        </div>
      )}
      {rows.length === 0 && <Empty>{planned
        ? `No ${title} planned for ${year} — the plan runs to 2040.`
        : `No ${title} entries for ${year}. Add one below.`}</Empty>}
    </Section>
    );
  };

  return (
    <>
      <Section
        title={planned ? 'Income plan' : 'Income schedule'}
        sub={planned
          ? 'Planned PIP and Universal Credit payments for this year, carried on from the 2028 schedule'
          : 'PIP and Universal Credit dates and amounts used by the monthly income engine'}
        actions={<Badge tone="blue">{year} {planned ? 'plan' : 'schedule'}</Badge>}
      >
        <div className="kpi-grid" style={{ padding: '14px 14px 0' }}>
          <Card title={`Regular income — ${MONTH_LONG[month - 1]}`} value={gbp(current.regularIncome)} sub="Monthly income sources" tone="pos" />
          <Card title={`PIP — ${MONTH_LONG[month - 1]}`} value={gbp(current.pip)} sub={`${year} ${planned ? 'plan' : 'schedule'}`} tone="pos" />
          <Card title={`Universal Credit — ${MONTH_LONG[month - 1]}`} value={gbp(current.uc)} sub={`${year} ${planned ? 'plan' : 'schedule'}`} tone="pos" />
          <Card title={`${year} ${planned ? 'planned' : 'scheduled'}`} value={gbp(selectedTotal)} sub={`${paymentsSet} payment${paymentsSet === 1 ? '' : 's'} ${planned ? 'in the plan' : 'set'}`} />
          <Card title="Target year" value={String(targetYear)} sub="Default year when the app opens" />
        </div>
        <div className="notice" style={{ margin: '14px' }}>
          {planned ? (
            <>
              <strong>Where these dates come from:</strong> the schedule stops in 2028, so this year is planned on from it — PIP every 28 days after the 24 December 2028 payment, and Universal Credit on the 27th of each month, moved back to the last working day when the 27th is a weekend or bank holiday. Both carry the 2028 amount until you change the schedule.
            </>
          ) : (
            <>
              <strong>Where this month’s income comes from:</strong> Dashboard and Monthly read these rows for the year in the app bar. PIP rows for the selected month are added together; UC uses one row per month. Locked months keep their saved month-end totals, so editing a past locked month does not rewrite its snapshot.
            </>
          )}
        </div>
      </Section>

      <Section
        title="Regular income"
        sub="Monthly take-home pay or a pension. The forecast and safe to spend use its pay day."
      >
        {(ds.incomeSources ?? []).filter((source) => source.active !== false).length > 0 ? (
          <Table head={['Name', 'Monthly', 'Pay day', '']}>
            {(ds.incomeSources ?? []).filter((source) => source.active !== false).map((source) => (
              <tr key={source.id}>
                <td><strong>{source.name}</strong></td>
                <td className="num">{gbp(source.amountPence)}</td>
                <td>Day {Math.min(31, Math.max(1, Number(source.payDay) || 1))}</td>
                <td>
                  <button className="btn ghost sm" type="button" onClick={() => editRegularIncome(source.id)}>Edit</button>{' '}
                  <button className="btn ghost sm" type="button" onClick={() => removeRegularIncome(source.id)}>Remove</button>
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No regular income yet. Add take-home pay so the forecast knows what comes in.</Empty>
        )}
        <div className="inline-form">
          <Field label="Name">
            <input className="input" placeholder="e.g. Take-home pay" value={regular.name} onChange={(event) => setRegular({ ...regular, name: event.target.value })} />
          </Field>
          <Field label="Monthly £">
            <input className="input" inputMode="decimal" placeholder="0.00" value={regular.amount} onChange={(event) => setRegular({ ...regular, amount: event.target.value })} />
          </Field>
          <Field label="Pay day">
            <input className="input" type="number" min={1} max={31} value={regular.day} onChange={(event) => setRegular({ ...regular, day: event.target.value })} />
          </Field>
          <button className="btn primary" type="button" onClick={saveRegularIncome}>{editingIncomeId ? 'Save income' : 'Add income'}</button>
          {editingIncomeId && (
            <button
              className="btn ghost"
              type="button"
              onClick={() => { setEditingIncomeId(null); setRegular({ name: 'Take-home pay', amount: '', day: '1' }); }}
            >
              Cancel
            </button>
          )}
        </div>
      </Section>

      <div className="two-col">
        {renderScheme('pip', 'PIP payments', pipRows, pipTotal)}
        {renderScheme('uc', 'Universal Credit payments', ucRows, ucTotal)}
      </div>

      {!planned && (<>
      <Section title={`Change ${year} amount from a month`} sub="An effective-dated rate change: that month and every later month with a payment take the new amount; earlier months keep theirs">
        <div className="inline-form">
          <Field label="Type">
            <select className="select" value={rate.scheme} onChange={(e) => setRate({ ...rate, scheme: e.target.value as ScheduleScheme })}>
              <option value="pip">PIP</option>
              <option value="uc">Universal Credit</option>
            </select>
          </Field>
          <Field label="From month">
            <select className="select" value={rate.month} onChange={(e) => setRate({ ...rate, month: e.target.value })}>
              {MONTHS.map((label) => <option key={label} value={label}>{label}</option>)}
            </select>
          </Field>
          <Field label="New amount £">
            <input className="input" inputMode="decimal" placeholder="0.00" value={rate.amount} onChange={(e) => setRate({ ...rate, amount: e.target.value })} />
          </Field>
          <button className="btn primary" onClick={applyRateChange}>Apply from {rate.month}</button>
        </div>
        <div className="muted small" style={{ padding: '0 14px 14px' }}>
          Applies to {year} only and leaves months without a payment alone. Use the year bar for another year's rates.
        </div>
      </Section>

      <Section title={`Add ${year} payment`} sub="Adds a dated PIP or UC payment to the selected year; existing rows remain editable above">
        <div className="inline-form">
          <Field label="Type">
            <select className="select" value={draft.scheme} onChange={(e) => setDraft({ ...draft, scheme: e.target.value as ScheduleScheme })}>
              <option value="pip">PIP</option>
              <option value="uc">Universal Credit</option>
            </select>
          </Field>
          <Field label="Month">
            <select className="select" value={draft.month} onChange={(e) => setDraft({ ...draft, month: e.target.value })}>
              {MONTHS.map((label) => <option key={label} value={label}>{label}</option>)}
            </select>
          </Field>
          <Field label="Date">
            <input className="input" type="date" min={`${year}-01-01`} max={`${year}-12-31`} value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} />
          </Field>
          <Field label="Amount £">
            <input className="input" inputMode="decimal" placeholder="0.00" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} />
          </Field>
          <button className="btn primary" onClick={addPayment}>Add payment</button>
        </div>
        <div className="muted small" style={{ padding: '0 14px 14px' }}>
          PIP allows more than one payment in a month — December 2026 has two. UC keeps one payment per month.
        </div>
      </Section>
      </>)}
    </>
  );
}
