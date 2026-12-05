/**
 * Merchant normalisation: the tidy name, category and tags for a bank line.
 *
 * Bank exports spell the same shop a dozen ways ("Tesco", "tesco",
 * "TESCO STORES 323", "TESCO STORES"), so a log written straight from the CSV
 * reads like a statement rather than a budget. This dictionary maps those
 * spellings to one name and suggests the descriptive columns, which is why an
 * import can arrive already named and categorised.
 *
 * Only descriptive fields are involved — a name, a category and tags never move
 * a balance or a total, so a match here cannot change money. The original
 * description is kept whenever the line carries detail beyond the shop name
 * ("tesco air mist", "Amazon refund earphones"), because collapsing that to
 * "Tesco" would throw away what the row actually was.
 */
import { normaliseMerchant } from './importRules.ts';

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
  /** Anchored at the start of the normalised description. */
  patterns: RegExp[];
}

/**
 * Trailing bank noise that can be dropped with the merchant name: store codes,
 * company suffixes and the truncated labels a statement export produces.
 * "Refund" and "win" are deliberately absent — they change what the row means.
 */
const NOISE_WORDS = /^(?:(?:stores?|plc|ltd|limited|the|chemis|webi|website|sw|foo|extra|superstore|express|metro|local|card|payment|payments|bill|pfs)\b[\s\d.,#*\-/()]*)+$/i;

const entry = (name: string, category: string, tags: string[], patterns: RegExp[]): MerchantEntry => ({
  name,
  category,
  tags,
  patterns,
});

/**
 * Specific patterns come first, so "TESCO PFS" (the filling station) is fuel and
 * "MORRISONS DAILY" is a convenience shop rather than the supermarket.
 */
const MERCHANTS: MerchantEntry[] = [
  entry('Tesco Fuel', 'Transport', ['fuel', 'car'], [/^tesco\s*(?:pfs|fuel|petrol)\b/i, /^tesco\s*(?:express\s*)?pfs\b/i]),
  entry('Tesco', 'Food', ['groceries'], [/^tesco\b/i]),
  entry('Co-op', 'Food', ['convenience'], [/^co[\s-]*op(?:erative)?\b/i, /^coop\b/i]),
  entry('Morrisons Daily', 'Food', ['convenience'], [/^morrisons\s+daily\b/i]),
  entry('Morrisons', 'Food', ['groceries'], [/^morrisons\b/i]),
  entry('Aldi', 'Food', ['groceries'], [/^aldi\b/i]),
  entry('Lidl', 'Food', ['groceries'], [/^lidl\b/i, /^lidi\b/i]),
  entry('Asda', 'Food', ['groceries'], [/^asda\b/i]),
  entry("Sainsbury's", 'Food', ['groceries'], [/^sainsbur(?:y|ys|ys')\b/i]),
  entry('Iceland', 'Food', ['groceries'], [/^iceland\b/i]),
  entry('Home Bargains', 'Shopping', ['home'], [/^home\s*bargains?\b/i, /^home\s*bargins?\b/i, /^home\s*barga\b/i]),
  entry('Better Bargains', 'Shopping', ['home'], [/^better\s*bargains?\b/i, /^better\s*bargins?\b/i, /^better\s*bargin\b/i, /^better\s*barga\b/i]),
  entry('B&M', 'Shopping', ['home'], [/^b\s*&\s*m\b/i, /^b\s+and\s+m\b/i]),
  entry('Poundland', 'Shopping', ['home'], [/^poundland\b/i]),
  entry('Boots', 'Health', ['pharmacy'], [/^boots\b/i]),
  entry('Halfords', 'Shopping', ['car'], [/^halfords\b/i]),
  entry('Amazon', 'Shopping', ['online'], [/^amazon\b/i, /^amzon\b/i, /^amzn\b/i]),
  entry('eBay', 'Shopping', ['online'], [/^ebay\b/i]),
  entry('Temu', 'Shopping', ['online'], [/^temu\b/i, /^temi\b/i]),
  entry('Apple', 'Shopping', ['tech'], [/^apple\b/i]),
  entry('Xbox', 'Entertainment', ['gaming'], [/^xbox\b/i, /^game\s*pass\b/i]),
  entry('Gameflip', 'Entertainment', ['gaming'], [/^gameflip\b/i]),
  entry('PureGym', 'Health', ['gym'], [/^pure\s*gym\b/i]),
  entry('Unity Gym', 'Health', ['gym'], [/^unity\s*(?:gym|pass)\b/i]),
  entry('Moonpig', 'Family', ['cards'], [/^moonpig\b/i]),
  entry('Greggs', 'Food', ['lunch'], [/^greggs\b/i]),
  entry("McDonald's", 'Food', ['takeaway'], [/^mc\s*donald'?s\b/i, /^mc\s*don(?:ald)?s\b/i, /^mcdonaldods\b/i]),
  entry('Costa', 'Food', ['coffee'], [/^costa\b/i]),
  entry("Domino's", 'Food', ['takeaway'], [/^dominos?\b/i]),
  entry('Toby Carvery', 'Food', ['eating-out'], [/^toby(?:\s+carvery)?\b/i]),
  entry('Harvester', 'Food', ['eating-out'], [/^harvester\b/i]),
  entry('Wetherspoon', 'Food', ['pub'], [/^(?:weather|wether)spoons?\b/i]),
  entry('Greene King', 'Food', ['pub'], [/^greene\s*king\b/i]),
  entry('Ocean Bar', 'Food', ['pub'], [/^ocean\s*bar\b/i]),
  entry('O2', 'Bills', ['mobile'], [/^o2\b/i]),
  entry('Virgin Media', 'Bills', ['broadband'], [/^virgin\s*media\b/i]),
  entry('Thames Water', 'Bills', ['water'], [/^thames\s*water\b/i]),
  entry('OVO Energy', 'Bills', ['energy'], [/^ovo\b/i]),
  entry('Contents Insurance', 'Bills', ['insurance'], [/^contents\s*insurance\b/i]),
  entry('PensionBee', 'Savings', ['pension'], [/^pension\s*bee\b/i, /^pensionbee\b/i]),
  entry('Travelodge', 'Holiday', ['hotel'], [/^travel\s*lodge\b/i]),
  entry('EasyJet', 'Holiday', ['flights'], [/^easy\s*jet\b/i]),
  entry('Jet2', 'Holiday', ['flights'], [/^jet\s*2\b/i]),
  entry('Travel Insurance', 'Holiday', ['insurance'], [/^travel\s*insurance\b/i]),
  entry('Car Park', 'Transport', ['parking'], [/^car\s*park(?:ing)?\b/i, /^airport\s*parking\b/i]),
  entry('Car Wash', 'Transport', ['car'], [/^imo\s*car\s*wash\b/i, /^anduff\s*car\s*wash\b/i, /^car\s*wash\b/i]),
  entry('Petrol', 'Transport', ['fuel'], [/^petrol\b/i]),
  entry('Lottery Win', 'Income', ['lottery'], [/^lottery\s*win\b/i]),
  entry('Lottery', 'Entertainment', ['lottery'], [/^lottery\b/i, /^lottry\b/i, /^the\s*national\s*lottery\b/i, /^national\s*lottery\b/i]),
  entry('Loan', 'Loan', ['loan'], [/^loan\b/i]),
  entry('Haircut', 'Health', ['haircut'], [/^hair\s*cut\b/i, /^haircut\b/i]),
  entry('Mobility Scooter', 'Health', ['mobility'], [/^mobility\s*scooter\b/i]),
  entry('Cash Deposit', 'Other', ['cash'], [/^cash\s*deposit\b/i]),
  entry('Holiday', 'Holiday', ['holiday'], [/^holiday\b/i, /^hols\b/i]),
  entry('Interest', 'Income', ['interest'], [/^interest\b/i, /^intrest\b/i]),
  entry('BugJam', 'Entertainment', ['event'], [/^bug\s*jam\b/i]),
  entry('Pure Cremation', 'Bills', ['insurance'], [/^pure\s*cremation\b/i]),
];

/**
 * People are accounts, not shops: the name is only capitalised, and no category
 * or tag is invented, because a pound to Lee is not a shop.
 */
const PEOPLE = ['Dan', 'Lee', 'Kim', 'Steve', 'Callum', 'Rowan', 'Sue', 'Russell', 'Gerard', 'Dylan', 'Aaron', 'Mitch', 'Alex', 'Chris', 'Julie', 'Susan'];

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
    for (const pattern of merchant.patterns) {
      const found = pattern.exec(text);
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
