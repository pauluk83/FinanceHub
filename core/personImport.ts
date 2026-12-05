/**
 * Person rules for bank imports.
 *
 * A Starling line carries the counterparty and the payment reference in one
 * description ("Daniel Champion — Loan"). The owner already records those
 * payments against the person's account, so the transaction log is the
 * authority for the forms a name takes and for the category the person's rows
 * use. This module reads that evidence and builds review-only import rules for
 * one person:
 *
 * - a name rule that sends every name form to the person's account, and
 * - an optional category rule that also sets the category, but only when the
 *   bank line itself names that category ("— Loan"). A birthday present is
 *   therefore assigned to the person without being filed as a loan.
 *
 * The engine already counts a person's rows as cash that left Starling, so
 * routing the row is all that is needed for the Starling balance to fall. The
 * row is never posted twice: it is one row, on the person's account.
 */
import type { Dataset, Person, Tx } from './engine.ts';
import { STANDARD_CATEGORIES, normaliseCategory } from './categories.ts';
import { newRuleId, normaliseMerchant, rulePatternProblem, type ImportRule } from './importRules.ts';
import { describeMerchant } from './merchantNames.ts';

export interface PersonNameProfile {
  shortName: string;
  fullName: string;
  /** Every form of the name found in the log or the current pull. */
  aliases: string[];
  /** An anchored, escaped regex covering `aliases`, ready for an import rule. */
  pattern: string;
  /** The category the log already uses for this person, or ''. */
  category: string;
  /** True when rows still come out of Starling but are not tracked as owed. */
  visibilityOnly: boolean;
  /** Log rows whose comment carries one of the name forms. */
  evidenceRows: number;
  /** A few log comments the name forms were read from. */
  examples: string[];
  /** The enabled name rule that sends this person's names to their account. */
  rule: ImportRule | null;
  /** The separate rule that adds the category when the bank line names it. */
  categoryRule: ImportRule | null;
}

export interface PersonImportRules {
  /** Names only: the account, never a category on its own. */
  nameRule: ImportRule;
  /** Names plus the category word, or null when no category is wanted. */
  categoryRule: ImportRule | null;
}

/**
 * Common short forms. A log that says "Daniel Champion" should teach Dan's
 * rule that name, without accepting every word that merely starts with "Dan".
 */
const NICKNAMES: Record<string, string[]> = {
  dan: ['daniel', 'danny'],
  danny: ['dan', 'daniel'],
  daniel: ['dan', 'danny'],
  steve: ['stephen', 'steven'],
  stephen: ['steve', 'steven'],
  steven: ['steve', 'stephen'],
  sue: ['susan', 'suzy'],
  susan: ['sue', 'suzy'],
  kim: ['kimberley', 'kimberly'],
  lee: ['leigh'],
  russell: ['russ'],
  gerard: ['gerry'],
  callum: ['calum'],
  mum: ['mother'],
  mother: ['mum'],
  dad: ['father'],
  father: ['dad'],
};

/** Words that can follow a name in a bank line without being a surname. */
const NOT_A_SURNAME = new Set((
  'loan loans lent borrow borrowed repayment repayments payment payments '
  + 'rent bill bills birthday present gift money cash bank transfer transferred '
  + 'refund refunds correction credit debit card cards shopping shop food fuel petrol '
  + 'holiday holidays thanks thank from for and but the his her their he she they '
  + 'gave paid pay owes owed week weekly month monthly xmas christmas car house '
  + 'starling revolut monzo barclays nationwide natwest hsbc lloyds santander '
  + 'halifax zable capital one pub cafe restaurant takeaway tickets store voucher'
).split(' '));

const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'sir', 'madam']);

/** Words that make a loan line a loan, for the category rule. */
const LOAN_REFERENCE = ['loan', 'loans', 'lent', 'borrowed', 'repayment', 'repayments'];

