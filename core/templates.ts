/**
 * Budget templates (R12).
 *
 * A template is structure only: accounts, bills, categories, savings and debts
 * with example amounts and zero balances. It never seeds transactions, never
 * creates provider ledgers (those carry statements and running balances), and
 * refuses to run over a budget that already has money recorded.
 */
import type { Dataset } from './engine.ts';

export type TemplateId = 'ukHousehold' | 'single' | 'benefits' | 'mortgage';

export interface TemplateBill {
  name: string;
  amountPence: number;
  dueDay: number;
  paymentMethod: string;
}

export interface BudgetTemplate {
  id: TemplateId;
  name: string;
  description: string;
  bestFor: string;
  accounts: { name: string; targetPence?: number }[];
  people: { shortName: string; fullName: string }[];
  cards: { name: string; limitPence: number }[];
  bills: TemplateBill[];
  savings: { name: string; type: string; targetPence: number; monthlyContributionPence: number }[];
  debts: { name: string; agreementType: string; monthlyPaymentPence: number; annualRatePct?: number }[];
  categories: string[];
}

const DIRECT_DEBIT = 'Direct Debit';
const STANDING_ORDER = 'Standing Order';

export const BUDGET_TEMPLATES: BudgetTemplate[] = [
  {
    id: 'ukHousehold',
    name: 'UK household',
    description: 'Two earners, a joint account, a credit card and the usual household bills.',
    bestFor: 'A couple running one home budget with shared bills.',
    accounts: [
      { name: 'Current account', targetPence: 100_000 },
      { name: 'Joint account' },
    ],
    people: [],
    cards: [{ name: 'Credit card', limitPence: 200_000 }],
    bills: [
      { name: 'Rent', amountPence: 95_000, dueDay: 1, paymentMethod: STANDING_ORDER },
      { name: 'Council Tax', amountPence: 14_500, dueDay: 5, paymentMethod: DIRECT_DEBIT },
      { name: 'Water', amountPence: 4_200, dueDay: 8, paymentMethod: DIRECT_DEBIT },
      { name: 'Energy', amountPence: 12_000, dueDay: 12, paymentMethod: DIRECT_DEBIT },
      { name: 'Broadband', amountPence: 3_200, dueDay: 15, paymentMethod: DIRECT_DEBIT },
      { name: 'Mobile phones', amountPence: 3_600, dueDay: 20, paymentMethod: DIRECT_DEBIT },
      { name: 'TV Licence', amountPence: 1_325, dueDay: 25, paymentMethod: DIRECT_DEBIT },
      { name: 'Contents insurance', amountPence: 1_200, dueDay: 28, paymentMethod: DIRECT_DEBIT },
    ],
    savings: [
      { name: 'Emergency fund', type: 'Easy access savings', targetPence: 300_000, monthlyContributionPence: 10_000 },
    ],
    debts: [],
    categories: ['Bills', 'Housing', 'Food', 'Transport', 'Shopping', 'Family', 'Savings', 'Entertainment', 'Income', 'Other'],
  },
  {
    id: 'single',
    name: 'Single person',
    description: 'One account, the essential bills and a small monthly saving.',
    bestFor: 'A single-person household starting from scratch.',
    accounts: [{ name: 'Current account', targetPence: 50_000 }],
    people: [],
    cards: [{ name: 'Credit card', limitPence: 100_000 }],
    bills: [
      { name: 'Rent', amountPence: 65_000, dueDay: 1, paymentMethod: STANDING_ORDER },
      { name: 'Council Tax', amountPence: 9_500, dueDay: 5, paymentMethod: DIRECT_DEBIT },
      { name: 'Water', amountPence: 2_800, dueDay: 8, paymentMethod: DIRECT_DEBIT },
      { name: 'Energy', amountPence: 7_500, dueDay: 12, paymentMethod: DIRECT_DEBIT },
      { name: 'Broadband', amountPence: 2_800, dueDay: 15, paymentMethod: DIRECT_DEBIT },
      { name: 'Mobile phone', amountPence: 1_200, dueDay: 20, paymentMethod: DIRECT_DEBIT },
      { name: 'TV Licence', amountPence: 1_325, dueDay: 25, paymentMethod: DIRECT_DEBIT },
    ],
    savings: [
      { name: 'Rainy day fund', type: 'Easy access savings', targetPence: 100_000, monthlyContributionPence: 5_000 },
    ],
    debts: [
      { name: 'Credit card balance', agreementType: 'Credit card', monthlyPaymentPence: 5_000, annualRatePct: 22.9 },
    ],
    categories: ['Bills', 'Housing', 'Food', 'Transport', 'Shopping', 'Health', 'Savings', 'Entertainment', 'Income', 'Other'],
  },
  {
    id: 'benefits',
    name: 'Benefits household',
    description: 'A lower-rent household with the bills usually covered by PIP or Universal Credit.',
    bestFor: 'A budget where PIP or Universal Credit is the main income.',
    accounts: [{ name: 'Current account', targetPence: 30_000 }],
    people: [],
    cards: [],
    bills: [
      { name: 'Rent', amountPence: 52_000, dueDay: 1, paymentMethod: STANDING_ORDER },
      { name: 'Council Tax', amountPence: 6_000, dueDay: 5, paymentMethod: DIRECT_DEBIT },
      { name: 'Water', amountPence: 3_200, dueDay: 8, paymentMethod: DIRECT_DEBIT },
      { name: 'Energy', amountPence: 9_500, dueDay: 12, paymentMethod: DIRECT_DEBIT },
      { name: 'Broadband', amountPence: 2_500, dueDay: 15, paymentMethod: DIRECT_DEBIT },
      { name: 'Mobile phone', amountPence: 1_500, dueDay: 20, paymentMethod: DIRECT_DEBIT },
    ],
    savings: [],
    debts: [],
    categories: ['Bills', 'Housing', 'Food', 'Transport', 'Health', 'Family', 'Income', 'Other'],
  },
  {
    id: 'mortgage',
    name: 'Mortgage household',
    description: 'A homeowner with a mortgage, the usual household bills and a small monthly saving.',
    bestFor: 'A homeowner starting from scratch.',
    accounts: [{ name: 'Current account', targetPence: 100_000 }],
    people: [],
    cards: [],
    bills: [
      { name: 'Mortgage', amountPence: 85_000, dueDay: 1, paymentMethod: DIRECT_DEBIT },
      { name: 'Council Tax', amountPence: 15_500, dueDay: 5, paymentMethod: DIRECT_DEBIT },
      { name: 'Water', amountPence: 4_200, dueDay: 8, paymentMethod: DIRECT_DEBIT },
      { name: 'Energy', amountPence: 12_000, dueDay: 12, paymentMethod: DIRECT_DEBIT },
      { name: 'Broadband', amountPence: 3_200, dueDay: 15, paymentMethod: DIRECT_DEBIT },
      { name: 'Mobile phones', amountPence: 3_600, dueDay: 20, paymentMethod: DIRECT_DEBIT },
      { name: 'TV Licence', amountPence: 1_325, dueDay: 25, paymentMethod: DIRECT_DEBIT },
      { name: 'Buildings & contents insurance', amountPence: 2_200, dueDay: 28, paymentMethod: DIRECT_DEBIT },
    ],
    savings: [
      { name: 'Emergency fund', type: 'Easy access savings', targetPence: 300_000, monthlyContributionPence: 10_000 },
    ],
    debts: [],
    categories: ['Bills', 'Housing', 'Food', 'Transport', 'Shopping', 'Family', 'Savings', 'Entertainment', 'Income', 'Other', 'Repairs'],
  },
];

