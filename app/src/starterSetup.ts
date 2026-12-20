/**
 * Device-local progress for the first-run starter wizard.
 *
 * This holds answers and the current step only while setup is unfinished. It
 * is not budget data, so it never enters the document, sync, backups or the
 * changelog. Finishing the wizard removes it.
 */
import {
  STARTER_BILLS,
  type StarterBenefitType, type StarterBillId, type StarterHousing,
} from '../../core/templates.ts';

export type StarterStep = 'questions' | 'account' | 'bills' | 'result';

export interface StarterBillDraft {
  included: boolean;
  count: number;
  /** Monthly amount for each item in pounds, as typed. */
  amount: string;
}

export interface StarterDraft {
  step: StarterStep;
  housing: StarterHousing;
  benefits: boolean;
  benefitTypes?: StarterBenefitType[];
  /** Monthly rent or mortgage in pounds, as typed. */
  housingCost?: string;
  /** Monthly take-home pay in pounds, as typed. */
  income?: string;
  payDay?: string;
  accountCount?: number;
  bills?: Partial<Record<StarterBillId, StarterBillDraft>>;
  /** True while the Import screen is open as part of setup. */
  importing?: boolean;
}

const KEY_PREFIX = 'financehub.starter-setup.v1:';
const STEPS: StarterStep[] = ['questions', 'account', 'bills', 'result'];
const HOUSING: StarterHousing[] = ['rent', 'mortgage', 'own'];
const BENEFITS: StarterBenefitType[] = ['pip', 'uc'];
const BILL_IDS = new Set<string>(STARTER_BILLS.map((option) => option.id));
const listeners = new Set<() => void>();

export const DEFAULT_STARTER_DRAFT: StarterDraft = { step: 'questions', housing: 'rent', benefits: false };

function notifyListeners(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      /* one broken listener must not stop setup saving */
    }
  }
}

/** Subscribe to draft writes and clears so the shell can update Setup visibility. */
export function subscribeStarterDraft(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const storage = (): Storage | null => {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
};

function keyFor(userId: string): string {
  return `${KEY_PREFIX}${userId || 'local'}`;
}

const text = (value: unknown, max = 40): string | undefined => (
  typeof value === 'string' && value.length <= max ? value : undefined
);

function readBills(value: unknown): Partial<Record<StarterBillId, StarterBillDraft>> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: Partial<Record<StarterBillId, StarterBillDraft>> = {};
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!BILL_IDS.has(id) || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    if (typeof entry.included !== 'boolean') continue;
    const count = Number(entry.count);
    const amount = text(entry.amount, 24);
    if (!Number.isFinite(count) || count < 0 || count > 20 || amount === undefined) continue;
    out[id as StarterBillId] = { included: entry.included, count: Math.trunc(count), amount };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function readStarterDraft(userId: string): StarterDraft | null {
  const store = storage();
  if (!store) return null;
  try {
    const parsed = JSON.parse(store.getItem(keyFor(userId)) ?? 'null') as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (!STEPS.includes(parsed.step as StarterStep)) return null;
    if (!HOUSING.includes(parsed.housing as StarterHousing)) return null;
    if (typeof parsed.benefits !== 'boolean') return null;

    const draft: StarterDraft = {
      step: parsed.step as StarterStep,
      housing: parsed.housing as StarterHousing,
      benefits: parsed.benefits,
    };
    if (Array.isArray(parsed.benefitTypes)) {
      draft.benefitTypes = [...new Set(parsed.benefitTypes.filter((entry): entry is StarterBenefitType => (
        typeof entry === 'string' && BENEFITS.includes(entry as StarterBenefitType)
      )))];
    }
    const housingCost = text(parsed.housingCost, 24);
    if (housingCost !== undefined) draft.housingCost = housingCost;
    const income = text(parsed.income, 24);
    if (income !== undefined) draft.income = income;
    const payDay = text(parsed.payDay, 4);
    if (payDay !== undefined) draft.payDay = payDay;
    const accountCount = Number(parsed.accountCount);
    if (Number.isInteger(accountCount) && accountCount >= 1 && accountCount <= 6) draft.accountCount = accountCount;
    const bills = readBills(parsed.bills);
    if (bills) draft.bills = bills;
    if (parsed.importing === true) draft.importing = true;
    return draft;
  } catch {
    return null;
  }
}

export function writeStarterDraft(userId: string, draft: StarterDraft): void {
  const store = storage();
  if (store) {
    try {
      store.setItem(keyFor(userId), JSON.stringify(draft));
    } catch {
      /* a blocked store still lets the wizard run on this screen */
    }
  }
  notifyListeners();
}

export function clearStarterDraft(userId: string): void {
  const store = storage();
  if (store) {
    try {
      store.removeItem(keyFor(userId));
    } catch {
      /* nothing to clear */
    }
  }
  notifyListeners();
}

/** True while a starter setup is in progress on this device. */
export function starterSetupActive(userId: string): boolean {
  return readStarterDraft(userId) !== null;
}
