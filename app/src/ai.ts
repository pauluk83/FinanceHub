import type { Dataset, Engine, Tx } from '../../core/engine';
import { lockCutoffFor } from '../../core/engine.ts';
import { savingsPlan } from '../../core/savingsPlan.ts';
import { safeToSpend } from '../../core/calendar.ts';
import { buildForecast } from '../../core/forecast.ts';
import { CAP_PRESETS, savedCaps } from '../../core/caps.ts';
import { ASSET_KINDS, type AssetKind } from '../../core/assets.ts';
import { EXPIRY_KINDS, newExpiryId, type ExpiryKind } from '../../core/billTimeline.ts';
import { normaliseCategory, normaliseTags } from '../../core/categories.ts';
import { isCalendarDate } from '../../core/dates.ts';
import { groupHolidayTrips, nightsBetween } from '../../core/holidays.ts';
import { addIncomePayment, storedPayments, type IncomeScheme } from '../../core/incomePlan.ts';
import { findTransferPartner } from '../../core/transfers.ts';
import { applyProviderPayment, PAYMENT_PLANS } from '../../core/providerBillLink.ts';
import { applyMonthlyPaymentChange } from '../../core/rent.ts';
import { providerKeyForSheetName, sheetNameForProviderKey } from './billSheets.ts';

/**
 * The shared half of FinanceHub's AI assistant.
 *
 * The agent itself is hosted on camelRun and reached through the app's own
 * same-origin /api/ai functions (see aiClient.ts and functions/_lib/camelrun.ts).
 * The key stays on the server, so nothing in this module holds or reads a key.
 *
 * The snapshot carries the whole budget (holidays, transactions, savings, debts,
 * settings and the rest) and every budget record can be added, updated or
 * deleted by an action the owner approves. Money stays in pence.
 */

export const AI_ACTION_TYPES = ['add', 'update', 'delete'] as const;
export type AiActionType = (typeof AI_ACTION_TYPES)[number];

export const AI_ENTITIES = [
  'settings',
  'account',
  'person',
  'card',
  'bill',
  'bill_change',
  'transaction',
  'income_payment',
  'income_source',
  'saving',
  'debt',
  'asset',
  'spending_cap',
  'category_target',
  'category',
  'expiry',
  'holiday',
  'month_lock',
  'provider',
] as const;
export type AiEntity = (typeof AI_ENTITIES)[number];

export interface AiAction {
  type: AiActionType;
  entity: AiEntity;
  /** Which record to change for update and delete. */
  match?: Record<string, unknown>;
  /** Values to set for add and update. */
  fields?: Record<string, unknown>;
}

export interface AiReply {
  reply: string;
  actions: AiAction[];
}

export interface AiApplyResult {
  ok: boolean;
  label?: string;
  view?: string;
  error?: string;
}

function localToday(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** A holiday row without its attachment bytes; the model only needs the file's name and size. */
function holidaySnapshot(ds: Dataset) {
  const result: Record<string, any[]> = {};
  for (const [year, rows] of Object.entries(ds.holidays ?? {})) {
    if (!Array.isArray(rows)) continue;
    result[year] = rows.map((row: any) => {
      if (!row || typeof row !== 'object') return row;
      const attachment = row.attachment && typeof row.attachment === 'object'
        ? { name: row.attachment.name, mime: row.attachment.mime, size: row.attachment.size }
        : undefined;
      const { attachment: _stripped, ...rest } = row;
      return attachment ? { ...rest, attachment } : rest;
    });
  }
  return result;
}

/** A transaction with its empty optional fields left out so the snapshot stays compact. */
function transactionSnapshot(tx: Tx) {
  const row: Record<string, unknown> = {
    row: tx.row,
    date: tx.date,
    account: tx.account,
    type: tx.type,
    amountPence: tx.amountPence,
    comments: tx.comments,
  };
  if (tx.status) row.status = tx.status;
  if (tx.budgetTreatment) row.budgetTreatment = tx.budgetTreatment;
  if (tx.category) row.category = tx.category;
  if (tx.tags && tx.tags.length) row.tags = tx.tags;
  for (const key of ['starlingFunded', 'starlingPosted', 'autoBill', 'cleared'] as const) {
    if (tx[key] !== undefined) row[key] = tx[key];
  }
  if (tx.billKey) row.billKey = tx.billKey;
  if (tx.reconciledAt) row.reconciledAt = tx.reconciledAt;
  if (tx.importBatchId) row.importBatchId = tx.importBatchId;
  if (tx.mergedIntoRow !== undefined) row.mergedIntoRow = tx.mergedIntoRow;
  if (tx.mergedFromPence !== undefined) row.mergedFromPence = tx.mergedFromPence;
  if (tx.mergedAt) row.mergedAt = tx.mergedAt;
  return row;
}

/**
 * A complete view of the budget for the model: every record the app can edit
 * plus the figures the brief and forecast use. Binary attachment data and
 * vault secrets are never part of the dataset or this snapshot.
 */
export function budgetSnapshot(ds: Dataset, engine: Engine, year: number, month: number) {
  const payments = [
    ...storedPayments(ds, 'pip').map((payment) => ({ scheme: 'pip' as const, ...payment })),
    ...storedPayments(ds, 'uc').map((payment) => ({ scheme: 'uc' as const, ...payment })),
  ].sort((left, right) => left.date.localeCompare(right.date) || left.scheme.localeCompare(right.scheme));
  return {
    today: localToday(),
    asOfDate: ds.settings.asOfDate,
    targetYear: ds.settings.targetYear,
    primaryAccount: ds.settings.primaryAccount ?? '',
    settings: { ...ds.settings },
    accounts: ds.accounts.map((account) => ({ ...account })),
    cards: ds.cards.map((card) => ({ ...card })),
    people: ds.people.map((person) => ({ ...person })),
    bills: ds.bills.map((bill) => ({ ...bill })),
    billChanges: (ds.billChanges ?? []).map((change) => ({ ...change })),
    incomeSchedules: {
      pip: (ds.incomeSchedules?.pip ?? []).map((row) => ({ ...row })),
      uc: (ds.incomeSchedules?.uc ?? []).map((row) => ({ ...row })),
    },
    incomePayments: payments,
    incomeSources: (ds.incomeSources ?? []).map((source) => ({ ...source })),
    regularIncome: (ds.incomeSources ?? [])
      .filter((source) => source.active !== false && Number(source.amountPence) > 0)
      .map((source) => ({ name: source.name, amountPence: source.amountPence, payDay: source.payDay })),
    transactions: ds.transactions.map(transactionSnapshot),
    savings: (ds.savings ?? []).map((account) => ({ ...account })),
    debts: (ds.debts ?? []).map((debt) => ({ ...debt })),
    assets: (ds.assets ?? []).map((asset) => ({ ...asset })),
    holidays: holidaySnapshot(ds),
    monthLocks: ds.monthLocks ?? {},
    providers: ds.providers ?? {},
    spendingCaps: savedCaps(ds),
    spendingCapPresets: CAP_PRESETS.map((preset) => ({
      id: preset.id,
      label: preset.label,
      description: preset.description,
      defaultPence: preset.defaultPence,
    })),
    categoryTargets: { ...(ds.categoryTargets ?? {}) },
    categories: [...(ds.categories ?? [])],
    expiries: (ds.expiries ?? []).map((expiry) => ({ ...expiry })),
    safeToSpend: safeToSpend(ds, engine, ds.settings.asOfDate),
    forecast: (() => {
      try {
        const forecast = buildForecast(ds, engine);
        return {
          through: forecast.through,
          startPence: forecast.startPence,
          endPence: forecast.endPence,
          endSavingsPence: forecast.endSavingsPence,
          endPositionPence: forecast.endPositionPence,
          lowestPence: forecast.lowestPence,
          lowestKey: forecast.lowestKey,
          monthsNegative: forecast.monthsNegative,
          totalIncomePence: forecast.totalIncomePence,
          totalOutgoPence: forecast.totalOutgoPence,
          months: forecast.months.map((entry) => ({
            key: entry.key,
            incomePence: entry.incomePence,
            billsPence: entry.billsPence,
            debtPence: entry.debtPence,
            savingsPence: entry.savingsPence,
            closingPence: entry.closingPence,
            positionPence: entry.positionPence,
          })),
          notes: forecast.notes,
        };
      } catch {
        return null;
      }
    })(),
    view: engine.dashboard(year, month),
    plan: savingsPlan(ds, engine, year, month),
  };
}

// ---------------------------------------------------------------------------
// Parsing and describing actions
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseAction(raw: unknown): AiAction | null {
  if (!isPlainObject(raw)) return null;
  const type = String(raw.type ?? '').trim().toLowerCase() as AiActionType;
  const entity = String(raw.entity ?? '').trim().toLowerCase() as AiEntity;
  if (!AI_ACTION_TYPES.includes(type) || !AI_ENTITIES.includes(entity)) return null;
  const match = raw.match === undefined ? undefined : isPlainObject(raw.match) ? raw.match : null;
  const fields = raw.fields === undefined ? undefined : isPlainObject(raw.fields) ? raw.fields : null;
  if (match === null || fields === null) return null;

  if (type === 'add') {
    if (entity === 'settings' || entity === 'provider' || entity === 'month_lock') return null;
    if (!fields || Object.keys(fields).length === 0) return null;
    return { type, entity, fields };
  }
  if (type === 'update') {
    if (!fields || Object.keys(fields).length === 0) return null;
    if (entity === 'settings') return { type, entity, ...(match && Object.keys(match).length > 0 ? { match } : {}), fields };
    if (!match || Object.keys(match).length === 0) return null;
    return { type, entity, match, fields };
  }
  if (!match || Object.keys(match).length === 0) return null;
  return { type, entity, match };
}

/**
 * Models are asked for `{"reply": "...", "actions": []}`, sometimes inside a
 * code fence. If the body is not usable JSON the whole answer is shown as the
 * reply, so a chat answer never disappears because of formatting.
 */
export function parseAssistantReply(content: string): AiReply {
  const trimmed = content.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  const candidate = fenced ?? (start >= 0 && end > start ? trimmed.slice(start, end + 1) : '');

  if (candidate) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      const reply = typeof parsed.reply === 'string' ? parsed.reply.trim() : '';
      const actions = Array.isArray(parsed.actions)
        ? parsed.actions.map(parseAction).filter((action): action is AiAction => action !== null)
        : [];
      if (reply || actions.length) return { reply: reply || 'Here is the change I suggest.', actions };
    } catch {
      // fall through to plain text
    }
  }

  return { reply: trimmed, actions: [] };
}

