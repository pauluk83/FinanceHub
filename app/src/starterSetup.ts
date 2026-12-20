/**
 * Device-local progress for the first-run starter wizard.
 *
 * This holds answers and the current step only while setup is unfinished. It
 * is not budget data, so it never enters the document, sync, backups or the
 * changelog. Finishing the wizard removes it.
 */
import type { StarterAnswers, StarterHousing } from '../../core/templates.ts';

export type StarterStep = 'questions' | 'account' | 'bills' | 'result';

export interface StarterDraft extends StarterAnswers {
  step: StarterStep;
  housing: StarterHousing;
  benefits: boolean;
  /** True while the Import screen is open as part of setup. */
  importing?: boolean;
}

const KEY_PREFIX = 'financehub.starter-setup.v1:';
const STEPS: StarterStep[] = ['questions', 'account', 'bills', 'result'];
const HOUSING: StarterHousing[] = ['rent', 'mortgage', 'own'];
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

export function readStarterDraft(userId: string): StarterDraft | null {
  const store = storage();
  if (!store) return null;
  try {
    const parsed = JSON.parse(store.getItem(keyFor(userId)) ?? 'null') as Partial<StarterDraft> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (!STEPS.includes(parsed.step as StarterStep)) return null;
    if (!HOUSING.includes(parsed.housing as StarterHousing)) return null;
    if (typeof parsed.benefits !== 'boolean') return null;
    return {
      step: parsed.step as StarterStep,
      housing: parsed.housing as StarterHousing,
      benefits: parsed.benefits,
      ...(parsed.importing === true ? { importing: true } : {}),
    };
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