export function findTemplate(id: string): BudgetTemplate | undefined {
  return BUDGET_TEMPLATES.find((template) => template.id === id);
}

/**
 * A template may only start an empty budget. Anything with money recorded is
 * refused rather than overwritten, which is the plan's acceptance rule.
 */
export function templateProblem(ds: Dataset): string | null {
  if (ds.transactions.length > 0) {
    return 'This budget already has transactions. Use a template only on a new, empty budget.';
  }
  if (ds.bills.length > 0) {
    return 'This budget already has bills. Use a template only on a new, empty budget.';
  }
  if ((ds.debts ?? []).length > 0 || (ds.savings ?? []).length > 0) {
    return 'This budget already has savings or debts. Use a template only on a new, empty budget.';
  }
  return null;
}

export interface TemplateOptions {
  year: number;
  asOf: string;
  anchor: string;
  currency?: string;
}

export type StarterHousing = 'rent' | 'mortgage' | 'own';
export type StarterBenefitType = 'pip' | 'uc';

export type StarterBillId =
  | 'councilTax' | 'gas' | 'electric' | 'water' | 'broadband' | 'mobile' | 'landline'
  | 'tvLicence' | 'streaming' | 'homeInsurance' | 'carInsurance' | 'petInsurance'
  | 'lifeInsurance' | 'boilerCover';

