/**
 * Merchant normalisation: the tidy name, category and tags for a bank line.
 *
 * Bank exports spell the same shop a dozen ways ("Tesco", "tesco",
 * "TESCO STORES 323", "TESCO STORES"), so a log written straight from the CSV
 * reads like a statement rather than a budget. This dictionary maps those
 * spellings to one name and suggests the descriptive columns, which is why an
 * import can arrive already named and categorised.
 *
 * It is also the source of the seeded import rules: every phrase here becomes a
 * rule in Settings → Import rules, so the owner can amend a name, a category, a
 * tag or a pattern without a code change, and the two can never disagree.
 *
 * Only descriptive fields are involved — a name, a category and tags never move
 * a balance or a total, so a match here cannot change money. The original
 * description is kept whenever the line carries detail beyond the shop name
 * ("tesco air mist", "Amazon refund earphones"), because collapsing that to
 * "Tesco" would throw away what the row actually was.
 */
import { normaliseMerchant, newRuleId, type ImportRule } from './importRules.ts';

export interface MerchantProfile {
  /** The tidy name for the row's comment. */
  name: string;
  /** A standard category, or an empty string to leave the row uncategorised. */
  category: string;
  tags: string[];
}

export interface MerchantMatch extends MerchantProfile {
  /** What the comment should say: the clean name, or the tidied line. */
  comment: string;
  /** True when the whole line was the merchant, so `comment` is the name. */
  renamed: boolean;
}

interface MerchantEntry extends MerchantProfile {
  /** What the bank line may say, lower case; spaces match any spacing. */
  phrases: string[];
}

/** One import rule the dictionary seeds, so it can be amended in the UI. */
export interface MerchantRuleSeed {
  /** Matched against the normalised description. */
  pattern: string;
  operator: 'contains' | 'equals' | 'regex';
  name: string;
  category: string;
  tags: string[];
}

/**
 * Trailing bank noise that can be dropped with the merchant name: store codes,
 * company suffixes and the truncated labels a statement export produces.
 * "Refund" and "win" are deliberately absent — they change what the row means.
 */