function gbp(pence: number): string {
  const value = Math.round(pence);
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  return `${sign}£${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

const ENTITY_LABELS: Record<AiEntity, string> = {
  settings: 'budget settings',
  account: 'account',
  person: 'person',
  card: 'card',
  bill: 'bill',
  bill_change: 'bill change',
  transaction: 'transaction',
  income_payment: 'income payment',
  income_source: 'income source',
  saving: 'savings account',
  debt: 'debt',
  asset: 'asset',
  spending_cap: 'spending cap',
  category_target: 'category target',
  category: 'category',
  expiry: 'expiry',
  holiday: 'holiday',
  month_lock: 'month lock',
  provider: 'provider',
};

function actionSubject(action: AiAction): string {
  const fields = action.fields ?? {};
  const match = action.match ?? {};
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = key in fields ? fields[key] : key in match ? match[key] : undefined;
      if (value !== undefined && value !== null && String(value).trim() !== '') return String(value);
    }
    return '';
  };
  switch (action.entity) {
    case 'settings':
      return 'budget settings';
    case 'transaction': {
      const row = pick('row');
      const comment = pick('comments', 'description');
      return `transaction${row ? ` #${row}` : ''}${comment ? ` “${comment}”` : ''}`;
    }
    case 'income_payment': {
      const scheme = pick('scheme');
      const date = pick('date');
      return `${scheme ? scheme.toUpperCase() : 'income'} payment${date ? ` ${date}` : ''}`;
    }
    case 'spending_cap':
      return `spending cap ${pick('id', 'label')}`;
    case 'category_target':
      return `target ${pick('category')}`;
    case 'month_lock':
      return `month ${pick('month', 'key')}`;
    case 'provider':
      return `provider ${pick('key', 'id')}`;
    case 'bill_change':
      return `bill change for ${pick('bill')}`;
    case 'holiday':
      return `holiday “${pick('event')}”${pick('start') ? ` (${pick('start')})` : ''}`;
    default: {
      const name = pick('name', 'shortName', 'label', 'category');
      const id = pick('id');
      const label = ENTITY_LABELS[action.entity];
      if (name) return `${label} “${name}”`;
      if (id) return `${label} ${id}`;
      return label;
    }
  }
}

function describeFieldValue(key: string, value: unknown): string {
  if (value === null || value === '') return '(cleared)';
  if (key.endsWith('Pence') && typeof value === 'number') return gbp(value);
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  return String(value);
}

/** A short line for the approval card and the saved notice. */
export function describeAiAction(action: AiAction): string {
  const subject = actionSubject(action);
  if (action.type === 'add' && action.fields) {
    const fields = action.fields;
    if (action.entity === 'holiday') {
      const range = [String(fields.start ?? ''), fields.end ? `to ${String(fields.end)}` : ''].filter(Boolean).join(' ');
      const total = typeof fields.totalPence === 'number' ? ` — ${gbp(fields.totalPence)}` : '';
      const kind = fields.costLine === true || fields.nights === '-' ? 'cost line' : 'trip';
      return `Add holiday ${kind} “${String(fields.event ?? '')}”${range ? ` — ${range}` : ''}${total}`;
    }
    if (action.entity === 'transaction') {
      const amount = typeof fields.amountPence === 'number' ? gbp(fields.amountPence) : '';
      return `Add ${String(fields.type ?? fields.kind ?? '').toLowerCase()} “${String(fields.comments ?? fields.description ?? '')}” — ${amount} on ${String(fields.date ?? '')} from ${String(fields.account ?? '')}`;
    }
    if (action.entity === 'bill') {
      const amount = typeof fields.amountPence === 'number' ? gbp(fields.amountPence) : '';
      return `Add bill “${String(fields.name ?? '')}” — ${amount}, due day ${String(fields.dueDay ?? '')}${fields.account ? `, paid from ${String(fields.account)}` : ''}`;
    }
    return `Add ${subject}`;
  }
  if (action.type === 'update' && action.fields) {
    const changes = Object.entries(action.fields)
      .map(([key, value]) => `${key} ${describeFieldValue(key, value)}`)
      .join(', ');
    return `Update ${subject} — ${changes}`;
  }
  return `Delete ${subject}`;
}

// ---------------------------------------------------------------------------
// Applying actions
// ---------------------------------------------------------------------------

class ActionError extends Error {}

function fail(message: string): never {
  throw new ActionError(message);
}

const lower = (value: string) => value.trim().toLocaleLowerCase('en-GB');
const has = (record: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(record, key);

function textOf(value: unknown, label: string, max = 200): string {
  if (typeof value !== 'string') fail(`${label} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > max) fail(`${label} is too long.`);
  return trimmed;
}

function requiredTextOf(value: unknown, label: string, max = 200): string {
  const text = textOf(value, label, max);
  if (!text) fail(`${label} is missing.`);
  return text;
}

function boolOf(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') fail(`${label} must be true or false.`);
  return value;
}

function numberOf(value: unknown, label: string): number {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number)) fail(`${label} must be a number.`);
  return number;
}

function penceOf(value: unknown, label: string, min = 0): number {
  const pence = Math.round(numberOf(value, label));
  if (pence < min) fail(min <= 0 ? `${label} cannot be negative.` : `${label} must be above zero.`);
  return pence;
}

function dayOf(value: unknown, label: string): number {
  const day = Math.round(numberOf(value, label));
  if (day < 1 || day > 31) fail(`${label} must be a day from 1 to 31.`);
  return day;
}

function dateOf(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!isCalendarDate(text)) fail(`${label} must be a date in YYYY-MM-DD form.`);
  return text;
}

function dateOrEmpty(value: unknown, label: string): string {
  if (value === null || (typeof value === 'string' && value.trim() === '')) return '';
  return dateOf(value, label);
}

function allowFields(fields: Record<string, unknown>, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(fields)) {
    if (!allowed.includes(key)) fail(`${label} has no field “${key}”.`);
  }
}

function allowMatch(match: Record<string, unknown>, allowed: readonly string[], label: string): void {
  if (Object.keys(match).length === 0) fail(`Say which ${label} to use.`);
  for (const key of Object.keys(match)) {
    if (!allowed.includes(key)) fail(`“${key}” cannot be used to find a ${label}.`);
  }
}

