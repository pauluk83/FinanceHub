/**
 * The savings plan: pots, habits and the next action, all derived from the budget.
 *
 * Nothing here is stored and nothing here moves money. A pot reads a real
 * balance against a target the owner already set, and a habit reads the same
 * cap progress the Reports page and Notifications use, so the plan cannot
 * disagree with either of them. The plan only says how the month is going and
 * what would help next.
 */
import type { Dataset, Engine } from './engine.ts';
import { CAP_PRESETS, capSpend, savedCaps } from './caps.ts';

export const PLAN_TARGETS = {
  bufferPence: 50_000,
  emergencyPence: 100_000,
  bufferMonthlyPence: 10_000,
  emergencyMonthlyPence: 15_000,
} as const;

export type HabitState = 'done' | 'on' | 'close' | 'over';

export interface PlanPot {
  id: string;
  name: string;
  why: string;
  balancePence: number;
  targetPence: number;
  monthlyPence: number;
  remainingPence: number;
  /** 0 to 1; 1 means the target is held. */
  progress: number;
  done: boolean;
}

export interface PlanHabit {
  id: string;
  label: string;
  rule: string;
  spentPence: number;
  limitPence: number;
  remainingPence: number;
  state: HabitState;
  advice: string;
  view: string;
}

export interface PlanAction {
  id: string;
  title: string;
  detail: string;
  view: string;
}

export interface SavingsPlan {
  pots: PlanPot[];
  habits: PlanHabit[];
  actions: PlanAction[];
  doneHabits: number;
  totalHabits: number;
  /** Money put into the emergency pot this month. */
  setAsidePence: number;
  month: string;
}