export interface StarterBillOption {
  id: StarterBillId;
  name: string;
  /** Name used for a mortgaged or owned home instead of `name`. */
  ownerName?: string;
  hint: string;
  dueDay: number;
  standardPence: number;
  benefitsPence: number;
  ownerStandardPence?: number;
  maxCount?: number;
  defaultIncluded: boolean;
}

/** Common UK household monthly bills offered in first-run setup. */
export const STARTER_BILLS: StarterBillOption[] = [
  { id: 'councilTax', name: 'Council Tax', hint: 'Your council tax band payment', dueDay: 5, standardPence: 14_500, benefitsPence: 6_000, defaultIncluded: true },
  { id: 'gas', name: 'Gas', hint: 'Gas or combined energy', dueDay: 12, standardPence: 6_000, benefitsPence: 4_750, defaultIncluded: true },
  { id: 'electric', name: 'Electricity', hint: 'Electricity or combined energy', dueDay: 12, standardPence: 6_000, benefitsPence: 4_750, defaultIncluded: true },
  { id: 'water', name: 'Water', hint: 'Water and sewerage', dueDay: 8, standardPence: 4_200, benefitsPence: 3_200, defaultIncluded: true },
  { id: 'broadband', name: 'Broadband', hint: 'Home internet', dueDay: 15, standardPence: 3_200, benefitsPence: 2_500, defaultIncluded: true },
  { id: 'mobile', name: 'Mobile phone', hint: 'Each phone contract or SIM', dueDay: 20, standardPence: 1_800, benefitsPence: 1_500, defaultIncluded: true, maxCount: 8 },
  { id: 'landline', name: 'Landline', hint: 'Home phone', dueDay: 20, standardPence: 1_500, benefitsPence: 1_500, defaultIncluded: false },
  { id: 'tvLicence', name: 'TV Licence', hint: 'One per household', dueDay: 25, standardPence: 1_325, benefitsPence: 1_325, defaultIncluded: true, maxCount: 1 },
  { id: 'streaming', name: 'TV streaming', hint: 'Netflix, Prime or similar', dueDay: 20, standardPence: 1_500, benefitsPence: 1_200, defaultIncluded: false },
  { id: 'homeInsurance', name: 'Contents insurance', ownerName: 'Buildings & contents insurance', hint: 'Home insurance', dueDay: 28, standardPence: 1_200, benefitsPence: 1_200, ownerStandardPence: 2_200, defaultIncluded: true },
  { id: 'carInsurance', name: 'Car insurance', hint: 'Each car', dueDay: 28, standardPence: 3_500, benefitsPence: 3_500, defaultIncluded: false, maxCount: 6 },
  { id: 'petInsurance', name: 'Pet insurance', hint: 'Each pet', dueDay: 28, standardPence: 2_000, benefitsPence: 2_000, defaultIncluded: false, maxCount: 6 },
  { id: 'lifeInsurance', name: 'Life insurance', hint: 'Life or income protection', dueDay: 28, standardPence: 2_500, benefitsPence: 2_500, defaultIncluded: false },
  { id: 'boilerCover', name: 'Boiler & home emergency cover', hint: 'Boiler, heating or drainage cover', dueDay: 28, standardPence: 2_500, benefitsPence: 2_500, defaultIncluded: false },
];

export interface StarterBillAnswer {
  /** 0 means the user does not pay this bill. */
  count: number;
  /** Monthly amount for each item in pence; missing uses the example amount. */
  amountPence?: number;
}

/**
 * Add the starter bank accounts and make sure the primary account always names
 * a real account, even when the user renames the default first one.
 */
export function applyStarterAccounts(ds: Dataset, rows: { name: string; openingPence: number }[]): void {
  for (const row of rows) {
    ds.accounts.push({
      name: row.name,
      targetPence: 0,
      openingPence: row.openingPence,
      sortOrder: ds.accounts.length + 1,
      active: true,
    });
  }
  if (!ds.accounts.some((account) => account.name === ds.settings.primaryAccount)) {
    ds.settings.primaryAccount = rows[0]?.name ?? ds.accounts[0]?.name ?? '';
  }
}

export interface StarterAnswers {
  housing: StarterHousing;
  benefits: boolean;
  benefitTypes?: StarterBenefitType[];
  /** Monthly rent or mortgage in pence; missing uses the example amount. */
  housingCostPence?: number;
  /** Regular monthly take-home pay in pence. */
  incomePence?: number;
  incomePayDay?: number;
  /** How many bank accounts to show on the account step. */
  accountCount?: number;
  /** Selected common bills with counts and monthly amounts. Missing keeps the template bill list. */
  bills?: Partial<Record<StarterBillId, StarterBillAnswer>>;
}

