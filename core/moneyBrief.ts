/**
 * The proactive money brief. Every point is derived from the same engine that
 * draws the Dashboard, Calendar, Forecast and caps, so the assistant can lead
 * with useful facts before the user types a question. Nothing here is stored,
 * nothing changes the budget and no AI call is needed to build it.
 */
import type { Dataset, Engine } from './engine.ts';
import { safeToSpend, type SafeToSpend } from './calendar.ts';
import { buildForecast } from './forecast.ts';
import { capProgress } from './caps.ts';
import { savingsPlan } from './savingsPlan.ts';

export type MoneyBriefTone = 'good' | 'info' | 'warn' | 'danger';

export interface MoneyBriefItem {
  id: string;
  tone: MoneyBriefTone;
  title: string;
  detail: string;
  view?: string;
}

export interface MoneyBrief {
  asOf: string;
  safe: SafeToSpend;
  items: MoneyBriefItem[];
  questions: string[];
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86_400_000;

const money = (pence: number) => `${pence < 0 ? '-' : ''}£${(Math.abs(pence) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function ukDate(iso: string): string {
  const [year, month, day] = iso.slice(0, 10).split('-');
  return year && month && day ? `${day}/${month}/${year}` : iso;
}

function daysBetween(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  return Number.isFinite(start) && Number.isFinite(end) ? Math.round((end - start) / DAY_MS) : 0;
}

function monthName(key: string): string {
  const [year, month] = key.split('-').map(Number);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return key || 'the year ahead';
  return `${MONTH_NAMES[month - 1]} ${year}`;
}

function upcomingBills(ds: Dataset, engine: Engine, from: string) {
  void ds;
  const startYear = Number(from.slice(0, 4));
  const startMonth = Number(from.slice(5, 7));
  if (!Number.isFinite(startYear) || !Number.isFinite(startMonth)) return [];
  const rows: ReturnType<Engine['scheduledBills']> = [];
  for (let offset = 0; offset < 2; offset += 1) {
    const absolute = startYear * 12 + (startMonth - 1) + offset;
    const year = Math.floor(absolute / 12);
    const month = (absolute % 12) + 1;
    for (const bill of engine.scheduledBills(year, month)) {
      if (bill.dueDate >= from && !bill.paid) rows.push(bill);
    }
  }
  return rows.sort((left, right) => left.dueDate.localeCompare(right.dueDate) || left.name.localeCompare(right.name));
}

/**
 * Build the brief for today. Every point — safe to spend, upcoming bills,
 * caps, forecast and the next money move — uses the same "now" date, so the
 * brief never mixes today's cash with another month's caps or forecast. Tests
 * pass a fixed date; screens pass today's date.
 */
export function buildMoneyBrief(
  ds: Dataset,
  engine: Engine,
  today = ds.settings.asOfDate,
): MoneyBrief {
  const safe = safeToSpend(ds, engine, today);
  const year = Number(today.slice(0, 4)) || ds.settings.targetYear;
  const month = Number(today.slice(5, 7)) || 1;
  const items: MoneyBriefItem[] = [];
  const questions: string[] = [];
  const addQuestion = (text: string) => {
    if (text && !questions.includes(text)) questions.push(text);
  };

  const hasAccounts = ds.accounts.some((account) => account.active !== false);
  const activeBills = ds.bills.filter((bill) => bill.active !== false);
  const hasIncomeSchedule = (ds.incomeSchedules?.pip?.length ?? 0) + (ds.incomeSchedules?.uc?.length ?? 0) > 0
    || (ds.incomeSources ?? []).some((source) => source.active !== false && Number(source.amountPence) > 0);

  if (!hasAccounts) {
    items.push({
      id: 'no-account',
      tone: 'info',
      title: 'Add your main account',
      detail: 'Safe to spend and the 12-month forecast start from the money in your accounts.',
      view: 'setup',
    });
    addQuestion('How do I set up my first account?');
  } else {
    const horizon = safe.nextIncomeDate
      ? `before ${safe.nextIncomeKind ?? 'income'} on ${ukDate(safe.horizonDate)}`
      : `before month end on ${ukDate(safe.horizonDate)}`;
    const savings = safe.savingsPence > 0 ? ` and ${money(safe.savingsPence)} set aside for savings` : '';
    if (safe.availablePence < 0) {
      items.push({
        id: 'safe-to-spend',
        tone: 'danger',
        title: `Short by ${money(-safe.availablePence)} ${horizon}`,
        detail: `Cash ${money(safe.cashPence)} minus ${money(safe.billsPence)} of bills${savings}.`,
        view: 'calendar',
      });
    } else {
      items.push({
        id: 'safe-to-spend',
        tone: 'good',
        title: `${money(safe.availablePence)} safe to spend ${horizon}`,
        detail: `Cash ${money(safe.cashPence)} minus ${money(safe.billsPence)} of bills${savings}.`,
        view: 'calendar',
      });
    }
    addQuestion('Why is my safe-to-spend figure what it is?');
  }

  const upcoming = upcomingBills(ds, engine, today);
  if (upcoming.length > 0) {
    const first = upcoming[0];
    const days = daysBetween(today, first.dueDate);
    const when = days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
    items.push({
      id: 'next-bill',
      tone: days <= 3 ? 'warn' : 'info',
      title: `Next bill: ${first.name} ${money(first.amountPence)}`,
      detail: `Due ${ukDate(first.dueDate)} (${when})${first.account ? ` from ${first.account}` : ''}.`,
      view: 'bills',
    });
    addQuestion('What bills are due before my next income?');
  } else if (activeBills.length === 0) {
    items.push({
      id: 'no-bills',
      tone: 'info',
      title: 'Add your top bills',
      detail: 'Bills make safe to spend and the 12-month forecast accurate.',
      view: 'bills',
    });
    addQuestion('Which bills should I add first?');
  }

  const capAlert = capProgress(ds, year, month).find((cap) => cap.ratio >= 0.8);
  if (capAlert) {
    const over = capAlert.ratio > 1;
    items.push({
      id: `cap-${capAlert.id}`,
      tone: over ? 'danger' : 'warn',
      title: over ? `${capAlert.label} cap passed` : `${capAlert.label} cap at ${Math.round(capAlert.ratio * 100)}%`,
      detail: over
        ? `${money(capAlert.spentPence)} spent of ${money(capAlert.amountPence)} — ${money(capAlert.spentPence - capAlert.amountPence)} over.`
        : `${money(capAlert.spentPence)} of ${money(capAlert.amountPence)} used; ${money(capAlert.remainingPence)} left this month.`,
      view: 'reports',
    });
    addQuestion(`How can I stay under my ${capAlert.label} cap?`);
  }

  if (hasAccounts || activeBills.length > 0 || hasIncomeSchedule) {
    const forecast = buildForecast(ds, engine, { through: today });
    if (forecast.monthsNegative > 0) {
      items.push({
        id: 'forecast-negative',
        tone: 'warn',
        title: `${forecast.monthsNegative} month${forecast.monthsNegative === 1 ? '' : 's'} below zero in the next year`,
        detail: `Cash falls to ${money(forecast.lowestPence)} in ${monthName(forecast.lowestKey)}.`,
        view: 'forecast',
      });
      addQuestion('How can I stop my forecast going below zero?');
    } else if (forecast.totalIncomePence === 0) {
      items.push({
        id: 'forecast-income',
        tone: 'info',
        title: 'Forecast uses bills only',
        detail: 'Add regular pay or PIP or Universal Credit payment dates on Income so the forecast includes money coming in.',
        view: 'income',
      });
      addQuestion('How do I add income to my forecast?');
    } else {
      items.push({
        id: 'forecast-ok',
        tone: 'good',
        title: 'Forecast stays above zero',
        detail: `Lowest cash ${money(forecast.lowestPence)} in ${monthName(forecast.lowestKey)}; cash in 12 months ${money(forecast.endPence)}.`,
        view: 'forecast',
      });
      addQuestion('How does my 12-month forecast look?');
    }
  }

  if (items.length < 4 && hasAccounts) {
    const plan = savingsPlan(ds, engine, year, month, today);
    const action = plan.actions[0];
    if (action) {
      items.push({
        id: 'next-move',
        tone: 'info',
        title: `Next money move: ${action.title}`,
        detail: action.detail,
        view: action.view,
      });
      addQuestion('What is the one change that saves the most money this month?');
    }
  }

  if (questions.length === 0) addQuestion('What should I do next with my money?');
  return {
    asOf: today,
    safe,
    items: items.slice(0, 5),
    questions: questions.slice(0, 4),
  };
}