const money = (pence: number) => `${pence < 0 ? '-' : ''}£${(Math.abs(pence) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const EMERGENCY = /backup|emergency|rainy/i;
const HOLIDAY = /holiday|trip|xmas|christmas/i;

function pot(
  id: string,
  name: string,
  why: string,
  balancePence: number,
  targetPence: number,
  monthlyPence: number,
): PlanPot {
  const target = targetPence > 0 ? targetPence : 0;
  const balance = Math.max(0, Math.round(balancePence));
  const remainingPence = Math.max(0, target - balance);
  return {
    id,
    name,
    why,
    balancePence: balance,
    targetPence: target,
    monthlyPence,
    remainingPence,
    progress: target > 0 ? Math.min(1, balance / target) : 0,
    done: target > 0 && balance >= target,
  };
}

/** The pots in the plan: the everyday buffer, the emergency fund and a holiday pot when one exists. */
export function planPots(ds: Dataset, engine: Engine, today = ds.settings.asOfDate): PlanPot[] {
  const balances = new Map(engine.accountBalances(today).map((account) => [String(account.name), account.balancePence]));
  const pots: PlanPot[] = [];

  const buffer = ds.accounts.find((account) => /starling/i.test(account.name))
    ?? (ds.settings.primaryAccount ? ds.accounts.find((account) => account.name === ds.settings.primaryAccount) : undefined)
    ?? ds.accounts[0];
  if (buffer) {
    pots.push(pot(
      'buffer',
      `${buffer.name} buffer`,
      'Keeps the everyday account out of the red',
      balances.get(buffer.name) ?? buffer.openingPence ?? 0,
      buffer.targetPence || PLAN_TARGETS.bufferPence,
      PLAN_TARGETS.bufferMonthlyPence,
    ));
  }

  const emergencyAccount = ds.accounts.find((account) => EMERGENCY.test(account.name));
  const emergencySavings = ds.savings?.find((account) => EMERGENCY.test(account.name));
  if (emergencyAccount) {
    pots.push(pot(
      'emergency',
      `${emergencyAccount.name} emergency fund`,
      'Money that does not come back out except in a real emergency',
      balances.get(emergencyAccount.name) ?? emergencyAccount.openingPence ?? 0,
      emergencyAccount.targetPence || PLAN_TARGETS.emergencyPence,
      PLAN_TARGETS.emergencyMonthlyPence,
    ));
  } else if (emergencySavings) {
    pots.push(pot(
      'emergency',
      `${emergencySavings.name} emergency fund`,
      'Money that does not come back out except in a real emergency',
      emergencySavings.balancePence ?? 0,
      emergencySavings.targetPence || PLAN_TARGETS.emergencyPence,
      emergencySavings.monthlyContributionPence || PLAN_TARGETS.emergencyMonthlyPence,
    ));
  }

  const holiday = ds.savings?.find((account) => HOLIDAY.test(account.name));
  if (holiday) {
    pots.push(pot(
      'holiday',
      `${holiday.name} holiday pot`,
      'A trip comes from this pot only, never from a card',
      holiday.balancePence ?? 0,
      holiday.targetPence || 0,
      holiday.monthlyContributionPence || 0,
    ));
  }

  return pots;
}

function adviceFor(label: string, spentPence: number, limitPence: number): string {
  const remaining = limitPence - spentPence;
  if (spentPence === 0) return `Nothing spent on ${label} this month.`;
  if (spentPence >= limitPence) return `${money(spentPence - limitPence)} over. Stop ${label} spending for the rest of the month.`;
  if (spentPence >= limitPence * 0.8) return `${money(remaining)} left. Slow down on ${label}.`;
  return `${money(remaining)} left of the ${money(limitPence)} cap.`;
}

/**
 * The monthly habits, read from the caps. A saved cap wins; with no cap the plan
 * figure is used, so the habit and the Reports row always show one number.
 */
export function planHabits(ds: Dataset, year: number, month: number): PlanHabit[] {
  const spend = capSpend(ds, year, month);
  const caps = new Map(savedCaps(ds).map((cap) => [cap.id, cap.amountPence]));
  const habits: PlanHabit[] = [];

  for (const preset of CAP_PRESETS) {
    const limitPence = caps.get(preset.id) ?? preset.defaultPence;
    const spentPence = spend[preset.id]?.spentPence ?? 0;
    const state: HabitState = spentPence >= limitPence ? 'over' : spentPence === 0 ? 'done' : spentPence >= limitPence * 0.8 ? 'close' : 'on';
    habits.push({
      id: preset.id,
      label: preset.label,
      rule: preset.description,
      spentPence,
      limitPence,
      remainingPence: limitPence - spentPence,
      state,
      advice: adviceFor(preset.label, spentPence, limitPence),
      view: 'reports',
    });
  }

  const prefix = `${year}-${String(month).padStart(2, '0')}`;
  const emergencyNames = new Set([
    ...ds.accounts.filter((account) => EMERGENCY.test(account.name)).map((account) => account.name),
    ...(ds.savings ?? []).filter((account) => EMERGENCY.test(account.name)).map((account) => account.name),
  ]);
  if (emergencyNames.size > 0) {
    const withdrawalsPence = (ds.transactions ?? [])
      .filter((tx) => tx.type === 'Income' && emergencyNames.has(String(tx.account)) && tx.date.startsWith(prefix))
      .reduce((sum, tx) => sum + tx.amountPence, 0);
    habits.push({
      id: 'savings',
      label: 'Savings kept',
      rule: 'Money taken back out of the emergency fund',
      spentPence: withdrawalsPence,
      limitPence: 0,
      remainingPence: -withdrawalsPence,
      state: withdrawalsPence > 0 ? 'over' : 'done',
      advice: withdrawalsPence > 0
        ? `${money(withdrawalsPence)} came back out. Put it back before you spend it.`
        : 'Nothing came back out of the emergency fund this month.',
      view: 'savings',
    });
  }

  return habits;
}

function planActions(pots: PlanPot[], habits: PlanHabit[], capCount: number): PlanAction[] {
  const actions: PlanAction[] = [];
  for (const habit of habits.filter((entry) => entry.state === 'over')) {
    actions.push({
      id: `stop-${habit.id}`,
      title: habit.id === 'savings' ? 'Put the savings back' : `Stop ${habit.label.toLowerCase()} spending`,
      detail: habit.advice,
      view: habit.view,
    });
  }
  for (const habit of habits.filter((entry) => entry.state === 'close')) {
    actions.push({
      id: `slow-${habit.id}`,
      title: `Slow down on ${habit.label.toLowerCase()}`,
      detail: habit.advice,
      view: habit.view,
    });
  }
  for (const entry of pots.filter((item) => !item.done)) {
    actions.push({
      id: `pot-${entry.id}`,
      title: entry.monthlyPence > 0 ? `Move ${money(entry.monthlyPence)} to ${entry.name}` : `Top up ${entry.name}`,
      detail: `${money(entry.balancePence)} of ${money(entry.targetPence)}; ${money(entry.remainingPence)} to go.`,
      view: 'savings',
    });
  }
  if (capCount === 0) {
    actions.push({
      id: 'set-caps',
      title: 'Set your five caps',
      detail: 'Reports → Monthly caps. Press Use plan figures, then the plan marks itself off each month.',
      view: 'reports',
    });
  }
  return actions;
}

/** The whole plan for one month, ready to show. */
export function savingsPlan(ds: Dataset, engine: Engine, year: number, month: number, today = ds.settings.asOfDate): SavingsPlan {
  const pots = planPots(ds, engine, today);
  const habits = planHabits(ds, year, month);
  const prefix = `${year}-${String(month).padStart(2, '0')}`;
  const emergencyNames = new Set([
    ...ds.accounts.filter((account) => EMERGENCY.test(account.name)).map((account) => account.name),
    ...(ds.savings ?? []).filter((account) => EMERGENCY.test(account.name)).map((account) => account.name),
  ]);
  const setAsidePence = (ds.transactions ?? [])
    .filter((tx) => tx.type === 'Expense' && emergencyNames.has(String(tx.account)) && tx.date.startsWith(prefix) && tx.budgetTreatment !== 'Transfer')
    .reduce((sum, tx) => sum + tx.amountPence, 0);

  return {
    pots,
    habits,
    actions: planActions(pots, habits, savedCaps(ds).length),
    doneHabits: habits.filter((habit) => habit.state === 'done').length,
    totalHabits: habits.length,
    setAsidePence,
    month: prefix,
  };
}

/** One question for the AI assistant, written from the live plan. */
export function planQuestion(plan: SavingsPlan): string {
  const pots = plan.pots
    .map((entry) => `${entry.name}: ${money(entry.balancePence)} of ${money(entry.targetPence)} (${Math.round(entry.progress * 100)}%)`)
    .join('; ');
  const habits = plan.habits
    .map((entry) => `${entry.label}: spent ${money(entry.spentPence)} of a ${money(entry.limitPence)} cap, ${entry.state}`)
    .join('; ');
  return [
    'Here is my savings plan for this month.',
    pots ? `Pots: ${pots}.` : '',
    habits ? `Caps: ${habits}.` : '',
    plan.actions.length ? `Actions the app suggests: ${plan.actions.map((entry) => entry.title).join('; ')}.` : '',
    'Tell me the one change that saves the most money this month. Keep it to three short steps, in plain English, with the amounts from my budget.',
  ].filter(Boolean).join(' ');
}