function uniqueId(prefix: string, used: Set<string>): string {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const id = `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    if (!used.has(id)) return id;
  }
  return `${prefix}_${Date.now().toString(36)}`;
}

function nameTaken(
  ds: Dataset,
  name: string,
  except?: { account?: unknown; person?: unknown; card?: unknown },
): boolean {
  const key = lower(name);
  return ds.accounts.some((account) => account !== except?.account && lower(account.name) === key)
    || ds.people.some((person) => person !== except?.person && lower(person.shortName) === key)
    || ds.cards.some((card) => card !== except?.card && lower(card.name) === key);
}

function resolveLedgerAccount(ds: Dataset, value: unknown): string {
  const name = requiredTextOf(value, 'The account', 80);
  const pool = [
    ...ds.accounts.map((account) => account.name),
    ...ds.cards.map((card) => card.name),
    ...ds.people.map((person) => person.shortName),
  ];
  const found = pool.find((entry) => lower(entry) === lower(name));
  if (!found) fail(`No bank account, card or person called “${name}”.`);
  return found;
}

function resolveBankAccount(ds: Dataset, value: unknown, label = 'The account'): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) return '';
  const found = ds.accounts.find((account) => lower(account.name) === lower(name));
  if (!found) fail(`No bank account called “${name}”.`);
  return found.name;
}

function findByName<T extends { name: string }>(list: T[], wanted: unknown, label: string): { item: T; index: number } {
  const name = requiredTextOf(wanted, `The ${label} name`, 120);
  const index = list.findIndex((entry) => lower(entry.name) === lower(name));
  if (index < 0) fail(`No ${label} called “${name}”.`);
  return { item: list[index], index };
}

function findByIdOrName<T extends { id: string; name: string }>(
  list: T[],
  match: Record<string, unknown>,
  label: string,
): { item: T; index: number } {
  allowMatch(match, ['id', 'name'], label);
  if (has(match, 'id')) {
    const id = requiredTextOf(match.id, `The ${label} id`);
    const index = list.findIndex((entry) => entry.id === id);
    if (index < 0) fail(`No ${label} with id “${id}”.`);
    return { item: list[index], index };
  }
  const name = requiredTextOf(match.name, `The ${label} name`, 120);
  const matches = list.map((item, index) => ({ item, index })).filter(({ item }) => lower(item.name) === lower(name));
  if (matches.length === 0) fail(`No ${label} called “${name}”.`);
  if (matches.length > 1) fail(`More than one ${label} is called “${name}” — use its id.`);
  return matches[0];
}

// --- settings ---

const SETTINGS_FIELDS = ['targetYear', 'startMonth', 'currency', 'monthsInYear', 'asOfDate', 'lockCutoff', 'anchorDate', 'primaryAccount'] as const;

function applySettings(ds: Dataset, fields: Record<string, unknown>) {
  allowFields(fields, SETTINGS_FIELDS, 'Budget settings');
  if (Object.keys(fields).length === 0) fail('Say which setting to change.');
  const changes: string[] = [];
  if (has(fields, 'targetYear')) {
    const year = Math.round(numberOf(fields.targetYear, 'The target year'));
    if (year < 2000 || year > 2100) fail('The target year must be between 2000 and 2100.');
    ds.settings.targetYear = year;
    changes.push(`target year ${year}`);
  }
  if (has(fields, 'startMonth')) {
    const month = Math.round(numberOf(fields.startMonth, 'The start month'));
    if (month < 1 || month > 12) fail('The start month must be from 1 to 12.');
    ds.settings.startMonth = month;
    changes.push(`start month ${month}`);
  }
  if (has(fields, 'monthsInYear')) {
    const months = Math.round(numberOf(fields.monthsInYear, 'Months in year'));
    if (months < 1 || months > 12) fail('Months in year must be from 1 to 12.');
    ds.settings.monthsInYear = months;
    changes.push(`months in year ${months}`);
  }
  if (has(fields, 'currency')) {
    const currency = requiredTextOf(fields.currency, 'The currency', 4);
    ds.settings.currency = currency;
    changes.push(`currency ${currency}`);
  }
  if (has(fields, 'asOfDate')) {
    const asOf = dateOf(fields.asOfDate, 'The As-Of date');
    ds.settings.asOfDate = asOf;
    changes.push(`As-Of date ${asOf}`);
  }
  if (has(fields, 'lockCutoff')) {
    ds.settings.lockCutoff = dateOf(fields.lockCutoff, 'The lock cutoff');
    changes.push(`lock cutoff ${ds.settings.lockCutoff}`);
  } else if (has(fields, 'asOfDate')) {
    ds.settings.lockCutoff = lockCutoffFor(ds.settings.asOfDate);
    changes.push(`lock cutoff ${ds.settings.lockCutoff}`);
  }
  if (has(fields, 'anchorDate')) {
    ds.settings.anchorDate = dateOf(fields.anchorDate, 'The anchor date');
    changes.push(`anchor date ${ds.settings.anchorDate}`);
  }
  if (has(fields, 'primaryAccount')) {
    const wanted = textOf(fields.primaryAccount, 'The main account', 120);
    if (!wanted) {
      delete ds.settings.primaryAccount;
      changes.push('main account cleared');
    } else {
      const found = ds.accounts.find((account) => lower(account.name) === lower(wanted));
      if (!found) fail(`No bank account called “${wanted}”.`);
      ds.settings.primaryAccount = found.name;
      changes.push(`main account ${found.name}`);
    }
  }
  return { label: `Budget settings updated — ${changes.join(', ')}`, view: 'Settings' };
}

// --- accounts, people, cards ---

const ACCOUNT_FIELDS = ['name', 'openingPence', 'targetPence', 'active', 'excludeFromNetWorth', 'excludeFromSafeToSpend'] as const;

function applyAccount(ds: Dataset, type: AiActionType, match: Record<string, unknown>, fields: Record<string, unknown>) {
  if (type === 'add') {
    allowFields(fields, ACCOUNT_FIELDS, 'A bank account');
    const name = requiredTextOf(fields.name, 'The account name', 80);
    if (nameTaken(ds, name)) fail(`The name “${name}” is already used by an account, person or card.`);
    ds.accounts.push({
      name,
      openingPence: has(fields, 'openingPence') ? Math.round(numberOf(fields.openingPence, 'The opening balance')) : 0,
      targetPence: has(fields, 'targetPence') ? penceOf(fields.targetPence, 'The target') : 0,
      sortOrder: ds.accounts.length + 1,
      active: has(fields, 'active') ? boolOf(fields.active, 'Active') : true,
      ...(has(fields, 'excludeFromNetWorth') ? { excludeFromNetWorth: boolOf(fields.excludeFromNetWorth, 'Exclude from net worth') } : {}),
      ...(has(fields, 'excludeFromSafeToSpend') ? { excludeFromSafeToSpend: boolOf(fields.excludeFromSafeToSpend, 'Exclude from safe to spend') } : {}),
    });
    return { label: `${name} added to Bank accounts`, view: 'Accounts' };
  }
  allowMatch(match, ['name', 'account'], 'bank account');
  const { item: account } = findByName(ds.accounts, match.name ?? match.account, 'bank account');
  if (type === 'delete') {
    if (ds.accounts.length <= 1) fail('Keep at least one bank account.');
    const others = ds.accounts.filter((entry) => entry !== account);
    const primary = ds.settings.primaryAccount || ds.accounts[0]?.name || '';
    const destination = account.name === primary
      ? others[0].name
      : ds.accounts.some((entry) => entry !== account && entry.name === primary)
        ? primary
        : others[0].name;
    const moved = ds.transactions.filter((tx) => tx.account === account.name).length;
    for (const tx of ds.transactions) if (tx.account === account.name) tx.account = destination;
    for (const bill of ds.bills) if (bill.account === account.name) bill.account = destination;
    ds.accounts = others;
    if (ds.settings.primaryAccount === account.name) ds.settings.primaryAccount = destination;
    return {
      label: `${account.name} removed${moved ? ` — ${moved} transaction${moved === 1 ? '' : 's'} moved to ${destination}` : ''}`,
      view: 'Accounts',
    };
  }
  allowFields(fields, ACCOUNT_FIELDS, 'A bank account');
  if (Object.keys(fields).length === 0) fail('Say what to change on the account.');
  if (has(fields, 'name')) {
    const next = requiredTextOf(fields.name, 'The account name', 80);
    if (lower(next) !== lower(account.name)) {
      if (nameTaken(ds, next, { account })) fail(`The name “${next}” is already used by an account, person or card.`);
      const old = account.name;
      account.name = next;
      for (const tx of ds.transactions) if (tx.account === old) tx.account = next;
      for (const bill of ds.bills) if (bill.account === old) bill.account = next;
      if (ds.settings.primaryAccount === old) ds.settings.primaryAccount = next;
    }
  }
  if (has(fields, 'openingPence')) account.openingPence = Math.round(numberOf(fields.openingPence, 'The opening balance'));
  if (has(fields, 'targetPence')) account.targetPence = penceOf(fields.targetPence, 'The target');
  if (has(fields, 'active')) account.active = boolOf(fields.active, 'Active');
  if (has(fields, 'excludeFromNetWorth')) account.excludeFromNetWorth = boolOf(fields.excludeFromNetWorth, 'Exclude from net worth');
  if (has(fields, 'excludeFromSafeToSpend')) account.excludeFromSafeToSpend = boolOf(fields.excludeFromSafeToSpend, 'Exclude from safe to spend');
  return { label: `${account.name} updated in Bank accounts`, view: 'Accounts' };
}

const PERSON_FIELDS = ['shortName', 'fullName', 'openingPence', 'active', 'trackOwed'] as const;

function applyPerson(ds: Dataset, type: AiActionType, match: Record<string, unknown>, fields: Record<string, unknown>) {
  if (type === 'add') {
    allowFields(fields, PERSON_FIELDS, 'A person');
    const shortName = requiredTextOf(fields.shortName, 'The short name', 60);
    if (nameTaken(ds, shortName)) fail(`The name “${shortName}” is already used by an account, person or card.`);
    ds.people.push({
      shortName,
      fullName: has(fields, 'fullName') ? textOf(fields.fullName, 'The full name', 120) || shortName : shortName,
      openingPence: has(fields, 'openingPence') ? Math.round(numberOf(fields.openingPence, 'The opening balance')) : 0,
      sortOrder: ds.people.length + 1,
      active: has(fields, 'active') ? boolOf(fields.active, 'Active') : true,
      ...(has(fields, 'trackOwed') ? { trackOwed: boolOf(fields.trackOwed, 'Track owed') } : {}),
    });
    return { label: `${shortName} added to People`, view: 'People' };
  }
  allowMatch(match, ['shortName', 'name'], 'person');
  const wanted = requiredTextOf(match.shortName ?? match.name, 'The person short name', 60);
  const record = ds.people.find((entry) => lower(entry.shortName) === lower(wanted));
  if (!record) fail(`No person called “${wanted}”.`);
  if (type === 'delete') {
    ds.people = ds.people.filter((entry) => entry !== record);
    return { label: `${record.shortName} removed from People`, view: 'People' };
  }
  allowFields(fields, PERSON_FIELDS, 'A person');
  if (Object.keys(fields).length === 0) fail('Say what to change on the person.');
  if (has(fields, 'shortName')) {
    const next = requiredTextOf(fields.shortName, 'The short name', 60);
    if (lower(next) !== lower(record.shortName)) {
      if (nameTaken(ds, next, { person: record })) fail(`The name “${next}” is already used by an account, person or card.`);
      const old = record.shortName;
      record.shortName = next;
      for (const tx of ds.transactions) if (tx.account === old) tx.account = next;
    }
  }
  if (has(fields, 'fullName')) record.fullName = textOf(fields.fullName, 'The full name', 120) || record.shortName;
  if (has(fields, 'openingPence')) record.openingPence = Math.round(numberOf(fields.openingPence, 'The opening balance'));
  if (has(fields, 'active')) record.active = boolOf(fields.active, 'Active');
  if (has(fields, 'trackOwed')) record.trackOwed = boolOf(fields.trackOwed, 'Track owed');
  return { label: `${record.shortName} updated in People`, view: 'People' };
}

const CARD_FIELDS = ['name', 'limitPence', 'openingPence', 'active'] as const;

function applyCard(ds: Dataset, type: AiActionType, match: Record<string, unknown>, fields: Record<string, unknown>) {
  if (type === 'add') {
    allowFields(fields, CARD_FIELDS, 'A card');
    const name = requiredTextOf(fields.name, 'The card name', 80);
    if (nameTaken(ds, name)) fail(`The name “${name}” is already used by an account, person or card.`);
    ds.cards.push({
      name,
      limitPence: has(fields, 'limitPence') ? penceOf(fields.limitPence, 'The limit') : 0,
      openingPence: has(fields, 'openingPence') ? Math.round(numberOf(fields.openingPence, 'The opening balance')) : 0,
      sortOrder: ds.cards.length + 1,
      active: has(fields, 'active') ? boolOf(fields.active, 'Active') : true,
    });
    return { label: `${name} added to Cards`, view: 'Cards' };
  }
  allowMatch(match, ['name'], 'card');
  const { item: card } = findByName(ds.cards, match.name, 'card');
  if (type === 'delete') {
    const used = ds.transactions.filter((tx) => tx.account === card.name).length;
    if (used > 0) fail(`${card.name} has ${used} transactions — set active to false instead.`);
    ds.cards = ds.cards.filter((entry) => entry !== card);
    return { label: `${card.name} removed from Cards`, view: 'Cards' };
  }
  allowFields(fields, CARD_FIELDS, 'A card');
  if (Object.keys(fields).length === 0) fail('Say what to change on the card.');
  if (has(fields, 'name')) {
    const next = requiredTextOf(fields.name, 'The card name', 80);
    if (lower(next) !== lower(card.name)) {
      if (nameTaken(ds, next, { card })) fail(`The name “${next}” is already used by an account, person or card.`);
      const old = card.name;
      card.name = next;
      for (const tx of ds.transactions) if (tx.account === old) tx.account = next;
      for (const bill of ds.bills) if (bill.account === old) bill.account = next;
    }
  }
  if (has(fields, 'limitPence')) card.limitPence = penceOf(fields.limitPence, 'The limit');
  if (has(fields, 'openingPence')) card.openingPence = Math.round(numberOf(fields.openingPence, 'The opening balance'));
  if (has(fields, 'active')) card.active = boolOf(fields.active, 'Active');
  return { label: `${card.name} updated in Cards`, view: 'Cards' };
}

// --- bills and bill changes ---

const BILL_FIELDS = ['name', 'amountPence', 'dueDay', 'account', 'paymentMethod', 'linkedSheet', 'frequency', 'active', 'effectiveFrom'] as const;

/** The provider plan behind a bill: its own providerKey, else the sheet it is linked to. */
function linkedProviderKey(ds: Dataset, bill: { providerKey?: string; linkedSheet?: string }): string | undefined {
  const direct = typeof bill.providerKey === 'string' && ds.providers?.[bill.providerKey] ? bill.providerKey : '';
  if (direct) return direct;
  const key = providerKeyForSheetName(String(bill.linkedSheet ?? '').trim());
  return key && ds.providers?.[key] ? key : undefined;
}

function linkedBillName(ds: Dataset, key: string): string | undefined {
  const sheet = sheetNameForProviderKey(key);
  return ds.bills.find((bill: any) => bill.providerKey === key || (sheet && bill.linkedSheet === sheet))?.name;
}

function asOfPlanMonth(ds: Dataset): { year: number; month: number } {
  const raw = String(ds.settings?.asOfDate ?? '');
  const date = isCalendarDate(raw) ? raw : '2026-01-01';
  return { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) };
}

function monthEndDate(year: number, month: number): string {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
}

/** Record a dated amount change on a bill from the As-Of month, as the Bills plan does. */
function addPlanAmountChange(ds: Dataset, billName: string, amountPence: number, note: string): string {
  const { year, month } = asOfPlanMonth(ds);
  const monthKey = `${year}-${String(month).padStart(2, '0')}`;
  const appliesFrom = `${monthKey}-01`;
  const appliesTo = amountPence === 0 ? monthEndDate(year, month) : '';
  ds.billChanges = ds.billChanges ?? [];
  const same = ds.billChanges.find((change) => change.bill === billName
    && change.appliesFrom === appliesFrom
    && change.amountOverridePence !== null && change.amountOverridePence !== undefined);
  if (same) {
    same.amountOverridePence = amountPence;
    same.appliesTo = appliesTo;
  } else {
    ds.billChanges.push({
      bill: billName,
      appliesFrom,
      appliesTo,
      amountOverridePence: amountPence,
      dueDateOverride: '',
      dueDayOverride: null,
      changeType: 'Amount change',
      note,
    });
  }
  return monthKey;
}

/**
 * Set a provider plan's monthly payment from the As-Of month through the same
 * helpers the provider screens use, so the ledger, the linked bill and the
 * forecast all show the new figure.
 */
function applyPlanMonthlyPayment(ds: Dataset, key: string, billName: string | undefined, amountPence: number): string {
  const { year, month } = asOfPlanMonth(ds);
  const monthKey = `${year}-${String(month).padStart(2, '0')}`;
  const from = `${monthKey}-01`;
  const bill = billName ?? linkedBillName(ds, key);
  const provider = ds.providers?.[key];
  if (PAYMENT_PLANS[key]) {
    if (!applyProviderPayment(ds, key, year, month, amountPence)) {
      fail(`The ${key} plan has no linked bill, so the payment could not be applied.`);
    }
    if (isPlainObject(provider)) provider.monthlyPaymentPence = amountPence;
    return monthKey;
  }
  if (key === 'rent' && amountPence > 0) {
    try {
      applyMonthlyPaymentChange(ds.providers![key] as any, String(ds.settings?.asOfDate ?? ''), amountPence, from);
    } catch (error) {
      fail(error instanceof Error ? error.message : 'The rent payment could not be changed.');
    }
    return monthKey;
  }
  if (!bill) fail(`The ${key} plan has no linked bill, so its monthly payment cannot be changed here.`);
  addPlanAmountChange(ds, bill, amountPence, 'Changed in the assistant');
  if (isPlainObject(provider)) provider.monthlyPaymentPence = amountPence;
  return monthKey;
}

function applyBill(ds: Dataset, type: AiActionType, match: Record<string, unknown>, fields: Record<string, unknown>) {
  if (type === 'add') {
    allowFields(fields, BILL_FIELDS, 'A bill');
    const name = requiredTextOf(fields.name, 'The bill name', 120);
    if (ds.bills.some((bill) => lower(bill.name) === lower(name))) fail(`A bill called “${name}” already exists.`);
    if (!has(fields, 'amountPence')) fail('The bill amount is missing.');
    if (!has(fields, 'dueDay')) fail('The due day is missing.');
    const amount = penceOf(fields.amountPence, 'The bill amount', 1);
    const due = dayOf(fields.dueDay, 'The due day');
    const account = has(fields, 'account')
      ? resolveBankAccount(ds, fields.account)
      : (ds.settings.primaryAccount || ds.accounts[0]?.name || '');
    ds.bills.push({
      name,
      amountPence: amount,
      baseAmountPence: amount,
      dueDay: due,
      baseDueDay: due,
      linkedSheet: has(fields, 'linkedSheet') ? textOf(fields.linkedSheet, 'The linked sheet', 80) : '',
      account,
      frequency: has(fields, 'frequency') ? textOf(fields.frequency, 'The frequency', 40) || 'Monthly' : 'Monthly',
      latestBalancePence: 0,
      latestPaymentPence: 0,
      sortOrder: ds.bills.length + 1,
      active: has(fields, 'active') ? boolOf(fields.active, 'Active') : true,
      effectiveFrom: has(fields, 'effectiveFrom') ? dateOrEmpty(fields.effectiveFrom, 'The effective-from date') : '',
      paymentMethod: has(fields, 'paymentMethod') ? textOf(fields.paymentMethod, 'The payment method', 40) || 'Direct Debit' : 'Direct Debit',
    });
    return { label: `${name} added to Bills`, view: 'Bills' };
  }
  allowMatch(match, ['name'], 'bill');
  const { item: bill } = findByName(ds.bills, match.name, 'bill');
  if (type === 'delete') {
    ds.bills = ds.bills.filter((entry) => entry !== bill);
    ds.billChanges = (ds.billChanges ?? []).filter((change) => change.bill !== bill.name);
    ds.transactions = ds.transactions.filter((tx) => !(tx.autoBill === true && (tx.billKey ?? '').startsWith(`${bill.name}|`)));
    return { label: `${bill.name} deleted from Bills`, view: 'Bills' };
  }
  allowFields(fields, BILL_FIELDS, 'A bill');
  if (Object.keys(fields).length === 0) fail('Say what to change on the bill.');
  const planKey = linkedProviderKey(ds, bill);
  let planNote = '';
  if (has(fields, 'name')) {
    const next = requiredTextOf(fields.name, 'The bill name', 120);
    if (lower(next) !== lower(bill.name)) {
      if (ds.bills.some((entry) => entry !== bill && lower(entry.name) === lower(next))) fail(`A bill called “${next}” already exists.`);
      const old = bill.name;
      bill.name = next;
      for (const change of ds.billChanges ?? []) if (change.bill === old) change.bill = next;
    }
  }
  if (has(fields, 'amountPence')) {
    if (planKey) {
      // A provider-linked bill reads its amount from the plan, so change the plan.
      const amount = penceOf(fields.amountPence, 'The bill amount', 0);
      const monthKey = applyPlanMonthlyPayment(ds, planKey, bill.name, amount);
      planNote = ` — ${bill.linkedSheet || planKey} plan amount ${gbp(amount)} from ${monthKey}`;
    } else {
      bill.amountPence = penceOf(fields.amountPence, 'The bill amount', 1);
      bill.baseAmountPence = bill.amountPence;
    }
  }
  if (has(fields, 'dueDay')) {
    bill.dueDay = dayOf(fields.dueDay, 'The due day');
    bill.baseDueDay = bill.dueDay;
  }
  if (has(fields, 'account')) bill.account = resolveBankAccount(ds, fields.account);
  if (has(fields, 'paymentMethod')) bill.paymentMethod = textOf(fields.paymentMethod, 'The payment method', 40) || 'Direct Debit';
  if (has(fields, 'linkedSheet')) bill.linkedSheet = textOf(fields.linkedSheet, 'The linked sheet', 80);
  if (has(fields, 'frequency')) bill.frequency = textOf(fields.frequency, 'The frequency', 40) || 'Monthly';
  if (has(fields, 'active')) bill.active = boolOf(fields.active, 'Active');
  if (has(fields, 'effectiveFrom')) bill.effectiveFrom = dateOrEmpty(fields.effectiveFrom, 'The effective-from date');
  return { label: `${bill.name} updated in Bills${planNote}`, view: 'Bills' };
}

const BILL_CHANGE_FIELDS = ['bill', 'appliesFrom', 'appliesTo', 'amountOverridePence', 'dueDateOverride', 'dueDayOverride', 'changeType', 'note', 'skip'] as const;

function findBillChange(ds: Dataset, match: Record<string, unknown>): { item: (typeof ds.billChanges)[number]; index: number } {
  allowMatch(match, ['bill', 'appliesFrom', 'appliesTo', 'changeType', 'note'], 'bill change');
  if (!has(match, 'bill') && !has(match, 'appliesFrom')) fail('Give at least the bill and appliesFrom date to find a bill change.');
  const wantedBill = has(match, 'bill') ? lower(requiredTextOf(match.bill, 'The bill name')) : null;
  const wantedFrom = has(match, 'appliesFrom') ? dateOrEmpty(match.appliesFrom, 'The applies-from date') : null;
  const matches = (ds.billChanges ?? [])
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => (
      (wantedBill === null || lower(item.bill) === wantedBill)
      && (wantedFrom === null || item.appliesFrom === wantedFrom)
      && (!has(match, 'appliesTo') || item.appliesTo === dateOrEmpty(match.appliesTo, 'The applies-to date'))
      && (!has(match, 'changeType') || item.changeType === String(match.changeType ?? '').trim())
      && (!has(match, 'note') || item.note === String(match.note ?? '').trim())
    ));
  if (matches.length === 0) fail('No bill change matches that record.');
  if (matches.length > 1) fail('More than one bill change matches — add appliesTo or changeType to choose one.');
  return matches[0];
}

function applyBillChange(ds: Dataset, type: AiActionType, match: Record<string, unknown>, fields: Record<string, unknown>) {
  if (type === 'add') {
    allowFields(fields, BILL_CHANGE_FIELDS, 'A bill change');
    const { item: bill } = findByName(ds.bills, fields.bill, 'bill');
    if (!has(fields, 'appliesFrom')) fail('The appliesFrom date is missing.');
    const appliesFrom = dateOf(fields.appliesFrom, 'The applies-from date');
    const appliesTo = has(fields, 'appliesTo') ? dateOrEmpty(fields.appliesTo, 'The applies-to date') : '';
    if (appliesTo && appliesTo < appliesFrom) fail('The applies-to date cannot be before the applies-from date.');
    const amountOverridePence = has(fields, 'amountOverridePence') && fields.amountOverridePence !== null
      ? penceOf(fields.amountOverridePence, 'The amount override')
      : null;
    const dueDateOverride = has(fields, 'dueDateOverride') ? dateOrEmpty(fields.dueDateOverride, 'The due-date override') : '';
    const dueDayOverride = has(fields, 'dueDayOverride') && fields.dueDayOverride !== null
      ? dayOf(fields.dueDayOverride, 'The due-day override')
      : null;
    const skip = has(fields, 'skip') ? boolOf(fields.skip, 'Skip') : false;
    const changeType = has(fields, 'changeType')
      ? textOf(fields.changeType, 'The change type', 40) || 'Change'
      : skip ? 'Stopped' : dueDateOverride ? 'One-off date' : amountOverridePence !== null ? 'Amount change' : 'Change';
    ds.billChanges = ds.billChanges ?? [];
    ds.billChanges.push({
      bill: bill.name,
      appliesFrom,
      appliesTo,
      amountOverridePence,
      dueDateOverride,
      dueDayOverride,
      changeType,
      note: has(fields, 'note') ? textOf(fields.note, 'The note', 300) : '',
      skip,
    });
    return { label: `Bill change for ${bill.name} added`, view: 'Bills' };
  }
  const { item: change } = findBillChange(ds, match);
  if (type === 'delete') {
    ds.billChanges = (ds.billChanges ?? []).filter((entry) => entry !== change);
    return { label: `Bill change for ${change.bill} removed`, view: 'Bills' };
  }
  allowFields(fields, BILL_CHANGE_FIELDS, 'A bill change');
  if (Object.keys(fields).length === 0) fail('Say what to change on the bill change.');
  const nextBill = has(fields, 'bill') ? findByName(ds.bills, fields.bill, 'bill').item.name : change.bill;
  const nextFrom = has(fields, 'appliesFrom') ? dateOf(fields.appliesFrom, 'The applies-from date') : change.appliesFrom;
  const nextTo = has(fields, 'appliesTo') ? dateOrEmpty(fields.appliesTo, 'The applies-to date') : change.appliesTo;
  if (nextTo && nextTo < nextFrom) fail('The applies-to date cannot be before the applies-from date.');
  change.bill = nextBill;
  change.appliesFrom = nextFrom;
  change.appliesTo = nextTo;
  if (has(fields, 'amountOverridePence')) change.amountOverridePence = fields.amountOverridePence === null ? null : penceOf(fields.amountOverridePence, 'The amount override');
  if (has(fields, 'dueDateOverride')) change.dueDateOverride = dateOrEmpty(fields.dueDateOverride, 'The due-date override');
  if (has(fields, 'dueDayOverride')) change.dueDayOverride = fields.dueDayOverride === null ? null : dayOf(fields.dueDayOverride, 'The due-day override');
  if (has(fields, 'changeType')) change.changeType = textOf(fields.changeType, 'The change type', 40) || 'Change';
  if (has(fields, 'note')) change.note = textOf(fields.note, 'The note', 300);
  if (has(fields, 'skip')) change.skip = boolOf(fields.skip, 'Skip');
  return { label: `Bill change for ${change.bill} updated`, view: 'Bills' };
}

// --- transactions ---

const TRANSACTION_FIELDS = ['date', 'account', 'type', 'amountPence', 'comments', 'status', 'budgetTreatment', 'category', 'tags', 'cleared', 'starlingFunded', 'starlingPosted'] as const;

function transactionFields(fields: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...fields };
  if (has(copy, 'description') && !has(copy, 'comments')) {
    copy.comments = copy.description;
    delete copy.description;
  }
  if (has(copy, 'kind') && !has(copy, 'type')) {
    copy.type = copy.kind;
    delete copy.kind;
  }
  return copy;
}

function transactionType(value: unknown): 'Income' | 'Expense' {
  const text = requiredTextOf(value, 'The type (Income or Expense)', 20).toLowerCase();
  if (text === 'income') return 'Income';
  if (text === 'expense') return 'Expense';
  fail('The transaction type must be Income or Expense.');
}

function applyTransaction(ds: Dataset, type: AiActionType, match: Record<string, unknown>, rawFields: Record<string, unknown>) {
  const findRow = () => {
    allowMatch(match, ['row'], 'transaction');
    return Math.round(numberOf(match.row, 'The transaction row'));
  };
  if (type === 'add') {
    const fields = transactionFields(rawFields);
    allowFields(fields, TRANSACTION_FIELDS, 'A transaction');
    if (!has(fields, 'date')) fail('The transaction date is missing.');
    if (!has(fields, 'account')) fail('The account is missing.');
    if (!has(fields, 'type')) fail('The transaction type (Income or Expense) is missing.');
    if (!has(fields, 'amountPence')) fail('The transaction amount is missing.');
    if (!has(fields, 'comments')) fail('The description is missing.');
    const date = dateOf(fields.date, 'The date');
    const account = resolveLedgerAccount(ds, fields.account);
    const kind = transactionType(fields.type);
    const amount = penceOf(fields.amountPence, 'The amount', 1);
    const comments = requiredTextOf(fields.comments, 'The description', 300);
    const row: Tx = {
      row: Math.max(0, ...ds.transactions.map((entry) => Number(entry.row) || 0)) + 1,
      date,
      account,
      type: kind,
      amountPence: amount,
      comments,
      status: has(fields, 'status') ? textOf(fields.status, 'The status', 40) : '',
      budgetTreatment: has(fields, 'budgetTreatment') ? textOf(fields.budgetTreatment, 'The budget treatment', 30) : '',
      category: has(fields, 'category') ? normaliseCategory(fields.category ?? '') : '',
      tags: has(fields, 'tags') ? normaliseTags(fields.tags) : [],
    };
    if (has(fields, 'cleared')) row.cleared = boolOf(fields.cleared, 'Cleared');
    if (has(fields, 'starlingFunded')) row.starlingFunded = boolOf(fields.starlingFunded, 'Starling funded');
    if (has(fields, 'starlingPosted')) row.starlingPosted = boolOf(fields.starlingPosted, 'Starling posted');
    ds.transactions.push(row);
    return { label: `${kind} “${comments}” added to Transactions`, view: 'Transactions' };
  }
  const rowNumber = findRow();
  const index = ds.transactions.findIndex((entry) => Number(entry.row) === rowNumber);
  if (index < 0) fail(`No transaction has row ${rowNumber}.`);
  const existing = ds.transactions[index];
  if (existing.autoBill === true) fail('Generated bill rows cannot be edited. Change the bill, its due day or the As-Of date instead.');
  const partner = findTransferPartner(ds.transactions, existing);
  if (type === 'delete') {
    ds.transactions = ds.transactions.filter((entry) => entry !== existing && entry !== partner);
    return { label: `Transaction row ${rowNumber} deleted${partner ? ' with its transfer pair' : ''}`, view: 'Transactions' };
  }
  const fields = transactionFields(rawFields);
  allowFields(fields, TRANSACTION_FIELDS, 'A transaction');
  if (Object.keys(fields).length === 0) fail('Say what to change on the transaction.');
  if (partner && (has(fields, 'account') || has(fields, 'type') || has(fields, 'budgetTreatment'))) {
    fail('This row is linked to its transfer pair. Change its date, amount, comments, category or tags; to change the accounts, delete it and add a new transaction.');
  }
  const nextDate = has(fields, 'date') ? dateOf(fields.date, 'The date') : existing.date;
  const nextAccount = has(fields, 'account') ? resolveLedgerAccount(ds, fields.account) : existing.account;
  const nextType = has(fields, 'type') ? transactionType(fields.type) : existing.type;
  const nextAmount = has(fields, 'amountPence') ? penceOf(fields.amountPence, 'The amount', 1) : existing.amountPence;
  const nextComments = has(fields, 'comments') ? requiredTextOf(fields.comments, 'The description', 300) : existing.comments;
  const nextStatus = has(fields, 'status') ? textOf(fields.status, 'The status', 40) : existing.status;
  const nextTreatment = has(fields, 'budgetTreatment') ? textOf(fields.budgetTreatment, 'The budget treatment', 30) : existing.budgetTreatment;
  const nextCategory = has(fields, 'category') ? normaliseCategory(fields.category ?? '') : existing.category;
  const nextTags = has(fields, 'tags') ? normaliseTags(fields.tags) : existing.tags;
  const nextCleared = has(fields, 'cleared') ? boolOf(fields.cleared, 'Cleared') : existing.cleared;
  const nextFunded = has(fields, 'starlingFunded') ? boolOf(fields.starlingFunded, 'Starling funded') : existing.starlingFunded;
  const nextPosted = has(fields, 'starlingPosted') ? boolOf(fields.starlingPosted, 'Starling posted') : existing.starlingPosted;

  existing.date = nextDate;
  existing.account = nextAccount;
  existing.type = nextType;
  existing.amountPence = nextAmount;
  existing.comments = nextComments;
  existing.status = nextStatus;
  existing.budgetTreatment = nextTreatment;
  existing.category = nextCategory;
  existing.tags = nextTags;
  if (nextCleared === undefined) delete existing.cleared; else existing.cleared = nextCleared;
  if (nextFunded === undefined) delete existing.starlingFunded; else existing.starlingFunded = nextFunded;
  if (nextPosted === undefined) delete existing.starlingPosted; else existing.starlingPosted = nextPosted;
  if (partner) {
    partner.date = nextDate;
    partner.amountPence = nextAmount;
    partner.comments = nextComments;
    partner.category = nextCategory;
    partner.tags = nextTags ? [...nextTags] : nextTags;
  }
  return { label: `Transaction row ${rowNumber} updated`, view: 'Transactions' };
}

// --- PIP and UC payments ---

const SCHEDULE_YEAR_KEYS = { 2026: 'year2026', 2027: 'year2027', 2028: 'year2028' } as const;

function schemeOf(value: unknown): IncomeScheme {
  const scheme = requiredTextOf(value, 'The scheme (pip or uc)', 10).toLowerCase();
  if (scheme !== 'pip' && scheme !== 'uc') fail('The scheme must be pip or uc.');
  return scheme;
}

function scheduleCell(ds: Dataset, scheme: IncomeScheme, date: string): { row: any; key: 'year2026' | 'year2027' | 'year2028'; year: number } | null {
  const year = Number(date.slice(0, 4));
  if (year !== 2026 && year !== 2027 && year !== 2028) return null;
  const key = SCHEDULE_YEAR_KEYS[year];
  for (const row of ds.incomeSchedules?.[scheme] ?? []) {
    if (row?.[key]?.date === date) return { row, key, year };
  }
  return null;
}

function applyIncomePayment(ds: Dataset, type: AiActionType, match: Record<string, unknown>, fields: Record<string, unknown>) {
  ds.incomeSchedules = ds.incomeSchedules ?? { pip: [], uc: [] };
  const schemeLabel = (scheme: IncomeScheme) => (scheme === 'pip' ? 'PIP' : 'UC');
  if (type === 'add') {
    allowFields(fields, ['scheme', 'date', 'amountPence'], 'An income payment');
    const scheme = schemeOf(fields.scheme);
    if (!has(fields, 'date')) fail('The payment date is missing.');
    if (!has(fields, 'amountPence')) fail('The payment amount is missing.');
    const date = dateOf(fields.date, 'The payment date');
    if (!scheduleCell(ds, scheme, date) && ![2026, 2027, 2028].includes(Number(date.slice(0, 4)))) {
      fail('Stored PIP and UC payment dates must be in 2026, 2027 or 2028.');
    }
    const amount = penceOf(fields.amountPence, 'The payment amount', 1);
    if (!addIncomePayment(ds, scheme, date, amount)) fail('That payment date or amount could not be stored.');
    return { label: `${schemeLabel(scheme)} payment on ${date} set to ${gbp(amount)}`, view: 'Income' };
  }
  allowMatch(match, ['scheme', 'date'], 'income payment');
  const scheme = schemeOf(match.scheme);
  const date = dateOf(match.date, 'The payment date');
  const cell = scheduleCell(ds, scheme, date);
  if (!cell) fail(`No ${schemeLabel(scheme)} payment on ${date} is stored in the schedule.`);
  if (type === 'delete') {
    cell.row[cell.key] = { date: '', amountPence: 0 };
    const rows = ds.incomeSchedules[scheme] ?? [];
    const empty = rows.filter((row) => ['year2026', 'year2027', 'year2028'].every((key) => !row?.[key]?.date && !Number(row?.[key]?.amountPence)));
    if (empty.length > 0) ds.incomeSchedules[scheme] = rows.filter((row) => !empty.includes(row));
    return { label: `${schemeLabel(scheme)} payment on ${date} removed`, view: 'Income' };
  }
  allowFields(fields, ['date', 'amountPence'], 'An income payment');
  if (Object.keys(fields).length === 0) fail('Say what to change on the income payment.');
  const nextDate = has(fields, 'date') ? dateOf(fields.date, 'The payment date') : date;
  const nextAmount = has(fields, 'amountPence') ? penceOf(fields.amountPence, 'The payment amount', 1) : Number(cell.row[cell.key]?.amountPence) || 0;
  if (nextDate !== date) {
    const nextYear = Number(nextDate.slice(0, 4));
    if (nextYear !== 2026 && nextYear !== 2027 && nextYear !== 2028) fail('Stored PIP and UC payment dates must be in 2026, 2027 or 2028.');
    const clash = scheduleCell(ds, scheme, nextDate);
    if (clash && (clash.row !== cell.row || clash.key !== cell.key)) fail(`There is already a ${schemeLabel(scheme)} payment on ${nextDate}.`);
    if (nextAmount <= 0) fail('The payment amount must be above zero.');
    cell.row[cell.key] = { date: '', amountPence: 0 };
    if (!addIncomePayment(ds, scheme, nextDate, nextAmount)) fail('That payment date or amount could not be stored.');
  } else {
    if (nextAmount <= 0) fail('The payment amount must be above zero.');
    cell.row[cell.key] = { date, amountPence: nextAmount };
  }
  return { label: `${schemeLabel(scheme)} payment on ${nextDate} updated`, view: 'Income' };
}

// --- regular income sources ---

const INCOME_SOURCE_FIELDS = ['name', 'amountPence', 'payDay', 'active'] as const;

function applyIncomeSource(ds: Dataset, type: AiActionType, match: Record<string, unknown>, fields: Record<string, unknown>) {
  ds.incomeSources = ds.incomeSources ?? [];
  const list = ds.incomeSources;
  if (type === 'add') {
    allowFields(fields, INCOME_SOURCE_FIELDS, 'Income source');
    const name = requiredTextOf(fields.name, 'The income name', 80);
    if (!has(fields, 'amountPence')) fail('The monthly amount is missing.');
    list.push({
      id: uniqueId('income', new Set(list.map((entry) => entry.id))),
      name,
      amountPence: penceOf(fields.amountPence, 'The monthly amount', 1),
      payDay: has(fields, 'payDay') ? dayOf(fields.payDay, 'The pay day') : 1,
      active: has(fields, 'active') ? boolOf(fields.active, 'Active') : true,
    });
    return { label: `${name} added to Income`, view: 'Income' };
  }
  const { item: source } = findByIdOrName(list, match, 'income source');
  if (type === 'delete') {
    ds.incomeSources = list.filter((entry) => entry !== source);
    return { label: `${source.name} removed from Income`, view: 'Income' };
  }
  allowFields(fields, INCOME_SOURCE_FIELDS, 'Income source');
  if (Object.keys(fields).length === 0) fail('Say what to change on the income source.');
  if (has(fields, 'name')) source.name = requiredTextOf(fields.name, 'The income name', 80);
  if (has(fields, 'amountPence')) source.amountPence = penceOf(fields.amountPence, 'The monthly amount', 1);
  if (has(fields, 'payDay')) source.payDay = dayOf(fields.payDay, 'The pay day');
  if (has(fields, 'active')) source.active = boolOf(fields.active, 'Active');
  return { label: `${source.name} updated in Income`, view: 'Income' };
}

// --- savings, debts and assets ---

const SAVING_FIELDS = ['name', 'provider', 'type', 'accountNumber', 'sortCode', 'balancePence', 'targetPence', 'monthlyContributionPence', 'contributionDay', 'interestRatePct', 'targetDate', 'notes', 'active', 'excludeFromNetWorth'] as const;

function applySaving(ds: Dataset, type: AiActionType, match: Record<string, unknown>, fields: Record<string, unknown>) {
  ds.savings = ds.savings ?? [];
  const list = ds.savings;
  if (type === 'add') {
    allowFields(fields, SAVING_FIELDS, 'A savings account');
    const name = requiredTextOf(fields.name, 'The savings account name', 80);
    if (!has(fields, 'balancePence')) fail('The savings balance is missing.');
    const targetDate = has(fields, 'targetDate') ? dateOrEmpty(fields.targetDate, 'The target date') : '';
    list.push({
      id: uniqueId('savings', new Set(list.map((entry) => entry.id))),
      name,
      provider: has(fields, 'provider') ? textOf(fields.provider, 'The provider', 80) : '',
      type: has(fields, 'type') ? textOf(fields.type, 'The type', 60) || 'Easy access savings' : 'Easy access savings',
      sortCode: has(fields, 'sortCode') ? textOf(fields.sortCode, 'The sort code', 20) : '',
      accountNumber: has(fields, 'accountNumber') ? textOf(fields.accountNumber, 'The account number', 40) : '',
      balancePence: penceOf(fields.balancePence, 'The savings balance'),
      targetPence: has(fields, 'targetPence') ? penceOf(fields.targetPence, 'The target') : 0,
      ...(targetDate ? { targetDate } : {}),
      monthlyContributionPence: has(fields, 'monthlyContributionPence') ? penceOf(fields.monthlyContributionPence, 'The monthly contribution') : 0,
      contributionDay: has(fields, 'contributionDay') ? dayOf(fields.contributionDay, 'The contribution day') : 1,
      interestRatePct: has(fields, 'interestRatePct') ? Math.max(0, numberOf(fields.interestRatePct, 'The interest rate')) : 0,
      notes: has(fields, 'notes') ? textOf(fields.notes, 'The notes', 1000) : '',
      active: has(fields, 'active') ? boolOf(fields.active, 'Active') : true,
      ...(has(fields, 'excludeFromNetWorth') ? { excludeFromNetWorth: boolOf(fields.excludeFromNetWorth, 'Exclude from net worth') } : {}),
    });
    return { label: `${name} added to Savings`, view: 'Savings' };
  }
  const { item: account } = findByIdOrName(list, match, 'savings account');
  if (type === 'delete') {
    ds.savings = list.filter((entry) => entry !== account);
    return { label: `${account.name} removed from Savings`, view: 'Savings' };
  }
  allowFields(fields, SAVING_FIELDS, 'A savings account');
  if (Object.keys(fields).length === 0) fail('Say what to change on the savings account.');
  if (has(fields, 'name')) account.name = requiredTextOf(fields.name, 'The savings account name', 80);
  if (has(fields, 'provider')) account.provider = textOf(fields.provider, 'The provider', 80);
  if (has(fields, 'type')) account.type = textOf(fields.type, 'The type', 60) || 'Easy access savings';
  if (has(fields, 'accountNumber')) account.accountNumber = textOf(fields.accountNumber, 'The account number', 40);
  if (has(fields, 'sortCode')) account.sortCode = textOf(fields.sortCode, 'The sort code', 20);
  if (has(fields, 'balancePence')) account.balancePence = penceOf(fields.balancePence, 'The savings balance');
  if (has(fields, 'targetPence')) account.targetPence = penceOf(fields.targetPence, 'The target');
  if (has(fields, 'monthlyContributionPence')) account.monthlyContributionPence = penceOf(fields.monthlyContributionPence, 'The monthly contribution');
  if (has(fields, 'contributionDay')) account.contributionDay = dayOf(fields.contributionDay, 'The contribution day');
  if (has(fields, 'interestRatePct')) account.interestRatePct = Math.max(0, numberOf(fields.interestRatePct, 'The interest rate'));
  if (has(fields, 'targetDate')) {
    const targetDate = dateOrEmpty(fields.targetDate, 'The target date');
    if (targetDate) account.targetDate = targetDate; else delete account.targetDate;
  }
  if (has(fields, 'notes')) account.notes = textOf(fields.notes, 'The notes', 1000);
  if (has(fields, 'active')) account.active = boolOf(fields.active, 'Active');
  if (has(fields, 'excludeFromNetWorth')) account.excludeFromNetWorth = boolOf(fields.excludeFromNetWorth, 'Exclude from net worth');
  return { label: `${account.name} updated in Savings`, view: 'Savings' };
}

const DEBT_FIELDS = ['name', 'creditor', 'agreementType', 'agreementRef', 'balancePence', 'monthlyPaymentPence', 'dueDay', 'interestRatePct', 'startDate', 'notes', 'active'] as const;

function applyDebt(ds: Dataset, type: AiActionType, match: Record<string, unknown>, fields: Record<string, unknown>) {
  ds.debts = ds.debts ?? [];
  const list = ds.debts;
  if (type === 'add') {
    allowFields(fields, DEBT_FIELDS, 'A debt');
    const name = requiredTextOf(fields.name, 'The debt name', 80);
    if (!has(fields, 'balancePence')) fail('The amount still owed is missing.');
    list.push({
      id: uniqueId('debt', new Set(list.map((entry) => entry.id))),
      name,
      creditor: has(fields, 'creditor') ? textOf(fields.creditor, 'The creditor', 80) : '',
      agreementType: has(fields, 'agreementType') ? textOf(fields.agreementType, 'The agreement type', 60) || 'Personal loan' : 'Personal loan',
      agreementRef: has(fields, 'agreementRef') ? textOf(fields.agreementRef, 'The agreement reference', 80) : '',
      balancePence: penceOf(fields.balancePence, 'The balance', 1),
      monthlyPaymentPence: has(fields, 'monthlyPaymentPence') ? penceOf(fields.monthlyPaymentPence, 'The monthly payment') : 0,
      dueDay: has(fields, 'dueDay') ? dayOf(fields.dueDay, 'The due day') : 1,
      interestRatePct: has(fields, 'interestRatePct') ? Math.max(0, numberOf(fields.interestRatePct, 'The interest rate')) : 0,
      startDate: has(fields, 'startDate') ? dateOrEmpty(fields.startDate, 'The start date') : '',
      notes: has(fields, 'notes') ? textOf(fields.notes, 'The notes', 1000) : '',
      active: has(fields, 'active') ? boolOf(fields.active, 'Active') : true,
    });
    return { label: `${name} added to Debts`, view: 'Debts' };
  }
  const { item: debt } = findByIdOrName(list, match, 'debt');
  if (type === 'delete') {
    ds.debts = list.filter((entry) => entry !== debt);
    return { label: `${debt.name} removed from Debts`, view: 'Debts' };
  }
  allowFields(fields, DEBT_FIELDS, 'A debt');
  if (Object.keys(fields).length === 0) fail('Say what to change on the debt.');
  if (has(fields, 'name')) debt.name = requiredTextOf(fields.name, 'The debt name', 80);
  if (has(fields, 'creditor')) debt.creditor = textOf(fields.creditor, 'The creditor', 80);
  if (has(fields, 'agreementType')) debt.agreementType = textOf(fields.agreementType, 'The agreement type', 60) || 'Personal loan';
  if (has(fields, 'agreementRef')) debt.agreementRef = textOf(fields.agreementRef, 'The agreement reference', 80);
  if (has(fields, 'balancePence')) debt.balancePence = penceOf(fields.balancePence, 'The balance');
  if (has(fields, 'monthlyPaymentPence')) debt.monthlyPaymentPence = penceOf(fields.monthlyPaymentPence, 'The monthly payment');
  if (has(fields, 'dueDay')) debt.dueDay = dayOf(fields.dueDay, 'The due day');
  if (has(fields, 'interestRatePct')) debt.interestRatePct = Math.max(0, numberOf(fields.interestRatePct, 'The interest rate'));
  if (has(fields, 'startDate')) debt.startDate = dateOrEmpty(fields.startDate, 'The start date');
  if (has(fields, 'notes')) debt.notes = textOf(fields.notes, 'The notes', 1000);
  if (has(fields, 'active')) debt.active = boolOf(fields.active, 'Active');
  return { label: `${debt.name} updated in Debts`, view: 'Debts' };
}

const ASSET_FIELDS = ['name', 'kind', 'valuePence', 'ownershipPct', 'includeInNetWorth', 'active', 'notes'] as const;

function assetKindOf(value: unknown): AssetKind {
  const kind = requiredTextOf(value, 'The asset kind', 20).toLowerCase();
  if (!ASSET_KINDS.some((entry) => entry.id === kind)) fail(`The asset kind must be one of: ${ASSET_KINDS.map((entry) => entry.id).join(', ')}.`);
  return kind as AssetKind;
}

function applyAsset(ds: Dataset, type: AiActionType, match: Record<string, unknown>, fields: Record<string, unknown>) {
  ds.assets = ds.assets ?? [];
  const list = ds.assets;
  if (type === 'add') {
    allowFields(fields, ASSET_FIELDS, 'An asset');
    const name = requiredTextOf(fields.name, 'The asset name', 80);
    if (!has(fields, 'valuePence')) fail('The asset value is missing.');
    const ownership = has(fields, 'ownershipPct') ? numberOf(fields.ownershipPct, 'The ownership share') : 100;
    if (ownership < 0 || ownership > 100) fail('The ownership share must be from 0 to 100.');
    list.push({
      id: uniqueId('asset', new Set(list.map((entry) => entry.id))),
      name,
      kind: has(fields, 'kind') ? assetKindOf(fields.kind) : 'other',
      valuePence: penceOf(fields.valuePence, 'The asset value', 1),
      ownershipPct: Math.round(ownership * 100) / 100,
      includeInNetWorth: has(fields, 'includeInNetWorth') ? boolOf(fields.includeInNetWorth, 'Include in net worth') : true,
      active: has(fields, 'active') ? boolOf(fields.active, 'Active') : true,
      notes: has(fields, 'notes') ? textOf(fields.notes, 'The notes', 1000) : undefined,
    });
    return { label: `${name} added to Net worth`, view: 'Net worth' };
  }
  const { item: asset } = findByIdOrName(list, match, 'asset');
  if (type === 'delete') {
    ds.assets = list.filter((entry) => entry !== asset);
    return { label: `${asset.name} removed from Net worth`, view: 'Net worth' };
  }
  allowFields(fields, ASSET_FIELDS, 'An asset');
  if (Object.keys(fields).length === 0) fail('Say what to change on the asset.');
  if (has(fields, 'name')) asset.name = requiredTextOf(fields.name, 'The asset name', 80);
  if (has(fields, 'kind')) asset.kind = assetKindOf(fields.kind);
  if (has(fields, 'valuePence')) asset.valuePence = penceOf(fields.valuePence, 'The asset value', 1);
  if (has(fields, 'ownershipPct')) {
    const ownership = numberOf(fields.ownershipPct, 'The ownership share');
    if (ownership < 0 || ownership > 100) fail('The ownership share must be from 0 to 100.');
    asset.ownershipPct = Math.round(ownership * 100) / 100;
  }
  if (has(fields, 'includeInNetWorth')) asset.includeInNetWorth = boolOf(fields.includeInNetWorth, 'Include in net worth');
  if (has(fields, 'active')) asset.active = boolOf(fields.active, 'Active');
  if (has(fields, 'notes')) asset.notes = textOf(fields.notes, 'The notes', 1000);
  return { label: `${asset.name} updated in Net worth`, view: 'Net worth' };
}

// --- spending caps, category targets and categories ---

function findCapPreset(value: unknown) {
  const wanted = lower(requiredTextOf(value, 'The spending cap id or label', 40));
  const preset = CAP_PRESETS.find((entry) => entry.id === wanted || lower(entry.label) === wanted);
  if (!preset) fail(`Unknown spending cap “${String(value)}”. Use one of: ${CAP_PRESETS.map((entry) => entry.id).join(', ')}.`);
  return preset;
}

function applySpendingCap(ds: Dataset, type: AiActionType, match: Record<string, unknown>, fields: Record<string, unknown>) {
  const current = Array.isArray(ds.spendingCaps) ? ds.spendingCaps : [];
  const replace = (preset: { id: string; label: string }, amountPence: number) => {
    const rest = current.filter((cap) => cap.id !== preset.id);
    ds.spendingCaps = [...rest, { id: preset.id, label: preset.label, amountPence }];
  };
  if (type === 'add') {
    allowFields(fields, ['id', 'label', 'amountPence'], 'A spending cap');
    if (!has(fields, 'id') && !has(fields, 'label')) fail('Choose a spending cap id (amazon, lottery, loans, food or petrol).');
    if (!has(fields, 'amountPence')) fail('The monthly cap amount is missing.');
    const preset = findCapPreset(fields.id ?? fields.label);
    const amount = penceOf(fields.amountPence, 'The cap amount', 1);
    replace(preset, amount);
    return { label: `${preset.label} spending cap set to ${gbp(amount)} a month`, view: 'Reports' };
  }
  allowMatch(match, ['id', 'label'], 'spending cap');
  const preset = findCapPreset(match.id ?? match.label);
  const existing = current.find((cap) => cap.id === preset.id);
  if (type === 'delete') {
    if (!existing) fail(`No spending cap is set for ${preset.label}.`);
    ds.spendingCaps = current.filter((cap) => cap.id !== preset.id);
    return { label: `${preset.label} spending cap removed`, view: 'Reports' };
  }
  allowFields(fields, ['amountPence'], 'A spending cap');
  if (!has(fields, 'amountPence')) fail('The monthly cap amount is missing.');
  const amount = penceOf(fields.amountPence, 'The cap amount', 1);
  replace(preset, amount);
  return { label: `${preset.label} spending cap set to ${gbp(amount)} a month`, view: 'Reports' };
}

function applyCategoryTarget(ds: Dataset, type: AiActionType, match: Record<string, unknown>, fields: Record<string, unknown>) {
  ds.categoryTargets = ds.categoryTargets ?? {};
  const targets = ds.categoryTargets;
  if (type === 'add') {
    allowFields(fields, ['category', 'amountPence'], 'A category target');
    const category = normaliseCategory(fields.category);
    if (!category) fail('The category name is missing.');
    if (!has(fields, 'amountPence')) fail('The monthly target amount is missing.');
    const amount = penceOf(fields.amountPence, 'The monthly target', 1);
    targets[category] = amount;
    return { label: `Target for ${category} set to ${gbp(amount)} a month`, view: 'Reports' };
  }
  allowMatch(match, ['category'], 'category target');
  const category = normaliseCategory(match.category);
  if (!category || !(category in targets)) fail(`No category target is set for “${String(match.category ?? '')}”.`);
  const oldAmount = Number(targets[category]) || 0;
  if (type === 'delete') {
    delete targets[category];
    return { label: `Target for ${category} removed`, view: 'Reports' };
  }
  allowFields(fields, ['category', 'amountPence'], 'A category target');
  if (Object.keys(fields).length === 0) fail('Say what to change on the category target.');
  const nextCategory = has(fields, 'category') ? normaliseCategory(fields.category) : category;
  if (!nextCategory) fail('The category name is missing.');
  const amount = has(fields, 'amountPence') ? penceOf(fields.amountPence, 'The monthly target', 1) : oldAmount;
  delete targets[category];
  targets[nextCategory] = amount;
  return { label: `Target for ${nextCategory} set to ${gbp(amount)} a month`, view: 'Reports' };
}

function applyCategory(ds: Dataset, type: AiActionType, match: Record<string, unknown>, fields: Record<string, unknown>) {
  ds.categories = ds.categories ?? [];
  if (type === 'add') {
    allowFields(fields, ['name'], 'A category');
    const name = normaliseCategory(fields.name);
    if (!name) fail('The category name is missing.');
    if (ds.categories.some((entry) => lower(entry) === lower(name))) fail(`The category “${name}” already exists.`);
    ds.categories.push(name);
    return { label: `${name} added to Categories`, view: 'Transactions' };
  }
  allowMatch(match, ['name'], 'category');
  const name = normaliseCategory(match.name);
  const index = ds.categories.findIndex((entry) => lower(entry) === lower(name));
  if (index < 0) fail(`The category “${String(match.name ?? '')}” is not in the category list.`);
  if (type === 'delete') {
    const [removed] = ds.categories.splice(index, 1);
    return { label: `${removed} removed from Categories`, view: 'Transactions' };
  }
  allowFields(fields, ['name'], 'A category');
  const next = normaliseCategory(fields.name);
  if (!next) fail('The category name is missing.');
  if (ds.categories.some((entry, position) => position !== index && lower(entry) === lower(next))) fail(`The category “${next}” already exists.`);
  const old = ds.categories[index];
  ds.categories[index] = next;
  return { label: `${old} renamed to ${next}`, view: 'Transactions' };
}

// --- expiries ---

const EXPIRY_FIELDS = ['label', 'kind', 'date', 'leadDays', 'notes', 'active'] as const;

function expiryKindOf(value: unknown): ExpiryKind {
  const kind = requiredTextOf(value, 'The expiry kind', 20).toLowerCase();
  if (!EXPIRY_KINDS.some((entry) => entry.id === kind)) fail(`The expiry kind must be one of: ${EXPIRY_KINDS.map((entry) => entry.id).join(', ')}.`);
  return kind as ExpiryKind;
}

function leadDaysOf(value: unknown): number {
  const days = Math.round(numberOf(value, 'The reminder lead days'));
  if (days < 0 || days > 365) fail('The reminder lead days must be from 0 to 365.');
  return days;
}

function applyExpiry(ds: Dataset, type: AiActionType, match: Record<string, unknown>, fields: Record<string, unknown>) {
  ds.expiries = ds.expiries ?? [];
  const list = ds.expiries;
  if (type === 'add') {
    allowFields(fields, EXPIRY_FIELDS, 'An expiry');
    const label = requiredTextOf(fields.label, 'The expiry name', 80);
    if (!has(fields, 'date')) fail('The expiry date is missing.');
    list.push({
      id: newExpiryId(list),
      label,
      kind: has(fields, 'kind') ? expiryKindOf(fields.kind) : 'other',
      date: dateOf(fields.date, 'The expiry date'),
      leadDays: has(fields, 'leadDays') ? leadDaysOf(fields.leadDays) : 30,
      notes: has(fields, 'notes') ? textOf(fields.notes, 'The notes', 1000) : '',
      active: has(fields, 'active') ? boolOf(fields.active, 'Active') : true,
    });
    return { label: `${label} added to Expiries`, view: 'Notifications' };
  }
  allowMatch(match, ['id', 'label'], 'expiry');
  let index: number;
  if (has(match, 'id')) {
    const id = requiredTextOf(match.id, 'The expiry id', 80);
    index = list.findIndex((entry) => entry.id === id);
  } else {
    const label = requiredTextOf(match.label, 'The expiry name', 80);
    const matches = list.map((entry, position) => ({ entry, position })).filter(({ entry }) => lower(entry.label) === lower(label));
    if (matches.length > 1) fail(`More than one expiry is called “${label}” — use its id.`);
    index = matches[0]?.position ?? -1;
  }
  if (index < 0) fail('No matching expiry was found.');
  const expiry = list[index];
  if (type === 'delete') {
    list.splice(index, 1);
    return { label: `${expiry.label} removed from Expiries`, view: 'Notifications' };
  }
  allowFields(fields, EXPIRY_FIELDS, 'An expiry');
  if (Object.keys(fields).length === 0) fail('Say what to change on the expiry.');
  if (has(fields, 'label')) expiry.label = requiredTextOf(fields.label, 'The expiry name', 80);
  if (has(fields, 'kind')) expiry.kind = expiryKindOf(fields.kind);
  if (has(fields, 'date')) expiry.date = dateOf(fields.date, 'The expiry date');
  if (has(fields, 'leadDays')) expiry.leadDays = leadDaysOf(fields.leadDays);
  if (has(fields, 'notes')) expiry.notes = textOf(fields.notes, 'The notes', 1000);
  if (has(fields, 'active')) expiry.active = boolOf(fields.active, 'Active');
  return { label: `${expiry.label} updated in Expiries`, view: 'Notifications' };
}

// --- holidays ---

const HOLIDAY_FIELDS = ['event', 'start', 'end', 'costLine', 'paid', 'status', 'ref', 'address', 'notes', 'totalPence', 'totalText', 'transactionRow'] as const;

type HolidayRow = Record<string, any>;

function holidayFields(fields: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...fields };
  if (has(copy, 'nights')) {
    if (copy.nights === '-' && !has(copy, 'costLine')) copy.costLine = true;
    delete copy.nights;
  }
  return copy;
}

function findHoliday(ds: Dataset, match: Record<string, unknown>): { bucket: string; index: number; row: HolidayRow } {
  allowMatch(match, ['event', 'start', 'end', 'year', 'index'], 'holiday');
  const buckets = ds.holidays ?? {};
  if (has(match, 'year') && has(match, 'index')) {
    const bucket = String(Math.round(numberOf(match.year, 'The holiday year')));
    const index = Math.round(numberOf(match.index, 'The holiday index'));
    const row = buckets[bucket]?.[index];
    if (row) return { bucket, index, row };
  }
  const event = lower(requiredTextOf(match.event, 'The holiday name', 120));
  const start = dateOf(match.start, 'The holiday start date');
  const end = has(match, 'end') ? dateOf(match.end, 'The holiday end date') : undefined;
  const found: { bucket: string; index: number; row: HolidayRow }[] = [];
  for (const [bucket, rows] of Object.entries(buckets)) {
    (rows ?? []).forEach((row: HolidayRow, index: number) => {
      if (!row || typeof row !== 'object') return;
      if (lower(String(row.event ?? '')) !== event) return;
      if (String(row.start ?? '') !== start) return;
      if (end !== undefined && String(row.end ?? '') !== end) return;
      found.push({ bucket, index, row });
    });
  }
  if (found.length === 0) fail(`No holiday called “${String(match.event ?? '')}” starting ${String(match.start ?? '')}.`);
  if (found.length > 1) fail('More than one holiday matches — add "end" (or "year" and "index" from the snapshot) to choose one.');
  return found[0];
}

function holidayTransactionRow(ds: Dataset, value: unknown): number {
  const row = Math.round(numberOf(value, 'The linked transaction row'));
  if (!ds.transactions.some((tx) => Number(tx.row) === row)) fail(`No transaction has row ${row}.`);
  return row;
}

function applyHoliday(ds: Dataset, type: AiActionType, match: Record<string, unknown>, rawFields: Record<string, unknown>) {
  ds.holidays = ds.holidays ?? {};
  if (type === 'add') {
    const fields = holidayFields(rawFields);
    allowFields(fields, HOLIDAY_FIELDS, 'A holiday');
    const event = requiredTextOf(fields.event, 'The holiday name', 120);
    if (!has(fields, 'start')) fail('The start date is missing.');
    const start = dateOf(fields.start, 'The start date');
    const end = has(fields, 'end') && String(fields.end ?? '').trim() !== '' ? dateOf(fields.end, 'The end date') : start;
    if (end < start) fail('The end date cannot be before the start date.');
    const year = Number(start.slice(0, 4));
    if (year < 2000 || year > 2100) fail('Choose a start date with a valid year.');
    const costLine = has(fields, 'costLine') ? boolOf(fields.costLine, 'costLine') : false;
    const row: HolidayRow = {
      event,
      start,
      end,
      nights: costLine ? '-' : (nightsBetween(start, end) ?? 0),
      ref: has(fields, 'ref') ? textOf(fields.ref, 'The reference', 80) : '',
      paid: has(fields, 'paid') ? textOf(fields.paid, 'Paid', 30) : '✓ Paid',
    };
    if (has(fields, 'status')) row.status = textOf(fields.status, 'The status', 40);
    if (has(fields, 'totalPence')) row.totalPence = fields.totalPence === null ? null : penceOf(fields.totalPence, 'The total', 0);
    else row.totalPence = null;
    if (has(fields, 'totalText') && !has(fields, 'totalPence') && fields.totalText !== null) row.totalText = textOf(fields.totalText, 'The total text', 30);
    row.address = has(fields, 'address') ? textOf(fields.address, 'The address', 300) : '';
    row.notes = has(fields, 'notes') ? textOf(fields.notes, 'The notes', 2000) : '';
    if (has(fields, 'transactionRow') && fields.transactionRow !== null) row.transactionRow = holidayTransactionRow(ds, fields.transactionRow);
    const bucket = String(year);
    ds.holidays[bucket] = [...(ds.holidays[bucket] ?? []), row];
    return { label: `${event} added to Holidays`, view: 'Holidays' };
  }
  const found = findHoliday(ds, match);
  const row = found.row;
  const fromBucket = found.bucket;
  let bucket = found.bucket;
  if (type === 'delete') {
    const list = ds.holidays[bucket] ?? [];
    const at = list.indexOf(row);
    if (at >= 0) list.splice(at, 1);
    if (list.length === 0) delete ds.holidays[bucket];
    else ds.holidays[bucket] = list;
    return { label: `${String(row.event ?? 'Holiday')} removed from Holidays`, view: 'Holidays' };
  }
  const fields = holidayFields(rawFields);
  allowFields(fields, HOLIDAY_FIELDS, 'A holiday');
  if (Object.keys(fields).length === 0) fail('Say what to change on the holiday.');
  const oldStart = String(row.start ?? '');
  const oldEnd = String(row.end ?? oldStart);
  const wasCostLine = String(row.nights ?? '') === '-';
  const nextStart = has(fields, 'start') ? dateOf(fields.start, 'The start date') : oldStart;
  const nextEnd = has(fields, 'end')
    ? (String(fields.end ?? '').trim() !== '' ? dateOf(fields.end, 'The end date') : nextStart)
    : String(row.end ?? nextStart);
  if (nextStart && nextEnd && nextEnd < nextStart) fail('The end date cannot be before the start date.');
  const nextYear = Number(nextStart.slice(0, 4));
  if (!Number.isFinite(nextYear) || nextYear < 2000 || nextYear > 2100) fail('Choose a start date with a valid year.');
  // A trip's own cost lines (its group extras, not another trip's) follow its dates.
  let followers: HolidayRow[] = [];
  if (!wasCostLine && (nextStart !== oldStart || nextEnd !== oldEnd)) {
    const group = groupHolidayTrips(ds.holidays[fromBucket] ?? [], (entry) => entry as any)
      .find((trip) => trip.headline === row);
    followers = (group?.extras ?? []).filter((entry) => String(entry.nights ?? '') === '-');
  }
  if (has(fields, 'event')) row.event = requiredTextOf(fields.event, 'The holiday name', 120);
  if (has(fields, 'start') || has(fields, 'end')) {
    row.start = nextStart;
    row.end = nextEnd;
  }
  if (has(fields, 'start') || has(fields, 'end') || has(fields, 'costLine')) {
    const costLine = has(fields, 'costLine') ? boolOf(fields.costLine, 'costLine') : row.nights === '-';
    row.nights = costLine ? '-' : (nightsBetween(nextStart, nextEnd || nextStart) ?? 0);
  }
  if (has(fields, 'start') && String(nextYear) !== bucket) {
    const oldList = ds.holidays[bucket] ?? [];
    const at = oldList.indexOf(row);
    if (at >= 0) oldList.splice(at, 1);
    if (oldList.length === 0) delete ds.holidays[bucket];
    else ds.holidays[bucket] = oldList;
    bucket = String(nextYear);
    ds.holidays[bucket] = [...(ds.holidays[bucket] ?? []), row];
  }
  if (followers.length > 0) {
    for (const entry of followers) {
      entry.start = nextStart;
      entry.end = nextEnd;
    }
    const target = nextStart.slice(0, 4);
    if (target !== fromBucket) {
      const moving = new Set(followers);
      const remaining = (ds.holidays[fromBucket] ?? []).filter((entry) => !moving.has(entry));
      if (remaining.length === 0) delete ds.holidays[fromBucket];
      else ds.holidays[fromBucket] = remaining;
      ds.holidays[target] = [...(ds.holidays[target] ?? []), ...followers];
    }
  }
  if (has(fields, 'paid')) row.paid = textOf(fields.paid, 'Paid', 30);
  if (has(fields, 'status')) row.status = textOf(fields.status, 'The status', 40);
  if (has(fields, 'ref')) row.ref = textOf(fields.ref, 'The reference', 80);
  if (has(fields, 'address')) row.address = textOf(fields.address, 'The address', 300);
  if (has(fields, 'notes')) row.notes = textOf(fields.notes, 'The notes', 2000);
  if (has(fields, 'totalPence')) {
    row.totalPence = fields.totalPence === null ? null : penceOf(fields.totalPence, 'The total', 0);
    delete row.totalText;
  } else if (has(fields, 'totalText')) {
    if (fields.totalText === null) delete row.totalText;
    else row.totalText = textOf(fields.totalText, 'The total text', 30);
  }
  if (has(fields, 'transactionRow')) {
    if (fields.transactionRow === null) delete row.transactionRow;
    else row.transactionRow = holidayTransactionRow(ds, fields.transactionRow);
  }
  return { label: `${String(row.event ?? 'Holiday')} updated in Holidays`, view: 'Holidays' };
}

// --- month locks and providers ---

function applyMonthLock(ds: Dataset, type: AiActionType, match: Record<string, unknown>, fields: Record<string, unknown>) {
  allowMatch(match, ['month', 'key'], 'locked month');
  const key = requiredTextOf(match.month ?? match.key, 'The locked month (YYYY-MM)', 7);
  if (!/^\d{4}-\d{2}$/.test(key)) fail('Use the locked month in YYYY-MM form, for example 2026-10.');
  const locks = ds.monthLocks ?? {};
  if (!locks[key]) fail(`No snapshot is stored for ${key}, so that month is not locked.`);
  if (type === 'delete') {
    const next = { ...locks };
    delete next[key];
    ds.monthLocks = next;
    return { label: `Month ${key} unlocked and its saved snapshot removed`, view: 'Month end' };
  }
  allowFields(fields, ['note', 'reconciledNote'], 'A month lock');
  if (Object.keys(fields).length === 0) fail('Say what to change on the locked month.');
  if (has(fields, 'note')) locks[key].note = textOf(fields.note, 'The note', 1000);
  if (has(fields, 'reconciledNote')) locks[key].reconciledNote = textOf(fields.reconciledNote, 'The reconciliation note', 1000);
  return { label: `Locked month ${key} updated`, view: 'Month end' };
}

function applyProvider(ds: Dataset, match: Record<string, unknown>, fields: Record<string, unknown>) {
  allowMatch(match, ['key', 'id'], 'provider');
  const key = requiredTextOf(match.key ?? match.id, 'The provider key', 60);
  const provider = ds.providers?.[key];
  if (!isPlainObject(provider)) {
    const known = Object.keys(ds.providers ?? {});
    fail(`No provider called “${key}”. Providers in this budget: ${known.length ? known.join(', ') : 'none'}.`);
  }
  if (Object.keys(fields).length === 0) fail('Say what to change on the provider.');
  for (const [field, value] of Object.entries(fields)) {
    if (!(field in provider)) fail(`Provider ${key} has no field “${field}”.`);
    const current = provider[field];
    if (Array.isArray(value) || isPlainObject(value)) fail(`“${field}” is a ledger and stays read-only. Only simple provider fields can be changed.`);
    if (typeof current === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) fail(`“${field}” must be a number.`);
      if (field.endsWith('Pence') && (!Number.isInteger(value) || value < 0)) fail(`“${field}” must be a whole number of pence that is not negative.`);
      if ((field === 'year' || field === 'targetYear') && (!Number.isInteger(value) || value < 2000 || value > 2100)) {
        fail(`“${field}” must be a year from 2000 to 2100.`);
      }
    } else if (typeof current === 'string') {
      if (typeof value !== 'string') fail(`“${field}” must be text.`);
      if (value.length > 5000) fail(`“${field}” is too long.`);
    } else if (typeof current === 'boolean') {
      if (typeof value !== 'boolean') fail(`“${field}” must be true or false.`);
    } else if (current === null || current === undefined) {
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean' && value !== null) {
        fail(`“${field}” must be a simple value.`);
      }
    } else {
      fail(`“${field}” is a ledger and stays read-only. Only simple provider fields can be changed.`);
    }
  }
  let planNote = '';
  const rest: [string, unknown][] = [];
  for (const [field, value] of Object.entries(fields)) {
    if (field === 'monthlyPaymentPence') {
      const amount = penceOf(value, 'The monthly payment', 1);
      const monthKey = applyPlanMonthlyPayment(ds, key, linkedBillName(ds, key), amount);
      planNote = ` — plan payment ${gbp(amount)} from ${monthKey}`;
    } else {
      rest.push([field, value]);
    }
  }
  for (const [field, value] of rest) provider[field] = value;
  return { label: `Provider ${key} updated (${Object.keys(fields).join(', ')})${planNote}`, view: 'Providers' };
}

function applyInner(ds: Dataset, action: AiAction): { label: string; view: string } {
  const match = action.match ?? {};
  const rawFields = action.fields ?? {};
  switch (action.entity) {
    case 'settings':
      if (action.type !== 'update') fail('Budget settings can only be updated.');
      return applySettings(ds, rawFields);
    case 'account':
      return applyAccount(ds, action.type, match, rawFields);
    case 'person':
      return applyPerson(ds, action.type, match, rawFields);
    case 'card':
      return applyCard(ds, action.type, match, rawFields);
    case 'bill':
      return applyBill(ds, action.type, match, rawFields);
    case 'bill_change':
      return applyBillChange(ds, action.type, match, rawFields);
    case 'transaction':
      return applyTransaction(ds, action.type, match, rawFields);
    case 'income_payment':
      return applyIncomePayment(ds, action.type, match, rawFields);
    case 'income_source':
      return applyIncomeSource(ds, action.type, match, rawFields);
    case 'saving':
      return applySaving(ds, action.type, match, rawFields);
    case 'debt':
      return applyDebt(ds, action.type, match, rawFields);
    case 'asset':
      return applyAsset(ds, action.type, match, rawFields);
    case 'spending_cap':
      return applySpendingCap(ds, action.type, match, rawFields);
    case 'category_target':
      return applyCategoryTarget(ds, action.type, match, rawFields);
    case 'category':
      return applyCategory(ds, action.type, match, rawFields);
    case 'expiry':
      return applyExpiry(ds, action.type, match, rawFields);
    case 'holiday':
      return applyHoliday(ds, action.type, match, rawFields);
    case 'month_lock':
      return applyMonthLock(ds, action.type, match, rawFields);
    case 'provider':
      if (action.type !== 'update') fail('Provider records can only have simple fields updated.');
      return applyProvider(ds, match, rawFields);
    default:
      return fail('That kind of record is not supported.');
  }
}

/**
 * Apply one approved action to the draft dataset. A working copy is kept while
 * the handler runs, so a rejected action restores the dataset as it was and
 * the owner sees the reason.
 */
export function applyAiAction(dataset: Dataset, action: AiAction, _today = ''): AiApplyResult {
  // Keep a copy so a rejected action can never leave a half-changed record.
  const backup = structuredClone(dataset);
  const restore = () => {
    for (const key of Object.keys(dataset)) delete (dataset as unknown as Record<string, unknown>)[key];
    Object.assign(dataset, backup);
  };
  try {
    const result = applyInner(dataset, action);
    return { ok: true, ...result };
  } catch (error) {
    restore();
    if (error instanceof ActionError) return { ok: false, error: error.message };
    throw error;
  }
}
