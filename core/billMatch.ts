/**
 * Match a bank debit description to a scheduled bill.
 *
 * Bank descriptions rarely repeat the bill's label exactly: "Pure Gym" for
 * PureGym, "Park Christmas Savings Club" for Park Xmas, "Metlife Europe Dac"
 * for Reassure Metlife, or the council's name for Rent. The engine and the
 * import checker both use this matcher so a real payment settles the scheduled
 * bill once instead of being counted again from the plan.
 */
import type { Bill, Dataset } from './engine.ts';

const words = (value: unknown) => String(value ?? '')
  .toLowerCase()
  .split(/[^a-z0-9]+/)
  .filter(Boolean)
  .map((word) => (word === 'xmas' ? 'christmas' : word));

/** Words too common to identify a bill on their own. */
const GENERIC_BILL_WORDS = new Set([
  'council', 'tax', 'rent', 'bill', 'bills', 'payment', 'payments', 'savings',
  'park', 'christmas', 'media', 'energy', 'water', 'mobile', 'phone', 'gym',
  'pure', 'cremation', 'insurance', 'assurance', 'group', 'club', 'account',
  'direct', 'debit', 'limited', 'ltd', 'the', 'and',
]);

export const BILL_SHEET_PROVIDER_KEYS: Record<string, string> = {
  Rent: 'rent',
  Water: 'water',
  Ovo: 'ovo',
  'Park Xmas': 'parkXmas',
  'Pure Cremation': 'pureCremation',
  'Council Tax': 'councilTax',
  O2: 'o2',
  Virgin: 'virgin',
};

/** Well-known names the bank uses for a bill that differ from its label. */
const KNOWN_ALIASES: Record<string, string[]> = {
  rent: ['Swindon Borough Council'],
  'reassure metlife': ['Metlife'],
};

/**
 * True when the bill name (or alias) appears as whole words in the bank
 * description. Spacing is free, so "PURE GYM" and "PUREGYM" both match PureGym.
 * A multi-word bill name also matches when one distinctive word (for example
 * Metlife in Reassure Metlife) appears in the description.
 */
export function billNameMatches(description: string, billName: string): boolean {
  const descriptionWords = words(description);
  const nameWords = words(billName);
  if (descriptionWords.length === 0 || nameWords.length === 0) return false;
  const padded = ` ${descriptionWords.join(' ')} `;
  if (padded.includes(` ${nameWords.join(' ')} `)) return true;
  const compact = nameWords.join('');
  if (compact.length >= 4) {
    for (let start = 0; start < descriptionWords.length; start += 1) {
      let joined = '';
      for (let end = start; end < descriptionWords.length && joined.length < compact.length; end += 1) {
        joined += descriptionWords[end];
        if (joined === compact) return true;
        if (!compact.startsWith(joined)) break;
      }
    }
  }
  if (nameWords.length > 1) {
    for (const word of nameWords) {
      if (word.length >= 5 && !GENERIC_BILL_WORDS.has(word) && descriptionWords.includes(word)) return true;
    }
  }
  return false;
}

/** The provider key for a bill's linked sheet, honouring configured sheets. */
export function billSheetProviderKey(ds: Dataset, sheet: string | undefined | null): string {
  const name = String(sheet ?? '').trim();
  if (!name) return '';
  return ds.settings?.billSheets?.find((entry) => entry.name === name)?.providerKey
    ?? BILL_SHEET_PROVIDER_KEYS[name]
    ?? '';
}

/** Extra names a bank uses for this bill: known providers and provider details. */
export function billAliases(ds: Dataset, bill: Pick<Bill, 'name' | 'linkedSheet'>): string[] {
  const aliases: string[] = [];
  const key = billSheetProviderKey(ds, bill.linkedSheet);
  const provider = key ? (ds.providers as Record<string, any> | undefined)?.[key] : undefined;
  for (const lookup of [key.toLowerCase(), bill.name.trim().toLowerCase()]) {
    for (const alias of KNOWN_ALIASES[lookup] ?? []) aliases.push(alias);
  }
  if (provider && typeof provider === 'object') {
    for (const field of ['displayName', 'accountName', 'providerName', 'name']) {
      const value = provider[field];
      if (typeof value === 'string' && value.trim()) aliases.push(value.trim());
    }
  }
  return aliases;
}

/** True when a bank description names this bill, directly or by an alias. */
export function billPaymentMatches(ds: Dataset, bill: Pick<Bill, 'name' | 'linkedSheet'>, description: string): boolean {
  if (billNameMatches(description, bill.name)) return true;
  return billAliases(ds, bill).some((alias) => billNameMatches(description, alias));
}