const NOISE_WORDS = /^(?:(?:stores?|plc|ltd|limited|the|chemis|webi|website|sw|foo|extra|superstore|express|metro|local|card|payment|payments|bill|pfs)\b[\s\d.,#*\-/()]*)+$/i;

const entry = (name: string, category: string, tags: string[], phrases: string[]): MerchantEntry => ({
  name,
  category,
  tags,
  phrases,
});

/**
 * Specific patterns come first, so "TESCO PFS" (the filling station) is fuel and
 * "MORRISONS DAILY" is a convenience shop rather than the supermarket. The same
 * order seeds the rules, so priority follows the same rule: the first match wins.
 */
const MERCHANTS: MerchantEntry[] = [
  entry('Tesco Fuel', 'Transport', ['fuel', 'car'], ['tesco pfs', 'tesco fuel', 'tesco petrol']),
  entry('Tesco', 'Food', ['groceries'], ['tesco']),
  entry('Co-op', 'Food', ['convenience'], ['co op', 'co-op', 'coop', 'co-operative', 'cooperative']),
  entry('Morrisons Daily', 'Food', ['convenience'], ['morrisons daily']),
  entry('Morrisons', 'Food', ['groceries'], ['morrisons']),
  entry('Aldi', 'Food', ['groceries'], ['aldi']),
  entry('Lidl', 'Food', ['groceries'], ['lidl', 'lidi']),
  entry('Asda', 'Food', ['groceries'], ['asda']),
  entry("Sainsbury's", 'Food', ['groceries'], ['sainsbury', 'sainsburys', "sainsbury's"]),
  entry('Iceland', 'Food', ['groceries'], ['iceland']),
  entry('Home Bargains', 'Shopping', ['home'], ['home bargains', 'home bargins', 'home bargain', 'home barga']),
  entry('Better Bargains', 'Shopping', ['home'], ['better bargains', 'better bargins', 'better bargin', 'better bargain', 'better barga']),
  entry('B&M', 'Shopping', ['home'], ['b&m', 'b and m']),
  entry('Poundland', 'Shopping', ['home'], ['poundland']),
  entry('Boots', 'Health', ['pharmacy'], ['boots']),
  entry('Halfords', 'Shopping', ['car'], ['halfords']),
  entry('Amazon', 'Shopping', ['online'], ['amazon', 'amzon', 'amzn']),
  entry('eBay', 'Shopping', ['online'], ['ebay']),
  entry('Temu', 'Shopping', ['online'], ['temu', 'temi']),
  entry('Apple', 'Shopping', ['tech'], ['apple']),
  entry('Xbox', 'Entertainment', ['gaming'], ['xbox', 'game pass', 'gamepass']),
  entry('Gameflip', 'Entertainment', ['gaming'], ['gameflip']),
  entry('PureGym', 'Health', ['gym'], ['pure gym', 'puregym']),
  entry('Unity Gym', 'Health', ['gym'], ['unity gym', 'unity pass']),
  entry('Moonpig', 'Family', ['cards'], ['moonpig']),
  entry('Greggs', 'Food', ['lunch'], ['greggs']),
  entry("McDonald's", 'Food', ['takeaway'], ['mcdonalds', "mcdonald's", 'mc donalds', 'mcdonaldods']),
  entry('Costa', 'Food', ['coffee'], ['costa']),
  entry("Domino's", 'Food', ['takeaway'], ['dominos', "domino's"]),
  entry('Toby Carvery', 'Food', ['eating-out'], ['toby carvery', 'toby']),
  entry('Harvester', 'Food', ['eating-out'], ['harvester']),
  entry('Wetherspoon', 'Food', ['pub'], ['weatherspoon', 'weatherspoons', 'wetherspoon', 'wetherspoons']),
  entry('Greene King', 'Food', ['pub'], ['greene king']),
  entry('Ocean Bar', 'Food', ['pub'], ['ocean bar']),
  entry('O2', 'Bills', ['mobile'], ['o2']),
  entry('Virgin Media', 'Bills', ['broadband'], ['virgin media']),
  entry('Thames Water', 'Bills', ['water'], ['thames water']),
  entry('OVO Energy', 'Bills', ['energy'], ['ovo']),
  entry('Contents Insurance', 'Bills', ['insurance'], ['contents insurance']),
  entry('PensionBee', 'Savings', ['pension'], ['pensionbee', 'pension bee']),
  entry('Travelodge', 'Holiday', ['hotel'], ['travelodge', 'travel lodge']),
  entry('EasyJet', 'Holiday', ['flights'], ['easyjet', 'easy jet']),
  entry('Jet2', 'Holiday', ['flights'], ['jet2', 'jet 2']),
  entry('Travel Insurance', 'Holiday', ['insurance'], ['travel insurance']),
  entry('Car Park', 'Transport', ['parking'], ['car park', 'car parking', 'airport parking']),
  entry('Car Wash', 'Transport', ['car'], ['car wash', 'carwash', 'imo carwash', 'anduff car wash']),
  entry('Petrol', 'Transport', ['fuel'], ['petrol']),
  entry('Lottery Win', 'Income', ['lottery'], ['lottery win']),
  entry('Lottery', 'Entertainment', ['lottery'], ['lottery', 'lottry', 'national lottery']),
  entry('Loan', 'Loan', ['loan'], ['loan']),
  entry('Haircut', 'Health', ['haircut'], ['haircut', 'hair cut']),
  entry('Mobility Scooter', 'Health', ['mobility'], ['mobility scooter']),
  entry('Cash Deposit', 'Other', ['cash'], ['cash deposit']),
  entry('Holiday', 'Holiday', ['holiday'], ['holiday', 'hols']),
  entry('Interest', 'Income', ['interest'], ['interest', 'intrest']),
  entry('BugJam', 'Entertainment', ['event'], ['bugjam', 'bug jam']),
  entry('Pure Cremation', 'Bills', ['insurance'], ['pure cremation']),
];

/**
 * People are accounts, not shops: the name is only capitalised, and no category
 * or tag is invented, because a pound to Lee is not a shop. They match the whole
 * line, so "Daniel" is never renamed to "Dan".
 */
const PEOPLE = ['Dan', 'Lee', 'Kim', 'Steve', 'Callum', 'Rowan', 'Sue', 'Russell', 'Gerard', 'Dylan', 'Aaron', 'Mitch', 'Alex', 'Chris', 'Julie', 'Susan'];

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `pure gym` matches "PURE GYM" and "PUREGYM"; spacing is free. */
const phraseSource = (phrase: string) => phrase.trim().split(/\s+/).map(escapeRegex).join('\\s*');

/** `^…\\b` keeps a phrase a whole word at the start of the line. */
function phrasePattern(phrase: string, exact: boolean): RegExp {
  const body = phraseSource(phrase);
  return new RegExp(exact ? `^${body}$` : `^${body}\\b`, 'i');
}

function isNoise(rest: string): boolean {
  if (!rest) return true;
  if (/^[\s\d.,#*\-/()]*$/.test(rest)) return true;
  return NOISE_WORDS.test(rest);
}

function matchEntry(text: string): MerchantMatch | null {
  for (const person of PEOPLE) {
    if (text.toLowerCase() === person.toLowerCase()) {
      return { name: person, comment: person, category: '', tags: [], renamed: true };
    }
  }

  for (const merchant of MERCHANTS) {
    for (const phrase of merchant.phrases) {
      const found = phrasePattern(phrase, false).exec(text);
      if (!found || found.index !== 0) continue;
      const rest = text.slice(found[0].length).trim();
      const renamed = isNoise(rest);
      return {
        name: merchant.name,
        comment: renamed ? merchant.name : text,
        category: merchant.category,
        tags: [...merchant.tags],
        renamed,
      };
    }
  }
  return null;
}

/**
 * The tidy name, category and tags for a bank line, or null when the line is
 * not a merchant this dictionary knows. Unknown lines are left exactly as the
 * bank wrote them. A row that opens with "Refund" is matched on the shop after
 * it — the refund word is kept, because it changes what the row means.
 */
export function describeMerchant(description: unknown): MerchantMatch | null {
  const raw = String(description ?? '').trim();
  if (!raw) return null;
  const text = normaliseMerchant(raw);
  if (!text) return null;

  const direct = matchEntry(text);
  if (direct) return direct;

  const refund = /^refunds?\b\s*[-–:]?\s*/i.exec(text);
  if (refund) {
    const inner = matchEntry(text.slice(refund[0].length).trim());
    if (inner) return { ...inner, comment: text, renamed: false };
  }
  return null;
}

/** The clean name for a line, or the line itself when nothing matches. */
export function normaliseMerchantName(description: unknown): string {
  const match = describeMerchant(description);
  if (!match) return String(description ?? '').trim();
  return match.comment;
}

/**
 * One rule per shop, not one per spelling: a shop with a single name is a plain
 * `contains`, and a shop the bank spells several ways is one `regex` covering
 * those spellings, so the sheet stays readable and editable. People match the
 * whole line.
 */
export function merchantRuleSeeds(): MerchantRuleSeed[] {
  const seeds: MerchantRuleSeed[] = [];
  for (const merchant of MERCHANTS) {
    seeds.push({
      pattern: merchant.phrases.length === 1
        ? merchant.phrases[0]
        : `^(?:${merchant.phrases.map(phraseSource).join('|')})\\b`,
      operator: merchant.phrases.length === 1 ? 'contains' : 'regex',
      name: merchant.name,
      category: merchant.category,
      tags: [...merchant.tags],
    });
  }
  for (const person of PEOPLE) {
    seeds.push({ pattern: person.toLowerCase(), operator: 'equals', name: person, category: '', tags: [] });
  }
  return seeds;
}

/**
 * The spellings an earlier build seeded as separate rules. They say exactly what
 * the single rule per shop now says, so they are folded away rather than left in
 * the sheet beside it. Only a rule with the seeded name is removed, so an edited
 * one is never lost.
 */
const SUPERSEDED_PHRASES = new Map<string, string>(
  MERCHANTS
    .filter((merchant) => merchant.phrases.length > 1)
    .flatMap((merchant) => merchant.phrases.map((phrase) => [phrase, merchant.name] as [string, string])),
);

/**
 * Adds the dictionary to a rule list, once: a pattern that is already there is
 * left alone (only its missing name is filled in), and a new rule always lands
 * after the existing ones, so the owner's own priorities still win.
 */
export function applyMerchantRules(rules: readonly ImportRule[]): ImportRule[] {
  const next = rules
    .filter((rule) => {
      if (rule.field !== 'description' || rule.operator !== 'contains') return true;
      const pattern = String(rule.pattern ?? '').trim().toLowerCase();
      if (!SUPERSEDED_PHRASES.has(pattern)) return true;
      // Only the spelling the seeding wrote: an edited name keeps its rule.
      return SUPERSEDED_PHRASES.get(pattern) !== rule.name;
    })
    .map((rule) => ({ ...rule }));
  let priority = Math.max(0, ...next.map((rule) => Number(rule.priority) || 0));
  for (const seed of merchantRuleSeeds()) {
    const pattern = seed.pattern.toLowerCase();
    const existing = next.find((rule) => rule.field === 'description'
      && rule.operator === seed.operator
      && String(rule.pattern ?? '').trim().toLowerCase() === pattern);
    if (existing) {
      if (!String(existing.name ?? '').trim() && seed.name) existing.name = seed.name;
      continue;
    }
    priority += 10;
    next.push({
      id: newRuleId(next),
      field: 'description',
      operator: seed.operator,
      pattern: seed.pattern,
      name: seed.name || undefined,
      priority,
      category: seed.category || undefined,
      tags: [...seed.tags],
      enabled: true,
    });
  }
  return next;
}