export interface StarterBudgetOptions extends TemplateOptions {
  /** The main account added in the setup wizard; null leaves accounts empty until the account step. */
  account?: { name: string; openingPence: number } | null;
}

const hasRows = (value: unknown): boolean => Array.isArray(value) && value.length > 0;
const hasKeys = (value: unknown): boolean => Boolean(
  value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value as Record<string, unknown>).length > 0,
);

/**
 * True when the budget holds anything a template rebuild must not overwrite:
 * real accounts, transactions, cards, people, provider ledgers, locks, holidays
 * or other recorded data. Template bills and savings examples are not included,
 * so changing the two starter answers before an account is added stays safe.
 */
export function starterBuildBlocked(ds: Dataset): boolean {
  return ds.accounts.length > 0 || ds.transactions.length > 0 || ds.people.length > 0 || ds.cards.length > 0
    || hasRows(ds.billChanges) || hasRows(ds.importBatches) || hasRows(ds.importRules) || hasRows(ds.csvProfiles)
    || hasRows(ds.debts) || hasRows(ds.assets) || hasRows(ds.spendingCaps) || hasRows(ds.recurringDismissed)
    || hasRows(ds.incomeSchedules?.pip) || hasRows(ds.incomeSchedules?.uc)
    || hasKeys(ds.providers) || hasKeys(ds.monthLocks) || hasKeys(ds.holidays)
    || hasRows(ds.changelog) || hasRows(ds.audit) || (ds.reference !== undefined && ds.reference !== null);
}

/** True only for a blank budget, so first-run never opens over existing records. */
export function isPristineBudget(ds: Dataset): boolean {
  return !starterBuildBlocked(ds) && !hasRows(ds.bills) && !hasRows(ds.savings) && !hasRows(ds.categories)
    && !hasKeys(ds.categoryTargets) && !hasRows(ds.expiries) && !hasRows(ds.settings.billSheets)
    && !hasRows(ds.guides?.monthEnd) && !hasRows(ds.guides?.newYear);
}

/**
 * A new starter budget is dated today: the balance the owner enters is their
 * balance now, not the stale date of the blank seed or a previous session.
 */
export function starterBudgetOptions(current: Dataset, today: string, currency?: string): TemplateOptions {
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(today)
    && new Date(`${today}T00:00:00Z`).toISOString().slice(0, 10) === today;
  const date = valid ? today : current.settings.asOfDate;
  return {
    year: Number(date.slice(0, 4)) || current.settings.targetYear,
    asOf: date,
    anchor: date,
    currency: currency || current.settings.currency || '£',
  };
}

/** Bill amounts used for a benefits household, including a mortgaged home. */
const BENEFITS_BILL_AMOUNTS: Record<string, number> = {
  Mortgage: 65_000,
  'Council Tax': 6_000,
  Water: 3_200,
  Energy: 9_500,
  Broadband: 2_500,
  'Mobile phone': 1_500,
  'Mobile phones': 1_500,
  'TV Licence': 1_325,
  'Buildings & contents insurance': 1_200,
};

/** Which starter template matches the two first-run answers. */
export function starterTemplateId(answers: StarterAnswers): TemplateId {
  if (answers.housing === 'rent') return answers.benefits ? 'benefits' : 'ukHousehold';
  return 'mortgage';
}

/** Example monthly rent or mortgage for the chosen home answer. */
export function starterHousingExample(answers: Pick<StarterAnswers, 'housing' | 'benefits'>): number {
  if (answers.housing === 'mortgage') return answers.benefits ? 65_000 : 85_000;
  return answers.benefits ? 52_000 : 95_000;
}

/** Bill name for the chosen home answer (home insurance differs for renters and owners). */
export function starterBillName(option: StarterBillOption, housing: StarterHousing): string {
  return housing !== 'rent' && option.ownerName ? option.ownerName : option.name;
}

/** Example monthly amount for one item of a common bill. */
export function starterBillAmount(option: StarterBillOption, answers: Pick<StarterAnswers, 'housing' | 'benefits'>): number {
  if (answers.benefits) return option.benefitsPence;
  if (answers.housing !== 'rent' && option.ownerStandardPence !== undefined) return option.ownerStandardPence;
  return option.standardPence;
}

