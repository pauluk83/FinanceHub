/**
 * The AI pass over a staged import.
 *
 * A new budget starts with months of bank rows and no categories, and the rules
 * sheet only knows merchants someone has already named. This asks the built-in
 * AI to label the merchants once each and fills only the fields the owner has
 * left empty, so a rule, a previous guess or a typed category is never
 * overwritten. The answers stay in the review grid: nothing is posted, and the
 * owner can change any cell before adding the rows.
 *
 * The model sees merchant names, amounts and the account list; it never sees the
 * budget document. Both halves (the request and the reply) are pure functions so
 * they can be tested without a network.
 */
import { AI_DEFAULT_MODEL, AI_ENDPOINT, type AiSettings } from './ai.ts';
import { normaliseCategory, normaliseTags, categoryOptions } from '../../core/categories.ts';
import { withPetrolDefaults, type StageRow } from './views/tools/staging.ts';

/** How many different merchants one request may name. */
export const MAX_MERCHANTS = 120;
/** Enough words to tell two merchants apart, few enough to keep the request small. */
const KEY_WORDS = 4;

export interface MerchantGroup {
  key: string;
  /** The longest description in the group, which shows the reference noise. */
  sample: string;
  rows: number;
}

export interface GuessEntry {
  key: string;
  category: string;
  tags: string[];
  account: string;
}

export interface Guess {
  merchants: GuessEntry[];
  note: string;
}

export interface MonthlyPicture {
  months: number;
  incomePence: number;
  spendPence: number;
  byCategory: Array<{ category: string; monthlyPence: number }>;
}

/**
 * One key per merchant for the whole file. Digits go because a card reference
 * changes per payment while the shop does not; the first few words survive so
 * "TESCO PFS" and "TESCO STORES" stay apart.
 */
