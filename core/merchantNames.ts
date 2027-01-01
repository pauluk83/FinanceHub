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
  /** Runs before the person name rules, so a person word cannot hide the category. */
  override?: boolean;
}

/**
 * Trailing bank noise that can be dropped with the merchant name: store codes,
 * company suffixes and the truncated labels a statement export produces.
 * "Refund" and "win" are deliberately absent — they change what the row means.
 */
const NOISE_WORDS = /^(?:(?:stores?|plc|ltd|limited|the|chemis|webi|websi|website|sw|foo|extra|superstore|express|metro|local|card|payment|payments|bill|pfs)\b[\s\d.,#*\-/()]*)+$/i;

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
  entry('YouTube Premium', 'Subscriptions', ['subscription', 'streaming'], ['youtube premium']),
  entry('Shortcut AI', 'Subscriptions', ['subscription', 'software'], ['shortcut.ai', 'shortcut ai', 'shortcut']),
  entry('Kaspersky', 'Subscriptions', ['subscription', 'security'], ['kaspersky', 'kasperky']),
  entry('ReelButler', 'Subscriptions', ['subscription', 'ai'], ['reelbutler', 'reel butler']),
  entry('FabGuys', 'Subscriptions', ['subscription'], ['fabguys', 'fab guys', 'fabs', 'fab refund']),
  entry('Healthy Metal', 'Health', ['supplements'], ['healthy metal']),
  entry('Premier Inn', 'Holiday', ['hotel'], ['premier inn']),
  entry('Allwyn', 'Income', ['lottery'], ['allwyn entertainment', 'allwyn']),
  entry('DWP PIP', 'Income', ['benefits'], ['dwp pip']),
  entry('Ayda Research', 'Income', ['survey'], ['particity ltd', 'particity', 'ayda']),
  entry('GoGreen Survey', 'Income', ['survey'], ['gogreen survay', 'gogreen survey']),
  entry('Virgin Referral', 'Income', ['referral'], ['virgin referal', 'virgin referral']),
  entry('Phone Sale', 'Income', ['sale'], ['sold iphone']),
  entry('Research Payment', 'Income', ['survey'], ['research']),
  entry('Park Xmas', 'Savings', ['savings'], ['park xmas']),
  entry('Reassure Metlife', 'Bills', ['insurance'], ['reassure metlife', 'metlife']),
  entry('Dockle', 'Shopping', ['online'], ['dockle']),
  entry('Spacegods', 'Entertainment', ['gaming'], ['spacegods', 'space gods']),
  entry('Wonkey Donkey', 'Food', ['eating-out'], ['wonkey donkey']),
  entry('Sundowner Cafe', 'Food', ['coffee'], ['sundowner']),
  entry('Western Cafe', 'Food', ['coffee'], ['western cafe', 'western café']),
  entry('Poppins', 'Food', ['eating-out'], ['poppins']),
  entry('Robbins Farm', 'Food', ['groceries'], ['robbins farm']),
  entry('IMO Car Wash', 'Transport', ['car'], ['imo carwash', 'imo stratton', 'imo']),
  entry('Kembery Meal', 'Food', ['eating-out'], ['kembery']),
  entry('Coffee', 'Food', ['coffee'], ['coffee']),
  entry('Cafe', 'Food', ['coffee'], ['café', 'cafe']),
  entry('Cakes', 'Food', ['snacks'], ['cakes']),
  entry('Drinks', 'Food', ['drinks'], ['drinks']),
  entry('Boba', 'Food', ['drinks'], ['boba']),
  entry('Tea on Holiday', 'Food', ['eating-out', 'holiday'], ['tea on holiday']),
  entry('Trainline', 'Transport', ['train'], ['traineline', 'trainline', 'train fair']),
  entry('Car Air', 'Transport', ['car'], ['air for tyers', 'air for tyres']),
  entry('Car Stuff', 'Transport', ['car'], ['car stuff']),
  entry('Rizla', 'Shopping', ['tobacco'], ['rizla']),
  entry('Postage', 'Shopping', ['postage'], ['postage']),
  entry('Backy', 'Loan', ['loan'], ['backy']),
  entry('Xbox Cash', 'Entertainment', ['gaming'], ['cash xbox']),
  entry('Game Purchase', 'Entertainment', ['gaming'], ['game']),
  entry('Sun Holidays', 'Holiday', ['holiday'], ['sun hols']),
  entry('Birthday Gift', 'Family', ['gift'], ['birthday']),
  entry('Borthday Gift', 'Family', ['gift'], ['borthday']),
  entry('Correction', 'Other', ['correction'], ['correction']),
  entry('Adjustment', 'Other', ['correction'], ['adjustment', 'ajustment']),
  entry('Reconciliation', 'Other', ['correction'], ['reconciliation']),
  entry('Statement Check', 'Other', ['correction'], ['statement check']),
  entry('Mums Change', 'Other', [], ['mums change']),
  entry('iPhone Accessory', 'Shopping', ['tech'], ['iphone']),
  entry('Hoover', 'Shopping', ['home'], ['hoover']),
  entry('Holidays', 'Holiday', ['holiday'], ['holidays']),
  entry('Revolut Transfer', 'Transfer', ['transfer'], ['sent from revolut']),
  entry('Zable Purchases', 'Shopping', ['online'], ['zable purchases cleared']),
  entry('Lawnmower', 'Shopping', ['home'], ['cashpoint for lawnmower']),
  entry('Cash Withdrawal', 'Other', ['cash'], ['cash']),
];

/**
 * Exact rules that must run before the person name rules. A person rule sends
 * "Mum Lottery" to Mum's account but leaves the category blank, so these read
 * the line itself first. They are ordinary editable import rules, not hidden
 * behaviour.
 */
const MERCHANT_OVERRIDES: MerchantRuleSeed[] = [
  { pattern: 'correction from mum', operator: 'contains', name: 'Correction from Mum', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'callum and sue birthday money from mum', operator: 'contains', name: 'Callum and Sue Birthday Money', category: 'Family', tags: ['gift'], override: true },
  { pattern: 'sue and me birthday', operator: 'contains', name: 'Sue and Me Birthday Money', category: 'Income', tags: ['gift'], override: true },
  { pattern: 'gift from mum', operator: 'contains', name: 'Gift from Mum', category: 'Income', tags: ['gift'], override: true },
  { pattern: 'from mum', operator: 'contains', name: 'From Mum', category: 'Income', tags: ['gift'], override: true },
  { pattern: 'mum airfreshner', operator: 'contains', name: 'Mum Air Freshener', category: 'Shopping', tags: ['home'], override: true },
  { pattern: 'refund mum airfreshner', operator: 'contains', name: 'Mum Air Freshener Refund', category: 'Shopping', tags: ['home'], override: true },
  { pattern: 'mum for breakfast on holiday', operator: 'contains', name: 'Mum Breakfast on Holiday', category: 'Food', tags: ['eating-out'], override: true },
  { pattern: 'mum boba', operator: 'contains', name: 'Mum Boba', category: 'Food', tags: ['drinks'], override: true },
  { pattern: 'mum lottery win', operator: 'contains', name: 'Mum Lottery Win', category: 'Entertainment', tags: ['lottery'], override: true },
  { pattern: 'mum lottery', operator: 'contains', name: 'Mum Lottery', category: 'Entertainment', tags: ['lottery'], override: true },
  { pattern: 'hotel and mum amazaon', operator: 'contains', name: 'Hotel and Mum Amazon', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'mum half of april holiday', operator: 'contains', name: 'Mum Half Holiday', category: 'Holiday', tags: ['holiday'], override: true },
  { pattern: 'mum drink and food', operator: 'contains', name: 'Mum Drink and Food', category: 'Food', tags: ['eating-out'], override: true },
  { pattern: 'mum entertainment pass', operator: 'contains', name: 'Mum Entertainment Pass', category: 'Subscriptions', tags: ['subscription'], override: true },
  { pattern: 'mum transfer to sue gave cash', operator: 'contains', name: 'Mum Transfer to Sue', category: 'Family', tags: ['gift'], override: true },
  { pattern: 'transfer to sue for aarons bday mum gave me cash', operator: 'contains', name: 'Transfer to Sue Birthday', category: 'Family', tags: ['gift'], override: true },
  { pattern: 'julie page (euros)', operator: 'contains', name: 'Julie Page Euros', category: 'Holiday', tags: ['holiday'], override: true },
  { pattern: 'susan page (xmas present mum)', operator: 'contains', name: 'Susan Page Xmas Present', category: 'Family', tags: ['gift'], override: true },
  { pattern: 'julie page (pure cremation)', operator: 'contains', name: 'Julie Page Pure Cremation', category: 'Bills', tags: ['insurance'], override: true },
  { pattern: 'sue', operator: 'equals', name: 'Sue Loan', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'rowan pub', operator: 'contains', name: 'Rowan Pub', category: 'Food', tags: ['pub'], override: true },
  { pattern: 'ajustment for hoover (kim)', operator: 'contains', name: 'Hoover Adjustment Kim', category: 'Shopping', tags: ['home'], override: true },
  { pattern: 'row food', operator: 'contains', name: 'Row Food', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'row', operator: 'equals', name: 'Row Loan', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'row backy', operator: 'contains', name: 'Row Backy', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'row travel', operator: 'contains', name: 'Row Travel', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'row traineline', operator: 'contains', name: 'Row Trainline', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'repay backy', operator: 'contains', name: 'Repay Backy', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'backy', operator: 'equals', name: 'Backy Loan', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'dan', operator: 'equals', name: 'Dan', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'dan voucher', operator: 'contains', name: 'Dan Voucher Loan', category: 'Loan', tags: ['loan'], override: true },
  { pattern: '^dan\\b.*(?:paid back|gave (?:me )?cash|game me cash)', operator: 'regex', name: 'Dan Cash Loan', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'mitchell gray', operator: 'contains', name: 'Mitch Top Up', category: 'Loan', tags: ['loan'], override: true },
  { pattern: '^(?:chris|chris chomiw)$', operator: 'regex', name: 'Chris Loan', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'alex', operator: 'equals', name: 'Alex Loan', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'mitch', operator: 'equals', name: 'Mitch Loan', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'lee', operator: 'equals', name: 'Lee Loan', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'lee (v)', operator: 'contains', name: 'Lee V Loan', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'of', operator: 'equals', name: 'OnlyFans', category: 'Subscriptions', tags: ['subscription'], override: true },
  { pattern: 'food money for row', operator: 'contains', name: 'Row Food Money', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'gave lee 7 cash', operator: 'contains', name: 'Lee Cash Loan', category: 'Loan', tags: ['loan'], override: true },
  { pattern: 'rlza', operator: 'equals', name: 'Rizla Typo', category: 'Shopping', tags: ['tobacco'], override: true },
  { pattern: '^loo$', operator: 'regex', name: 'Loo', category: 'Other', tags: [], override: true },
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
  // An accented final letter (Café) is not an ASCII word character, so a
  // plain \\b would fail there. The lookahead treats it like any other letter.
  return new RegExp(exact ? `^${body}$` : `^${body}(?![a-z0-9])`, 'i');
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
        : `^(?:${merchant.phrases.map(phraseSource).join('|')})(?![a-z0-9])`,
      operator: merchant.phrases.length === 1 ? 'contains' : 'regex',
      name: merchant.name,
      category: merchant.category,
      tags: [...merchant.tags],
    });
  }
  const exactOverrides = new Set(
    MERCHANT_OVERRIDES.filter((seed) => seed.operator === 'equals').map((seed) => seed.pattern.toLowerCase()),
  );
  for (const person of PEOPLE) {
    if (exactOverrides.has(person.toLowerCase())) continue;
    seeds.push({ pattern: person.toLowerCase(), operator: 'equals', name: person, category: '', tags: [] });
  }
  for (const seed of MERCHANT_OVERRIDES) seeds.push({ ...seed, tags: [...seed.tags] });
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
  const seeds = merchantRuleSeeds();
  let priority = Math.max(0, ...next.map((rule) => Number(rule.priority) || 0));
  const add = (seed: MerchantRuleSeed, nextPriority: number) => {
    const pattern = seed.pattern.toLowerCase();
    const existing = next.find((rule) => rule.field === 'description'
      && rule.operator === seed.operator
      && String(rule.pattern ?? '').trim().toLowerCase() === pattern
      && (!seed.override || String(rule.name ?? '').trim() === seed.name));
    if (existing) {
      if (!seed.override && !String(existing.name ?? '').trim() && seed.name) existing.name = seed.name;
      return;
    }
    next.push({
      id: newRuleId(next),
      field: 'description',
      operator: seed.operator,
      pattern: seed.pattern,
      name: seed.name || undefined,
      priority: nextPriority,
      category: seed.category || undefined,
      tags: [...seed.tags],
      enabled: true,
    });
  };
  for (const seed of seeds.filter((entry) => !entry.override)) {
    priority += 10;
    add(seed, priority);
  }
  const overrides = seeds.filter((entry) => entry.override);
  const floor = Math.min(0, ...next.map((rule) => Number(rule.priority) || 0));
  overrides.forEach((seed, index) => {
    add(seed, floor - 10 * (overrides.length - index));
  });
  return next;
}