/** Default tick and count for a common bill. Benefits households start without TV Licence and home insurance. */
export function starterBillDefaults(
  answers: Pick<StarterAnswers, 'housing' | 'benefits'>,
): Record<StarterBillId, { included: boolean; count: number; amountPence: number }> {
  const out = {} as Record<StarterBillId, { included: boolean; count: number; amountPence: number }>;
  for (const option of STARTER_BILLS) {
    const offForBenefits = answers.benefits && (option.id === 'tvLicence' || option.id === 'homeInsurance');
    out[option.id] = {
      included: option.defaultIncluded && !offForBenefits,
      count: 1,
      amountPence: starterBillAmount(option, answers),
    };
  }
  return out;
}

/** Build the selected common bills, with one row per item when the count is above one. */
function buildStarterBills(answers: StarterAnswers): TemplateBill[] {
  const rows: TemplateBill[] = [];
  if (answers.housing !== 'own') {
    const cost = Number(answers.housingCostPence);
    const amountPence = Number.isFinite(cost) && cost > 0 ? Math.round(cost) : starterHousingExample(answers);
    rows.push({
      name: answers.housing === 'rent' ? 'Rent' : 'Mortgage',
      amountPence,
      dueDay: 1,
      paymentMethod: answers.housing === 'rent' ? STANDING_ORDER : DIRECT_DEBIT,
    });
  }
  for (const option of STARTER_BILLS) {
    const choice = answers.bills?.[option.id];
    if (!choice) continue;
    const max = Math.max(1, option.maxCount ?? 10);
    const count = Math.max(0, Math.min(max, Math.trunc(Number(choice.count) || 0)));
    if (count <= 0) continue;
    const entered = Number(choice.amountPence);
    const each = Number.isFinite(entered) && entered > 0 ? Math.round(entered) : starterBillAmount(option, answers);
    const base = starterBillName(option, answers.housing);
    for (let index = 1; index <= count; index += 1) {
      rows.push({
        name: count === 1 ? base : `${base} ${index}`,
        amountPence: each,
        dueDay: option.dueDay,
        paymentMethod: DIRECT_DEBIT,
      });
    }
  }
  return rows;
}

function fullBillRows(rows: TemplateBill[]): Dataset['bills'] {
  return rows.map((bill, index) => ({
    name: bill.name,
    amountPence: bill.amountPence,
    dueDay: bill.dueDay,
    linkedSheet: '',
    frequency: 'Monthly',
    latestBalancePence: 0,
    latestPaymentPence: 0,
    sortOrder: index + 1,
    active: true,
    effectiveFrom: '',
    paymentMethod: bill.paymentMethod,
    baseAmountPence: bill.amountPence,
    baseDueDay: bill.dueDay,
  }));
}

/**
 * Build the first-run budget from the answers: home, income, benefits, common
 * bills with counts and amounts, plus the template structure. The result stays
 * structure only: no transactions or provider ledgers. A benefits household
 * gets the lower bill examples, no assumed card, debt or savings, and the wider
 * categories.
 */
export function buildStarterBudget(current: Dataset, answers: StarterAnswers, options: StarterBudgetOptions): Dataset | null {
  const built = applyTemplate(current, starterTemplateId(answers), options);
  if (!built) return null;

  let bills = built.bills;
  if (answers.bills !== undefined) {
    bills = fullBillRows(buildStarterBills(answers));
  } else {
    if (answers.housing === 'own') bills = bills.filter((bill) => bill.name !== 'Mortgage');
    const cost = Number(answers.housingCostPence);
    if (answers.housing !== 'own' && Number.isFinite(cost) && cost > 0) {
      const housingName = answers.housing === 'rent' ? 'Rent' : 'Mortgage';
      bills = bills.map((bill) => (
        bill.name === housingName ? { ...bill, amountPence: Math.round(cost), baseAmountPence: Math.round(cost) } : bill
      ));
    }
    if (answers.benefits) {
      bills = bills.map((bill) => {
        const amountPence = BENEFITS_BILL_AMOUNTS[bill.name] ?? bill.amountPence;
        return { ...bill, amountPence, baseAmountPence: amountPence };
      });
    }
  }

  const incomePence = Number(answers.incomePence);
  const incomeSources = Number.isFinite(incomePence) && incomePence > 0
    ? [{
      id: 'income_starter_1',
      name: 'Take-home pay',
      amountPence: Math.round(incomePence),
      payDay: Math.min(31, Math.max(1, Math.trunc(Number(answers.incomePayDay) || 1))),
      active: true,
    }]
    : [];

  const mainName = options.account?.name?.trim() || built.settings.primaryAccount || built.accounts[0]?.name || 'Current account';
  const openingPence = Number.isFinite(options.account?.openingPence)
    ? Math.round(options.account?.openingPence ?? 0)
    : 0;
  const benefitsCategories = findTemplate('benefits')?.categories ?? [];

  return {
    ...built,
    // With no account yet, leave the main account blank so the first account
    // the user adds (even with a different name) becomes primary.
    settings: { ...built.settings, primaryAccount: options.account ? mainName : '' },
    accounts: options.account
      ? [{ name: mainName, targetPence: 0, openingPence, sortOrder: 1, active: true }]
      : [],
    cards: [],
    debts: [],
    bills: bills.map((bill, index) => ({
      ...bill,
      sortOrder: index + 1,
      linkedSheet: '',
      account: '',
    })),
    incomeSources,
    savings: answers.benefits ? [] : (built.savings ?? []),
    categories: answers.benefits
      ? [...new Set([...(built.categories ?? []), ...benefitsCategories])]
      : built.categories,
  };
}