export function merchantKey(row: Pick<StageRow, 'description'>): string {
  const words = String(row.description ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((word) => word && !/^\d+$/.test(word));
  return words.slice(0, KEY_WORDS).join(' ');
}

/** Every merchant in the grid once, busiest first, capped for the request. */
export function merchantGroups(rows: readonly StageRow[], limit = MAX_MERCHANTS): MerchantGroup[] {
  const byKey = new Map<string, MerchantGroup>();
  for (const row of rows) {
    const key = merchantKey(row);
    if (!key) continue;
    const found = byKey.get(key);
    if (!found) {
      byKey.set(key, { key, sample: String(row.description ?? '').trim(), rows: 1 });
      continue;
    }
    found.rows += 1;
    const description = String(row.description ?? '').trim();
    if (description.length > found.sample.length) found.sample = description;
  }
  return [...byKey.values()]
    .sort((a, b) => b.rows - a.rows || a.key.localeCompare(b.key, 'en-GB'))
    .slice(0, Math.max(1, limit));
}

export interface GuessRequest {
  system: string;
  user: string;
  /** The lists the reply is checked against; the prompt was built from them. */
  categories: string[];
  accounts: string[];
}

export interface GuessInput {
  rows: readonly StageRow[];
  /** The budget's own categories, so the model answers with words the app uses. */
  transactions: Parameters<typeof categoryOptions>[0];
  presets?: readonly string[];
  accounts: readonly string[];
}

/**
 * The request names the allowed categories and accounts, and says the answer is
 * JSON only. Amounts are in pence, as everywhere else in the app.
 */
export function buildGuessRequest({ rows, transactions, presets = [], accounts }: GuessInput): GuessRequest | null {
  const merchants = merchantGroups(rows);
  if (merchants.length === 0) return null;
  const categories = categoryOptions(transactions, presets);
  const system = [
    'You label bank transactions for a UK household budget.',
    'For every merchant key, choose exactly one category from the category list.',
    'Add 0 to 3 short tags in lower case, such as "groceries" or "subscription".',
    'Set an account only when the payment clearly belongs to a listed person or to the Petrol or Other cash ledger; otherwise leave it as an empty string.',
    'Do not invent categories or accounts that are not in the lists.',
    'Reply with JSON only, exactly: {"merchants":[{"key":"...","category":"...","tags":[],"account":""}],"note":"one short sentence"}',
  ].join('\n');
  const user = JSON.stringify({
    categories,
    accounts: [...accounts],
    merchants: merchants.map((group) => ({ key: group.key, example: group.sample, rows: group.rows })),
  });
  return { system, user, categories, accounts: [...accounts] };
}

/** A JSON object from a reply, with or without a code fence around it. */
function replyJson(text: string): Record<string, unknown> | null {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  const candidate = fenced ?? (start >= 0 && end > start ? trimmed.slice(start, end + 1) : '');
  if (!candidate) return null;
  try {
    const parsed = JSON.parse(candidate) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/**
 * The usable half of a reply. A category or account the budget does not have is
 * dropped rather than trusted, and an entry with nothing left is skipped.
 */
export function parseGuessReply(
  text: string,
  options: { categories: readonly string[]; accounts: readonly string[] },
): Guess | null {
  const parsed = replyJson(text);
  if (!parsed || !Array.isArray(parsed.merchants)) return null;

  const categories = new Map<string, string>();
  for (const category of options.categories) {
    const clean = normaliseCategory(category);
    if (clean) categories.set(clean.toLocaleLowerCase('en-GB'), clean);
  }
  const accounts = new Set(options.accounts.map((name) => String(name).trim()).filter(Boolean));

  const seen = new Set<string>();
  const merchants: GuessEntry[] = [];
  for (const raw of parsed.merchants) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const key = typeof entry.key === 'string' ? entry.key.trim().toUpperCase().replace(/\s+/g, ' ') : '';
    if (!key || seen.has(key)) continue;
    const category = categories.get(normaliseCategory(entry.category).toLocaleLowerCase('en-GB')) ?? '';
    const tags = normaliseTags(entry.tags).map((tag) => tag.toLowerCase()).slice(0, 3);
    const account = typeof entry.account === 'string' && accounts.has(entry.account.trim())
      ? entry.account.trim()
      : '';
    if (!category && tags.length === 0 && !account) continue;
    seen.add(key);
    merchants.push({ key, category, tags, account });
  }

  const note = typeof parsed.note === 'string' ? parsed.note.trim().slice(0, 200) : '';
  return merchants.length > 0 ? { merchants, note } : null;
}

/**
 * Fill the empty fields on the rows the guess names. A rule, an earlier guess or
 * anything the owner typed stays: the AI is a starting point, not an override.
 * The guessed account is marked manual so a later rule pass cannot move it.
 */
export function applyGuess(rows: readonly StageRow[], guess: Guess): { rows: StageRow[]; filled: number } {
  const byKey = new Map(guess.merchants.map((entry) => [entry.key, entry]));
  let filled = 0;
  const next = rows.map((row) => {
    const entry = byKey.get(merchantKey(row));
    if (!entry) return row;
    const fields: Partial<StageRow> = {};
    if (!String(row.category ?? '').trim() && entry.category) fields.category = entry.category;
    if ((row.tags ?? []).length === 0 && entry.tags.length > 0) fields.tags = entry.tags;
    if (!String(row.targetAccount ?? '').trim() && entry.account) {
      fields.targetAccount = entry.account;
      fields.accountSource = 'manual';
    }
    if (Object.keys(fields).length === 0) return row;
    filled += 1;
    const merged = { ...row, ...fields };
    // Choosing Petrol as the account always defaults the row to fuel labels.
    return fields.targetAccount ? withPetrolDefaults(merged, fields.targetAccount) : merged;
  });
  return { rows: next, filled };
}

/**
 * The first monthly picture from the staged rows alone: duplicates and rows the
 * window refuses are left out, and each month present is averaged so a file of
 * four months does not read as four times a month.
 */
export function monthlyPicture(rows: readonly StageRow[]): MonthlyPicture {
  const counted = rows.filter((row) => row.duplicateWith === null && !row.outOfWindow);
  const months = new Set(counted.map((row) => row.date.slice(0, 7)).filter((month) => /^\d{4}-\d{2}$/.test(month)));
  const count = Math.max(1, months.size);
  const spend = new Map<string, number>();
  let income = 0;
  let total = 0;
  for (const row of counted) {
    if (row.type === 'Income') {
      income += row.amountPence;
      continue;
    }
    total += row.amountPence;
    const category = normaliseCategory(row.category) || 'Uncategorised';
    spend.set(category, (spend.get(category) ?? 0) + row.amountPence);
  }
  return {
    months: months.size,
    incomePence: Math.round(income / count),
    spendPence: Math.round(total / count),
    byCategory: [...spend.entries()]
      .map(([category, pence]) => ({ category, monthlyPence: Math.round(pence / count) }))
      .sort((a, b) => b.monthlyPence - a.monthlyPence),
  };
}

/** Ask OpenRouter for the labels. Errors are short and say what to do next. */
export async function askGuess(settings: AiSettings, request: GuessRequest): Promise<Guess> {
  if (!settings.apiKey) throw new Error('Add an OpenRouter API key in Settings → AI first.');
  let response: Response;
  try {
    response = await fetch(AI_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.apiKey}`,
        'Content-Type': 'application/json',
        'X-OpenRouter-Title': 'FinanceHub',
      },
      body: JSON.stringify({
        model: settings.model || AI_DEFAULT_MODEL,
        temperature: 0.2,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user },
        ],
      }),
    });
  } catch {
    throw new Error('Could not reach OpenRouter from this app. Check the connection and try again.');
  }
  if (!response.ok) {
    const detail = (await response.text()).replace(/\s+/g, ' ').slice(0, 200);
    throw new Error(`OpenRouter returned ${response.status}${detail ? `: ${detail}` : ''}`);
  }
  const payload = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('OpenRouter returned no message.');
  const guess = parseGuessReply(content, { categories: request.categories, accounts: request.accounts });
  if (!guess) throw new Error('The model did not return usable suggestions.');
  return guess;
}
