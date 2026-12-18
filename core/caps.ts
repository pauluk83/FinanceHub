/**
 * Monthly spending caps for a merchant, a person or a category.
 *
 * A cap is report-only, like a category target: it reads the ordinary expense
 * rows the Reports view already counts, and it can never change a balance, a
 * total or a locked month. Reports show the progress, and Notifications warn at
 * 80% of a cap and again once it is passed.
 *
 * A target counts one category label. A cap is wider on purpose: "Loans" has to
 * catch money paid to a person, who is an account and not a shop, and "Petrol"
 * has to catch both the Petrol account and a fuel line on the card.
 */
import type { Dataset, Tx } from './engine.ts';
import { expenseRows } from './reports.ts';

export interface CapProgress {
  id: string;
  label: string;
  spentPence: number;
  amountPence: number;
  remainingPence: number;
  /** 1 is the cap itself; above 1 means the cap is passed. */
  ratio: number;
  count: number;
}

export interface CapPreset {
  id: string;
  label: string;
  /** One line for the Reports page, saying what the cap counts. */
  description: string;
  /** The plan figure, used by "Use plan figures". */
  defaultPence: number;
  matches: (tx: Tx, ds: Dataset) => boolean;
}

const FOOD_SHOPS = /tesco|asda|co[\s-]?op|coop|aldi|lidl|sainsbury|morrisons|iceland|farmfoods|greggs|mcdonald|kfc|burger|costa|cafe|café|coffee|lunch|sandwich|dominos|takeaway|bakery|poppins|harvester|carvery|wetherspoon/i;
const FUEL = /petrol|fuel|diesel|unleaded|\bpfs\b/i;

const comment = (tx: Tx) => String(tx.comments ?? '');

function paidToPerson(tx: Tx, ds: Dataset): boolean {
  const name = String(tx.account ?? '').trim().toLowerCase();
  return (ds.people ?? []).some((person) => String(person.shortName ?? '').trim().toLowerCase() === name);
}

/** Specific shops first; a cap that matches nothing costs nothing. */
export const CAP_PRESETS: CapPreset[] = [
  {
    id: 'amazon',
    label: 'Amazon',
    description: 'Rows from Amazon',
    defaultPence: 6_000,
    matches: (tx) => /amazon|amzn/i.test(comment(tx)),
  },
  {
    id: 'lottery',
    label: 'Lottery',
    description: 'Rows from the lottery',
    defaultPence: 1_000,
    matches: (tx) => /lottery/i.test(comment(tx)),
  },
  {
    id: 'loans',
    label: 'Loans',
    description: 'Money paid to a person, and rows marked as a loan',
    defaultPence: 4_000,
    matches: (tx, ds) => paidToPerson(tx, ds) || /\bloan\b|\blent\b/i.test(comment(tx)),
  },
  {
    id: 'food',
    label: 'Food',
    description: 'Food shops and takeaways',
    defaultPence: 18_000,
    matches: (tx) => String(tx.category ?? '').trim().toLowerCase() === 'food' || FOOD_SHOPS.test(comment(tx)),
  },
  {
    id: 'petrol',
    label: 'Petrol',
    description: 'Fuel rows and the Petrol account',
    defaultPence: 9_000,
    matches: (tx) => String(tx.account ?? '').trim().toLowerCase() === 'petrol' || FUEL.test(comment(tx)),
  },
];

export function capPreset(id: string): CapPreset | undefined {
  return CAP_PRESETS.find((preset) => preset.id === id);
}

/** Saved caps with a readable amount; a damaged entry is ignored, not repaired. */
export function savedCaps(ds: Dataset): { id: string; label: string; amountPence: number }[] {
  const rows = Array.isArray(ds.spendingCaps) ? ds.spendingCaps : [];
  const seen = new Set<string>();
  const caps: { id: string; label: string; amountPence: number }[] = [];
  for (const row of rows) {
    const id = String(row?.id ?? '').trim();
    const preset = capPreset(id);
    if (!preset || seen.has(id)) continue;
    const pence = Math.round(Number(row?.amountPence));
    if (!Number.isFinite(pence) || pence <= 0) continue;
    seen.add(id);
    caps.push({ id, label: preset.label, amountPence: pence });
  }
  return caps;
}

/** Spend per saved cap for one month, or the whole selected year. */
export function capSpend(ds: Dataset, year: number, month: number | null): Record<string, { spentPence: number; count: number }> {
  const rows = expenseRows(ds, year, month);
  const result: Record<string, { spentPence: number; count: number }> = {};
  for (const preset of CAP_PRESETS) result[preset.id] = { spentPence: 0, count: 0 };
  for (const tx of rows) {
    for (const preset of CAP_PRESETS) {
      if (!preset.matches(tx, ds)) continue;
      result[preset.id].spentPence += tx.amountPence;
      result[preset.id].count += 1;
    }
  }
  return result;
}

/**
 * Progress for every cap the owner has set. A cap is stored as a monthly
 * amount, so the yearly view compares twelve months of spend against twelve
 * monthly caps, exactly as a category target does.
 */
export function capProgress(ds: Dataset, year: number, month: number | null): CapProgress[] {
  const spend = capSpend(ds, year, month);
  return savedCaps(ds)
    .map((cap) => {
      const amountPence = month === null ? cap.amountPence * 12 : cap.amountPence;
      const spentPence = spend[cap.id]?.spentPence ?? 0;
      return {
        id: cap.id,
        label: cap.label,
        spentPence,
        amountPence,
        remainingPence: amountPence - spentPence,
        ratio: amountPence === 0 ? 0 : spentPence / amountPence,
        count: spend[cap.id]?.count ?? 0,
      };
    })
    .sort((left, right) => right.ratio - left.ratio || left.label.localeCompare(right.label, 'en-GB'));
}