/** Build the template's dataset over the current one, keeping guides and preferences. */
export function applyTemplate(current: Dataset, id: string, options: TemplateOptions): Dataset | null {
  const template = findTemplate(id);
  if (!template) return null;
  const previousMonth = Number(options.asOf.slice(5, 7)) === 1
    ? `${Number(options.asOf.slice(0, 4)) - 1}-12-01`
    : `${options.asOf.slice(0, 4)}-${String(Number(options.asOf.slice(5, 7)) - 1).padStart(2, '0')}-01`;
  const lockCutoff = Number(options.asOf.slice(8, 10)) < 3 ? previousMonth : `${options.asOf.slice(0, 7)}-01`;

  return {
    ...current,
    settings: {
      ...current.settings,
      targetYear: options.year,
      startMonth: 1,
      monthsInYear: 12,
      asOfDate: options.asOf,
      lockCutoff,
      anchorDate: options.anchor || options.asOf,
      primaryAccount: template.accounts[0].name,
      currency: options.currency || current.settings.currency || '£',
      billSheets: undefined,
    },
    accounts: template.accounts.map((account, index) => ({
      name: account.name,
      targetPence: account.targetPence ?? 0,
      openingPence: 0,
      sortOrder: index + 1,
      active: true,
    })),
    people: template.people.map((person, index) => ({
      shortName: person.shortName,
      fullName: person.fullName,
      openingPence: 0,
      sortOrder: index + 1,
      active: true,
    })),
    cards: template.cards.map((card, index) => ({
      name: card.name,
      limitPence: card.limitPence,
      openingPence: 0,
      sortOrder: index + 1,
      active: true,
    })),
    bills: template.bills.map((bill, index) => ({
      name: bill.name,
      amountPence: bill.amountPence,
      dueDay: bill.dueDay,
      linkedSheet: '',
      frequency: 'Monthly',
      latestBalancePence: 0,
      latestPaymentPence: 0,
      sortOrder: index + 1,
      active: true,
      effectiveFrom: '',
      paymentMethod: bill.paymentMethod,
      baseAmountPence: bill.amountPence,
      baseDueDay: bill.dueDay,
    })),
    billChanges: [],
    incomeSchedules: { pip: [], uc: [] },
    incomeSources: [],
    transactions: [],
    providers: {},
    savings: template.savings.map((account, index) => ({
      id: `savings_template_${index + 1}`,
      name: account.name,
      provider: '',
      type: account.type,
      balancePence: 0,
      targetPence: account.targetPence,
      monthlyContributionPence: account.monthlyContributionPence,
      contributionDay: 1,
      interestRatePct: 0,
      notes: 'Template starting point — add the current balance.',
      active: true,
    })),
    debts: template.debts.map((debt, index) => ({
      id: `debt_template_${index + 1}`,
      name: debt.name,
      creditor: '',
      agreementType: debt.agreementType,
      agreementRef: '',
      balancePence: 0,
      monthlyPaymentPence: debt.monthlyPaymentPence,
      dueDay: 1,
      interestRatePct: debt.annualRatePct ?? 0,
      startDate: '',
      notes: 'Template starting point — add the amount still owed.',
      active: true,
    })),
    assets: [],
    importRules: [],
    importBatches: [],
    csvProfiles: [],
    recurringDismissed: [],
    categories: template.categories,
    holidays: {},
    changelog: [],
    audit: [],
    monthLocks: {},
    reference: undefined,
  };
}
