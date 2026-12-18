/**
 * Turn the lines of a bank statement into rows the review grid can hold.
 *
 * UK statements put the date first and the money last: one amount for a simple
 * list, "paid out / paid in" for two columns, and a running balance after those.
 * The description sits between them. This module reads that shape, keeps pence
 * as integers with money out negative, and says plainly why it found nothing
 * rather than inventing rows.
 */

export interface StatementRow {
  /** ISO date, `YYYY-MM-DD`. */
  date: string;
  description: string;
  /** Money out is negative, money in positive, in whole pence. */
  amountPence: number;
  /** The running balance the statement printed, when it printed one. */
  balancePence: number | null;
}

export interface StatementParse {
  rows: StatementRow[];
  skipped: number;
  /** Plain English, set only when no row was found. */
  reason: string;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Words that show money coming in when the statement prints no sign. */
const CREDIT_WORDS = /\b(salary|wages|refund|credit|interest|dividend|in\b|received|reimburs|cashback|transfer in|paid in)\b/i;

/**
 * Starling prints its own category just before the amount, so a row reads
 * `ZILCH TESCO SHOPPING Shopping +£1.00 +£2.00`. These names come off the
 * description; a merchant that ends in one of them keeps it (see `stripCategory`).
 */
const TRAILING_CATEGORIES = [
  'bills and services', 'eating out', 'personal care', 'shopping', 'payments', 'income',
  'gambling', 'groceries', 'transport', 'entertainment', 'holidays', 'transfers', 'bills',
  'charity', 'family', 'cash',
];

function isoDate(year: number, month: number, day: number): string {
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return '';
  const full = year < 100 ? 2000 + year : year;
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  const value = `${String(full).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const check = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(check.getTime()) && check.toISOString().slice(0, 10) === value ? value : '';
}

/** The date at the start of a line, in the four shapes banks print. */
export function leadingDate(line: string): { date: string; rest: string } | null {
  const text = line.replace(/^\s+/, '');
  // The date can touch the next column, so the check is "no more digits" rather
  // than a word break: `01/12/2026Card Subscription` still starts with a date.
  const numeric = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(?!\d)/.exec(text);
  if (numeric) {
    const first = Number(numeric[1]);
    const second = Number(numeric[2]);
    // Day first is the UK habit; a value over 12 can only be a day.
    const date = second > 12 ? isoDate(Number(numeric[3]), first, second) : isoDate(Number(numeric[3]), second, first);
    if (date) return { date, rest: text.slice(numeric[0].length) };
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?!\d)/.exec(text);
  if (iso) {
    const date = isoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (date) return { date, rest: text.slice(iso[0].length) };
  }
  const named = /^(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?[\s-]+(\d{2,4})\b/.exec(text);
  if (named) {
    const month = MONTHS.indexOf(named[2].slice(0, 3).toLowerCase()) + 1;
    const date = month ? isoDate(Number(named[3]), month, Number(named[1])) : '';
    if (date) return { date, rest: text.slice(named[0].length) };
  }
  return null;
}

/** `£1,234.56`, `-12.34`, `12.34-`, `(12.34)` — anything that reads as money. */
export function moneyPence(token: string): number | null {
  const clean = token.replace(/[£$€\s]/g, '');
  const negative = /^\(.*\)$/.test(clean) || clean.endsWith('-') || clean.startsWith('-');
  // A printed plus is a sign, not a digit: `+£306.80` is money in.
  const digits = clean.replace(/[()]/g, '').replace(/^[+-]/, '').replace(/-$/, '').replace(/-/, '');
  // Two decimals are what make it money; a bare number is a column index or a
  // code, not an amount.
  if (!/^\d{1,3}(,\d{3})*\.\d{2}$/.test(digits) && !/^\d+\.\d{2}$/.test(digits)) return null;
  const value = Math.round(Number(digits.replace(/,/g, '')) * 100);
  if (!Number.isFinite(value)) return null;
  return negative ? -value : value;
}

/** Money at the very end of the text, whether or not a space comes before it. */
const MONEY_AT_END = /(\(?[-+]?[£$€]?\d{1,3}(?:,\d{3})*\.\d{2}\)?-?)$/;

/**
 * The money tokens at the end of the line, last one first: `+£306.80 +£682.09`
 * gives its balance and then its value. A PDF that draws each cell on its own
 * leaves no space between the columns, so the match does not need one.
 */
function trailingMoney(text: string): { tokens: string[]; rest: string } {
  let rest = text.trimEnd();
  const tokens: string[] = [];
  while (tokens.length < 3) {
    const match = MONEY_AT_END.exec(rest);
    if (!match || moneyPence(match[1]) === null) break;
    tokens.unshift(match[1]);
    rest = rest.slice(0, match.index).trimEnd();
    if (rest === '') break;
  }
  return { tokens, rest };
}

/** Money anywhere on the line, for a row that has a footer after its amounts. */
const MONEY_ANYWHERE = /\(?[-+]?[£$€]?\d{1,3}(?:,\d{3})*\.\d{2}\)?-?/g;

/**
 * The last run of money on a line that has text after it, as the last row of a
 * page does when the bank's footer sits beside it. `null` when there is none.
 */
function moneyInLine(text: string): { tokens: string[]; rest: string } | null {
  const found = [...text.matchAll(MONEY_ANYWHERE)].filter((match) => moneyPence(match[0]) !== null);
  if (found.length === 0) return null;
  let first = found.length - 1;
  while (first > 0 && found.length - first < 3) {
    const before = found[first - 1];
    const gap = text.slice((before.index ?? 0) + before[0].length, found[first].index ?? 0);
    if (gap.trim() !== '') break;
    first -= 1;
  }
  return {
    tokens: found.slice(first, first + 3).map((match) => match[0]),
    rest: text.slice(0, found[first].index ?? 0),
  };
}

/** A token that prints its own sign: `-£6.10`, `+£306.80`, `12.34-`, `(45.00)`. */
function signedToken(token: string): boolean {
  return /^[-+(]/.test(token) || /-$/.test(token);
}

function stripCategory(text: string): string {
  const lower = text.toLowerCase();
  for (const name of TRAILING_CATEGORIES) {
    if (!lower.endsWith(name)) continue;
    const cut = text.slice(0, text.length - name.length);
    // Only when the name is its own word: `... STORES 478 Shopping` loses it,
    // `... Petty Cash` keeps it.
    if (cut === '' || /\s$/.test(cut)) return cut.trimEnd();
  }
  return text;
}

function tidyDescription(text: string): string {
  return stripCategory(text
    .replace(/[.·_]{3,}/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s\-·:]+|[\s\-·:]+$/g, '')
    .trim());
}

/**
 * Rows whose cells land on separate lines: a dated line keeps the lines under it
 * until an amount arrives, so `02/12/2026 Zable Cards` + `Bills And Services` +
 * `-£59.98` + `+£572.01` reads as one row.
 */
/** A line that carries nothing but money, as a statement's amount column does. */
function moneyOnly(text: string): boolean {
  const { tokens, rest } = trailingMoney(text);
  return tokens.length > 0 && rest === '';
}

function joinWrappedRows(lines: readonly string[]): string[] {
  const out: string[] = [];
  let pending: string | null = null;
  let absorbed = 0;
  for (const line of lines) {
    const text = line.trim();
    if (!text) continue;
    const startsRow = leadingDate(text) !== null;
    if (pending !== null) {
      const dated = leadingDate(pending);
      const money = dated ? trailingMoney(dated.rest).tokens : [];
      // Keep taking lines while the row still has no money, then only the lines
      // that are money alone: `-£59.98` and the balance under it.
      if (absorbed < 4 && !startsRow && (money.length === 0 || moneyOnly(text))) {
        pending = `${pending} ${text}`;
        absorbed += 1;
        continue;
      }
      out.push(pending);
      pending = null;
      absorbed = 0;
    }
    const dated = leadingDate(text);
    if (dated && trailingMoney(dated.rest).tokens.length === 0) {
      pending = text;
      absorbed = 0;
      continue;
    }
    out.push(text);
  }
  if (pending) out.push(pending);
  return out;
}

/**
 * Read the statement's rows. `skipped` counts the lines that carried neither a
 * date nor an amount: headers, footers and page numbers.
 */
export function parseStatementLines(lines: readonly string[]): StatementParse {
  const direct = readLines(lines);
  // Some statements draw a row in pieces, one cell per line, and a wrapped cell
  // splits one row while the others still read. Joining each dated line with the
  // lines under it finds those rows; the reading with more rows wins, and the
  // plain reading is kept on a tie.
  const wrapped = readLines(joinWrappedRows(lines));
  return wrapped.rows.length > direct.rows.length ? wrapped : direct;
}

/** A date where it starts a row: `01/12/2026`, `1-12-26` or `2026-12-01`. */
const DATE_AT = /\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}(?!\d)|\d{4}-\d{2}-\d{2}(?!\d)/g;

/**
 * A line that holds several rows, as a page drawn with no line breaks does. Only
 * three dates or more are split, so a reference date inside one description is
 * left where it is.
 */
function splitAtDates(line: string): string[] {
  const starts = [...line.matchAll(DATE_AT)].map((match) => match.index ?? 0);
  if (starts.length < 3) return [line];
  const parts: string[] = [];
  if (starts[0] > 0) parts.push(line.slice(0, starts[0]));
  for (let index = 0; index < starts.length; index += 1) {
    parts.push(line.slice(starts[index], starts[index + 1] ?? line.length));
  }
  return parts.filter((part) => part.trim().length > 0);
}

function readLines(input: readonly string[]): StatementParse {
  const rows: StatementRow[] = [];
  let skipped = 0;
  const lines = input.flatMap(splitAtDates);

  for (const line of lines) {
    if (!line.trim()) continue;
    const dated = leadingDate(line);
    if (!dated) { skipped += 1; continue; }
    const tail = trailingMoney(dated.rest);
    const inner = tail.tokens.length === 0 ? moneyInLine(dated.rest) : null;
    const { tokens, rest } = tail.tokens.length === 0 && inner ? inner : tail;
    if (tokens.length === 0) { skipped += 1; continue; }

    const description = tidyDescription(rest);
    if (!description) { skipped += 1; continue; }

    let out = 0;
    let incoming = 0;
    let balance: number | null = null;

    if (tokens.length === 1) {
      const value = moneyPence(tokens[0]) ?? 0;
      if (value < 0) out = -value;
      else if (CREDIT_WORDS.test(description)) incoming = value;
      else out = value;
    } else {
      const first = moneyPence(tokens[0]) ?? 0;
      const second = moneyPence(tokens[1]) ?? 0;
      if (tokens.length === 3) {
        // "paid out" then "paid in", then the running balance.
        out = Math.abs(first);
        incoming = Math.abs(second);
        balance = moneyPence(tokens[2]);
      } else if (signedToken(tokens[0]) || signedToken(tokens[1])) {
        // A signed value column, then the running balance. Starling's export
        // prints `-£6.10 +£675.99` for a card payment.
        if (first < 0) out = -first;
        else incoming = first;
        balance = second;
      } else {
        // Two unsigned columns are "paid out" then "paid in".
        out = Math.abs(first);
        incoming = Math.abs(second);
      }
    }

    const amountPence = incoming - out;
    if (amountPence === 0) { skipped += 1; continue; }
    rows.push({ date: dated.date, description, amountPence, balancePence: balance });
  }

  const reason = rows.length > 0
    ? ''
    : 'No dated rows with an amount were found. The statement may be a picture, or its amounts may sit in column order this reader does not know. Use the bank’s CSV export instead.';
  return { rows, skipped, reason };
}

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * The rows as CSV with a `Date,Description,Amount` header, so the existing CSV
 * path (dedupe, window, rules, staging) reads a statement exactly like an export.
 */
export function statementToCsv(rows: readonly StatementRow[]): string {
  const body = rows.map((row) => {
    const amount = (row.amountPence / 100).toFixed(2);
    return `${row.date},${csvCell(row.description)},${amount}`;
  });
  return ['Date,Description,Amount', ...body].join('\n') + '\n';
}

/** Does this file start like a PDF, whatever its name says? */
export function looksLikePdf(bytes: Uint8Array): boolean {
  const head = String.fromCharCode(...bytes.subarray(0, 5));
  return head === '%PDF-';
}