function keyOf(value: string): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[’']s\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Keep a name readable: an all-caps or all-lower bank line becomes Title Case. */
function displayName(value: string): string {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (text === text.toUpperCase() || text === text.toLowerCase()) {
    return text
      .toLowerCase()
      .replace(/(^|['’\-])([a-z])/g, (_, separator: string, letter: string) => separator + letter.toUpperCase());
  }
  return text;
}

interface NameToken {
  text: string;
  key: string;
}

function nameTokens(value: string): NameToken[] {
  const words = String(value ?? '').match(/[A-Za-z][A-Za-z'’.\-]*/g) ?? [];
  return words
    .map((word) => ({ text: word.replace(/[.,]+$/, ''), key: keyOf(word) }))
    .filter((word) => word.key.length > 0 && !TITLES.has(word.key));
}

/** True when a bank line has a reference part after the counterparty. */
function hasReferenceSeparator(text: string): boolean {
  return /[\u2014\u2013]|\s[-/]\s|\|/.test(String(text ?? ''));
}

/** One readable form of a name, without bank punctuation or possessives. */
function cleanAlias(value: string): string {
  const text = String(value ?? '')
    .replace(/[’']s\b/gi, '')
    .replace(/[^A-Za-z'’.\- ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\-'’]+|[.\-'’]+$/g, '')
    .trim();
  if (text.length < 2 || text.length > 40) return '';
  if (text.split(' ').length > 4) return '';
  return /[A-Za-z]{2}/.test(text) ? text : '';
}

/** Accepts the comma-separated text from the UI, or an array already split. */
export function normalisePersonAliases(value: string | readonly string[]): string[] {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(',');
  const seen = new Set<string>();
  const aliases: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const alias = cleanAlias(item);
    if (!alias) continue;
    const key = alias.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    aliases.push(alias);
  }
  return aliases;
}

/** One whole-word alternation, longest first, so "Daniel" is tried before "Dan". */
export function personNamePattern(aliases: readonly string[]): string {
  const kept = normalisePersonAliases(aliases)
    .sort((left, right) => right.length - left.length || left.localeCompare(right));
  if (kept.length === 0) return '';
  return `\\b(?:${kept.map(escapeRegExp).join('|')})\\b`;
}

export function personNameRuleProblem(aliases: readonly string[]): string | null {
  if (normalisePersonAliases(aliases).length === 0) return 'Add at least one name form.';
  return rulePatternProblem(personNamePattern(aliases));
}

/** True when a bank description carries one of the name forms. */
export function matchesPersonName(aliases: readonly string[], description: string): boolean {
  const pattern = personNamePattern(aliases);
  if (!pattern || rulePatternProblem(pattern)) return false;
  try {
    return new RegExp(pattern, 'i').test(normaliseMerchant(description));
  } catch {
    return false;
  }
}

/**
 * A category that a bank line names outright. "Loan" is checked first because a
 * personal payment is most often lent money, and the reference is the only
 * category evidence a Starling pull can add before the row is in the log.
 */
export function categoryFromDescription(text: unknown): string {
  const value = String(text ?? '').toLowerCase();
  if (!value) return '';
  if (/\bloans?\b/.test(value)) return 'Loan';
  for (const category of STANDARD_CATEGORIES) {
    if (category === 'Loan' || category === 'Other') continue;
    if (new RegExp(`\\b${category.toLowerCase()}\\b`).test(value)) return category;
  }
  return '';
}

function nicknames(key: string): string[] {
  return NICKNAMES[key] ?? [];
}

function allPersonNameKeys(people: readonly Person[]): Set<string> {
  const keys = new Set<string>();
  for (const person of people) {
    for (const value of [person.shortName, person.fullName]) {
      for (const token of nameTokens(value)) {
        keys.add(token.key);
        for (const nickname of nicknames(token.key)) keys.add(nickname);
      }
    }
  }
  return keys;
}

interface NameReadOptions {
  /** A bank line names the counterparty first, not a name buried in a note. */
  requireLeading: boolean;
  /** Only a reference separator ("— Loan") may teach a new surname. */
  allowNewSurname: boolean;
}

/**
 * Read the name at the start of a line, or anywhere on the person's own rows.
 * "Daniel Champion — Loan" gives Daniel + Champion; "Dan" gives just Dan; a
 * line that mentions another person's name is not turned into a surname. A
 * new surname is only learned when a reference separator marks the rest of the
 * line, so everyday notes such as "mum airfreshner" or "Dan Voucher" cannot
 * invent names.
 */
function readNamePhrase(
  text: string,
  keys: Set<string>,
  surnames: Set<string>,
  personKeys: Set<string>,
  options: NameReadOptions,
): { first: string; last: string } | null {
  const tokens = nameTokens(text);
  if (tokens.length === 0) return null;

  const plausibleSurname = (token: NameToken | undefined): boolean => {
    if (!token) return false;
    if (token.key.length < 2 || token.key.length > 24) return false;
    if (NOT_A_SURNAME.has(token.key)) return false;
    if (TITLES.has(token.key)) return false;
    if (surnames.has(token.key)) return true;
    if (!options.allowNewSurname) return false;
    if (keys.has(token.key) || personKeys.has(token.key)) return false;
    // "Dan Tesco" is a shop note, not a full name.
    return describeMerchant(token.text) === null;
  };

  const index = tokens.findIndex((token) => keys.has(token.key) || surnames.has(token.key));
  if (index < 0) {
    // "D. Champion — Loan" has no known token to anchor on, but a leading
    // initial plus a plausible surname still identifies the person.
    const first = tokens[0];
    const next = tokens[1];
    if (options.allowNewSurname && first.key.length === 1 && plausibleSurname(next)) {
      return { first: displayName(first.text), last: displayName(next?.text ?? '') };
    }
    return null;
  }
  if (options.requireLeading && index !== 0) return null;

  const matched = tokens[index];
  const previous = tokens[index - 1];
  const next = tokens[index + 1];

  if (surnames.has(matched.key)) {
    if (previous && (previous.key.length === 1 || plausibleSurname(previous))) {
      return { first: displayName(previous.text), last: displayName(matched.text) };
    }
    if (next && (next.key.length === 1 || keys.has(next.key) || plausibleSurname(next))) {
      return { first: displayName(next.text), last: displayName(matched.text) };
    }
    return null;
  }

  if (next && plausibleSurname(next)) {
    return { first: displayName(matched.text), last: displayName(next.text) };
  }
  return null;
}

function inferCategory(
  transactions: readonly Tx[],
  extraDescriptions: readonly string[],
  shortName: string,
  matches: (text: string) => boolean,
): string {
  const scores = new Map<string, { weight: number; latest: string }>();
  const add = (category: string, weight: number, date: string) => {
    const entry = scores.get(category) ?? { weight: 0, latest: '' };
    entry.weight += weight;
    if (date > entry.latest) entry.latest = date;
    scores.set(category, entry);
  };

  for (const transaction of transactions) {
    const onPerson = transaction.account === shortName;
    if (!onPerson && !matches(transaction.comments)) continue;
    const direct = normaliseCategory(transaction.category);
    if (direct) {
      add(direct, onPerson ? 3 : 2, transaction.date);
      continue;
    }
    const named = categoryFromDescription(transaction.comments);
    if (named) add(named, onPerson ? 2 : 1, transaction.date);
  }

  // The current pull is the freshest evidence: a row described as "— Loan"
  // should set the category even when the log's older rows left it blank.
  for (const description of extraDescriptions) {
    if (!matches(description)) continue;
    const named = categoryFromDescription(description);
    if (named) add(named, 2, '9999-12-31');
  }

  let best = '';
  let bestWeight = 0;
  let bestDate = '';
  for (const [category, score] of scores) {
    if (score.weight > bestWeight || (score.weight === bestWeight && score.latest > bestDate)) {
      best = category;
      bestWeight = score.weight;
      bestDate = score.latest;
    }
  }
  return best;
}

function findPersonRule(
  rules: readonly ImportRule[],
  shortName: string,
  pattern: string,
): ImportRule | null {
  return rules.find((rule) =>
    rule.field === 'description'
    && rule.operator === 'regex'
    && rule.targetAccount === shortName
    && (rule.label === `${shortName} name rule`
      || rule.label === `${shortName} person rule · names`
      || rule.pattern === pattern),
  ) ?? null;
}

function findCategoryRule(rules: readonly ImportRule[], shortName: string): ImportRule | null {
  return rules.find((rule) =>
    rule.field === 'description'
    && rule.operator === 'regex'
    && rule.targetAccount === shortName
    && (rule.label === `${shortName} category rule` || rule.label === `${shortName} person rule · category`),
  ) ?? null;
}

/**
 * The category rule matches a compact set of names and the category word in
 * any order. First names are short, and the initial + surname forms cover
 * "D. Champion" without accepting a bare initial (which would match unrelated
 * lines). If the full pattern is too long, optional category words are dropped
 * before the initials, so the common forms keep their category.
 */
interface CategoryNameForms {
  names: string[];
  initials: string[];
}

function categoryNameForms(aliases: readonly string[]): CategoryNameForms {
  const names: string[] = [];
  const initials: string[] = [];
  const seen = new Set<string>();
  const add = (list: string[], value: string) => {
    const key = value.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    list.push(value);
  };
  for (const alias of normalisePersonAliases(aliases)) {
    const words = alias.split(/\s+/);
    const first = words[0] ?? '';
    if (first.length >= 2 && !first.includes('.') && !TITLES.has(keyOf(first))) add(names, first);
    if (words.length === 2 && (first.length === 1 || /^[A-Za-z]\.$/.test(first))) add(initials, alias);
  }
  return { names, initials };
}

function categoryPattern(forms: CategoryNameForms, words: readonly string[]): string {
  const all = [...forms.names, ...forms.initials];
  if (all.length === 0 || words.length === 0) return '';
  const name = personNamePattern(all);
  if (!name) return '';
  return `(?=.*${name})(?=.*\\b(?:${words.map(escapeRegExp).join('|')})\\b).*`;
}

function categoryNamePattern(aliases: readonly string[], category: string): string {
  const forms = categoryNameForms(aliases);
  if (forms.names.length === 0 && forms.initials.length === 0) return '';
  const words = category === 'Loan' ? [...LOAN_REFERENCE] : [category];
  let pattern = categoryPattern(forms, words);
  while (rulePatternProblem(pattern) && words.length > (category === 'Loan' ? 3 : 1)) {
    words.pop();
    pattern = categoryPattern(forms, words);
  }
  if (!rulePatternProblem(pattern)) return pattern;
  // A very long list of names still gets the short first-name forms; the
  // panel reports the pattern problem rather than saving a category that
  // cannot run.
  const short = categoryPattern({ names: forms.names, initials: [] }, words);
  return short || pattern;
}

/** Why a category rule cannot be built, or null when it can. */
export function personCategoryRuleProblem(aliases: readonly string[], category: string): string | null {
  const value = normaliseCategory(category);
  if (!value) return null;
  const pattern = categoryNamePattern(aliases, value);
  if (!pattern) return 'Add a name form first.';
  return rulePatternProblem(pattern);
}

/**
 * Build the pair of review rules for one person. The name rule comes first in
 * the list but the category rule runs first (lower priority), so a loan line
 * takes the category and an ordinary present takes only the account.
 */
export function buildPersonImportRules(
  profile: PersonNameProfile,
  rules: readonly ImportRule[],
  options: { aliases?: readonly string[]; category?: string } = {},
): PersonImportRules | null {
  const aliases = normalisePersonAliases(options.aliases ?? profile.aliases);
  const pattern = personNamePattern(aliases);
  if (!pattern || personNameRuleProblem(aliases)) return null;

  const priorities = rules.map((rule) => Number(rule.priority) || 0);
  const basePriority = Math.min(0, ...priorities) - 10;
  const nameRule: ImportRule = {
    id: profile.rule?.id ?? newRuleId(rules),
    label: `${profile.shortName} person rule · names`,
    field: 'description',
    operator: 'regex',
    pattern,
    // Name routing runs ahead of the merchant rules so a payment described
    // "Daniel Champion — Loan" is put on Dan's account, not left on Starling.
    priority: profile.rule?.priority ?? basePriority,
    aliases,
    targetAccount: profile.shortName,
    enabled: true,
  };

  const category = normaliseCategory(options.category ?? profile.category);
  let categoryRule: ImportRule | null = null;
  if (category) {
    const categoryPattern = categoryNamePattern(aliases, category);
    if (categoryPattern && !rulePatternProblem(categoryPattern)) {
      categoryRule = {
        id: profile.categoryRule?.id ?? newRuleId([...rules, nameRule]),
        label: `${profile.shortName} person rule · category`,
        field: 'description',
        operator: 'regex',
        pattern: categoryPattern,
        // The category rule must win when both match, so the loan reference is
        // never lost to the name-only rule.
        priority: profile.categoryRule?.priority ?? nameRule.priority - 10,
        category,
        targetAccount: profile.shortName,
        enabled: true,
      };
    }
  }

  return { nameRule, categoryRule };
}

export function personImportProfile(
  ds: Pick<Dataset, 'people' | 'transactions' | 'importRules'>,
  person: Person,
  extraDescriptions: readonly string[] = [],
): PersonNameProfile {
  const shortName = String(person.shortName ?? '').trim();
  const fullName = String(person.fullName ?? '').trim() || shortName;
  const fullWords = nameTokens(fullName);
  const firstName = fullWords[0]?.text ?? shortName;
  const fullSurname = fullWords.length > 1 ? fullWords[fullWords.length - 1].text : '';
  const personKeys = allPersonNameKeys(ds.people);

  const keys = new Set<string>([keyOf(shortName), keyOf(firstName)]);
  for (const nickname of [...nicknames(keyOf(shortName)), ...nicknames(keyOf(firstName))]) keys.add(nickname);
  if (fullSurname) keys.add(keyOf(fullSurname));

  const surnames = new Set<string>(fullSurname ? [keyOf(fullSurname)] : []);
  const phrases: { first: string; last: string }[] = fullSurname ? [{ first: firstName, last: fullSurname }] : [];
  const seenPhrases = new Set<string>();

  const addPhrase = (phrase: { first: string; last: string } | null) => {
    if (!phrase?.first || !phrase.last) return;
    const phraseKey = `${keyOf(phrase.first)}|${keyOf(phrase.last)}`;
    if (seenPhrases.has(phraseKey)) return;
    seenPhrases.add(phraseKey);
    phrases.push(phrase);
    keys.add(keyOf(phrase.first));
    surnames.add(keyOf(phrase.last));
  };

  // The person's own rows are the strongest evidence of who they are, but a
  // new surname still needs a reference separator so a note cannot invent one.
  for (const transaction of ds.transactions) {
    if (transaction.account !== shortName) continue;
    addPhrase(readNamePhrase(transaction.comments, keys, surnames, personKeys, {
      requireLeading: false,
      allowNewSurname: hasReferenceSeparator(transaction.comments),
    }));
  }
  // A bank line that opens with a known first name can teach the surname the
  // bank uses ("Steve Schioller"). A line that merely mentions the name cannot.
  for (const transaction of ds.transactions) {
    if (transaction.account === shortName) continue;
    addPhrase(readNamePhrase(transaction.comments, keys, surnames, personKeys, {
      requireLeading: true,
      allowNewSurname: hasReferenceSeparator(transaction.comments),
    }));
  }
  for (const description of extraDescriptions) {
    addPhrase(readNamePhrase(description, keys, surnames, personKeys, {
      requireLeading: true,
      allowNewSurname: hasReferenceSeparator(description),
    }));
  }

  const firstForms = new Set<string>();
  const addFirst = (value: string) => {
    const form = displayName(value);
    if (form) firstForms.add(form);
  };
  addFirst(shortName);
  addFirst(firstName);
  for (const nickname of [...nicknames(keyOf(shortName)), ...nicknames(keyOf(firstName))]) addFirst(nickname);

  const aliases: string[] = [];
  const seenAliases = new Set<string>();
  const addAlias = (value: string) => {
    const alias = cleanAlias(value);
    if (!alias) return;
    const aliasKey = alias.toLowerCase();
    if (seenAliases.has(aliasKey)) return;
    seenAliases.add(aliasKey);
    aliases.push(alias);
  };
  for (const form of firstForms) addAlias(form);
  for (const phrase of phrases) {
    const first = displayName(phrase.first);
    const last = displayName(phrase.last);
    addAlias(`${first} ${last}`);
    addAlias(`${displayName(shortName)} ${last}`);
    for (const form of firstForms) addAlias(`${form} ${last}`);
    addAlias(`${first[0] ?? ''} ${last}`);
    addAlias(`${first[0] ?? ''}. ${last}`);
  }

  const pattern = personNamePattern(aliases);
  const matches = (() => {
    if (!pattern || rulePatternProblem(pattern)) return () => false;
    try {
      const expression = new RegExp(pattern, 'i');
      return (text: string) => expression.test(normaliseMerchant(text));
    } catch {
      return () => false;
    }
  })();

  const category = inferCategory(ds.transactions, extraDescriptions, shortName, matches);

  let evidenceRows = 0;
  const examples: string[] = [];
  for (const transaction of ds.transactions) {
    if (!matches(transaction.comments)) continue;
    evidenceRows += 1;
    const comment = String(transaction.comments ?? '').trim();
    if (comment && examples.length < 3 && !examples.includes(comment)) examples.push(comment);
  }

  return {
    shortName,
    fullName,
    aliases,
    pattern,
    category,
    visibilityOnly: person.trackOwed === false,
    evidenceRows,
    examples,
    rule: findPersonRule(ds.importRules ?? [], shortName, pattern),
    categoryRule: findCategoryRule(ds.importRules ?? [], shortName),
  };
}

/** Active people, in the owner's saved order, with their detected names. */
export function personImportProfiles(
  ds: Pick<Dataset, 'people' | 'transactions' | 'importRules'>,
  extraDescriptions: readonly string[] = [],
): PersonNameProfile[] {
  return ds.people
    .filter((person) => person.active !== false)
    .map((person) => personImportProfile(ds, person, extraDescriptions));
}
