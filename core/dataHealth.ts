/**
 * Read-only data-integrity checks.
 *
 * Everything here inspects the loaded budget and returns findings. Nothing is
 * deleted, merged, renumbered or recalculated; the owner follows the link to
 * the relevant screen and decides what to change.
 */
import type { BillSheet, Dataset, Engine } from './engine.ts';
import { accountsNeedingReview } from './accounts.ts';
import { duplicateGroups } from './importDedupe.ts';
import { providerBlockYear, providerRowsKey } from './providerYears.ts';
import { providerBalancesForYear } from './providerSnapshot.ts';
import { monthEnd } from './engine.ts';
import { capacityReport } from './capacity.ts';

export type HealthSeverity = 'ok' | 'info' | 'warning' | 'critical';

export interface HealthCheck {
  id: string;
  title: string;
  severity: HealthSeverity;
  summary: string;
  items: string[];
  action?: { label: string; view: string };
}

export interface DataHealthReport {
  status: 'ok' | 'warning' | 'critical';
  counts: Record<HealthSeverity, number>;
  issueCount: number;
  checks: HealthCheck[];
  stats: {
    transactions: number;
    accounts: number;
    people: number;
    cards: number;
    bills: number;
    providers: number;
    lockedMonths: number;
  };
}

export interface DataHealthOptions {
  /** The link sheets the bill editor offers, including historical names. */
  sheets?: readonly BillSheet[];
  /** The year and month checked by the month-specific findings. */
  year?: number;
  month?: number;
  syncConflicts?: number;
  /** Current cloud-sync transport state, if this workspace uses sync. */
  sync?: { phase?: string; pending?: number; message?: string; lastSyncedAt?: string | null };
  /** Encrypted backup freshness, if known on this device. */
  backup?: { lastExportedAt?: string | null; lastRestorePointAt?: string | null; now?: string };
}

function money(pence: number): string {
  return `${pence < 0 ? '-' : ''}£${(Math.abs(pence) / 100).toFixed(2)}`;
}

function lastBalance(rows: readonly any[]): number | null {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (typeof rows[index]?.balancePence === 'number') return rows[index].balancePence;
  }
  return null;
}

function providerLabel(key: string, provider: any): string {
  const label = provider?.displayName ?? provider?.name;
  return typeof label === 'string' && label.trim() ? label.trim() : key;
}

function unknownAccountCheck(ds: Dataset): HealthCheck {
  const accounts = accountsNeedingReview(ds.transactions, ds, ds.settings.asOfDate);
  if (!accounts.length) {
    return {
      id: 'unknown-accounts',
      title: 'Account names',
      severity: 'ok',
      summary: 'Every transaction account is a bank, person, card or pseudo-account.',
      items: [],
      action: { label: 'Open Accounts', view: 'accounts' },
    };
  }
  return {
    id: 'unknown-accounts',
    title: 'Unresolved account names',
    severity: 'warning',
    summary: `${accounts.length} account name${accounts.length === 1 ? '' : 's'} cannot be matched to a ledger. Their rows stay in the log but are excluded from totals.`,
    items: accounts.map((account) =>
      `${account.name}: ${account.rows} row${account.rows === 1 ? '' : 's'} · ${money(account.expensePence)} spent · last ${account.lastDate || 'unknown'}`,
    ),
    action: { label: 'Review in Accounts', view: 'accounts' },
  };
}

function duplicateCheck(ds: Dataset): HealthCheck {
  const groups = duplicateGroups(ds.transactions.filter((transaction) => transaction.autoBill !== true));
  if (!groups.length) {
    return {
      id: 'duplicate-transactions',
      title: 'Duplicate transactions',
      severity: 'ok',
      summary: 'No saved rows share the same date, account, type and amount.',
      items: [],
    };
  }
  const rows = groups.reduce((sum, group) => sum + group.rows.length, 0);
  return {
    id: 'duplicate-transactions',
    title: 'Possible duplicate transactions',
    severity: 'warning',
    summary: `${groups.length} group${groups.length === 1 ? '' : 's'} · ${rows} rows share the same date, account, type and amount. They have not been changed; review and merge them below.`,
    items: groups.map((group) =>
      `${group.date} · ${group.account} · ${group.type} · ${money(group.amountPence)} · ${group.rows.length} rows`,
    ),
  };
}

const monthCode = (year: number, month: number) => `${year}-${String(month).padStart(2, '0')}`;

function unmatchedBillsCheck(ds: Dataset, engine: Engine, year: number, month: number): HealthCheck {
  const end = monthEnd(year, month);
  const cutoff = ds.settings.asOfDate && ds.settings.asOfDate < end ? ds.settings.asOfDate : end;
  const due = engine.scheduledBills(year, month)
    .filter((bill) => bill.amountPence > 0 && bill.dueDate <= cutoff);
  const unmatched = due.filter((bill) => !bill.paidFromLog);
  const period = monthCode(year, month);
  if (due.length === 0) {
    return {
      id: 'unmatched-bills',
      title: 'Unmatched bills',
      severity: 'ok',
      summary: `No scheduled bills are due in ${period}.`,
      items: [],
      action: { label: 'Open Bills', view: 'bills' },
    };
  }
  if (unmatched.length === 0) {
    return {
      id: 'unmatched-bills',
      title: 'Unmatched bills',
      severity: 'ok',
      summary: `Every bill due in ${period} has a matching payment in the log.`,
      items: [],
      action: { label: 'Open Bills', view: 'bills' },
    };
  }
  return {
    id: 'unmatched-bills',
    title: 'Unmatched bills',
    severity: 'warning',
    summary: `${unmatched.length} bill${unmatched.length === 1 ? ' is' : 's are'} due in ${period} with no matching payment in the transaction log.`,
    items: unmatched.map((bill) => `${bill.name}: due ${bill.dueDate} · ${money(bill.amountPence)} · ${bill.account}`),
    action: { label: 'Review in Transactions', view: 'transactions' },
  };
}

function importGapsCheck(ds: Dataset, year: number, month: number): HealthCheck {
  const active = new Set(ds.accounts.filter((account) => account.active !== false).map((account) => account.name));
  const monthsByAccount = new Map<string, Set<number>>();
  for (const tx of ds.transactions) {
    if (tx.autoBill === true) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tx.date)) continue;
    if (Number(tx.date.slice(0, 4)) !== year) continue;
    const txMonth = Number(tx.date.slice(5, 7));
    if (txMonth < 1 || txMonth > month) continue;
    if (!active.has(tx.account)) continue;
    let months = monthsByAccount.get(tx.account);
    if (!months) {
      months = new Set<number>();
      monthsByAccount.set(tx.account, months);
    }
    months.add(txMonth);
  }

  const gaps: string[] = [];
  let checked = 0;
  for (const [account, months] of monthsByAccount) {
    if (months.size < 2) continue;
    checked += 1;
    const min = Math.min(...months);
    const max = Math.max(...months);
    const missing: string[] = [];
    for (let entry = min; entry <= max; entry += 1) {
      if (!months.has(entry)) missing.push(monthCode(year, entry));
    }
    if (missing.length > 0) gaps.push(`${account}: no transactions in ${missing.join(', ')}.`);
  }

  if (gaps.length === 0) {
    return {
      id: 'import-gaps',
      title: 'Gaps in imports',
      severity: 'ok',
      summary: checked > 0
        ? `${checked} account${checked === 1 ? '' : 's'} checked; no empty months between the first and latest transaction in ${year}.`
        : `No month gaps to check in ${year} yet.`,
      items: [],
      action: { label: 'Open Import', view: 'import' },
    };
  }
  return {
    id: 'import-gaps',
    title: 'Gaps in imports',
    severity: 'warning',
    summary: `${gaps.length} account${gaps.length === 1 ? ' has' : 's have'} months with no transactions between the first and latest transaction in ${year}.`,
    items: gaps,
    action: { label: 'Open Import', view: 'import' },
  };
}

function providerYearCheck(ds: Dataset): HealthCheck {
  const issues: string[] = [];
  let checked = 0;

  for (const [key, provider] of Object.entries(ds.providers ?? {})) {
    if (!provider || typeof provider !== 'object') continue;
    const liveYear = providerBlockYear(provider);
    if (liveYear === null) continue;

    const blockYears = Object.keys(provider.years ?? {})
      .map(Number)
      .filter((year) => Number.isInteger(year) && year > liveYear)
      .sort((a, b) => a - b);
    if (!blockYears.length) continue;
    checked += 1;

    const rows = Array.isArray(provider[providerRowsKey(key)]) ? provider[providerRowsKey(key)] : [];
    let previousClose = lastBalance(rows);
    if (previousClose === null && typeof provider.closingBalancePence === 'number') {
      previousClose = provider.closingBalancePence;
    }
    if (previousClose === null) {
      issues.push(`${providerLabel(key, provider)}: the ${liveYear} rows have no closing balance to carry forward.`);
      continue;
    }

    for (const year of blockYears) {
      const block = provider.years?.[String(year)];
      if (!block || !Array.isArray(block.rows)) {
        issues.push(`${providerLabel(key, provider)} ${year}: the year block has no row list.`);
        continue;
      }
      if (typeof block.openingPence !== 'number') {
        issues.push(`${providerLabel(key, provider)} ${year}: opening balance is missing; expected ${money(previousClose)}.`);
      } else if (block.openingPence !== previousClose) {
        issues.push(`${providerLabel(key, provider)} ${year}: opens at ${money(block.openingPence)}, but the previous close is ${money(previousClose)}.`);
      }

      const rowClose = lastBalance(block.rows);
      if (typeof block.closingPence !== 'number') {
        issues.push(`${providerLabel(key, provider)} ${year}: closing balance is missing.`);
      } else if (rowClose !== null && block.closingPence !== rowClose) {
        issues.push(`${providerLabel(key, provider)} ${year}: closing balance says ${money(block.closingPence)}, but the final row is ${money(rowClose)}.`);
      }

      previousClose = rowClose ?? (typeof block.closingPence === 'number' ? block.closingPence : previousClose);
    }
  }

  if (!issues.length) {
    return {
      id: 'provider-year-chain',
      title: 'Provider year chains',
      severity: 'ok',
      summary: checked
        ? `${checked} provider year chain${checked === 1 ? '' : 's'} checked; every later block opens from the previous close.`
        : 'No future provider year blocks need checking.',
      items: [],
    };
  }

  return {
    id: 'provider-year-chain',
    title: 'Provider year-chain breaks',
    severity: 'warning',
    summary: `${issues.length} break${issues.length === 1 ? '' : 's'} in ${checked} provider year chain${checked === 1 ? '' : 's'}. Later-year bills may not match the running balance.`,
    items: issues,
  };
}

function billLinkCheck(ds: Dataset, sheets: readonly BillSheet[]): HealthCheck {
  const providerBySheet = new Map(sheets.map((sheet) => [sheet.name.trim(), sheet.providerKey]));
  const issues: string[] = [];
  let linked = 0;

  for (const bill of ds.bills) {
    const sheetName = bill.linkedSheet?.trim();
    if (!sheetName) continue;
    linked += 1;
    const providerKey = providerBySheet.get(sheetName);
    if (!providerKey) {
      issues.push(`${bill.name}: “${sheetName}” is not connected to a provider ledger.`);
    } else if (!ds.providers?.[providerKey]) {
      issues.push(`${bill.name}: “${sheetName}” points to the ${providerKey} ledger, which has no data.`);
    }
  }

  if (!issues.length) {
    return {
      id: 'bill-links',
      title: 'Bill links',
      severity: 'ok',
      summary: linked
        ? `${linked} linked bill${linked === 1 ? '' : 's'} resolve to a provider ledger.`
        : 'No bills are linked to provider ledgers.',
      items: [],
      action: { label: 'Open Bills', view: 'bills' },
    };
  }

  return {
    id: 'bill-links',
    title: 'Linked bills with no ledger',
    severity: 'warning',
    summary: `${issues.length} linked bill${issues.length === 1 ? '' : 's'} cannot read a provider statement or payment history.`,
    items: issues,
    action: { label: 'Review in Bills', view: 'bills' },
  };
}

function billChangeCheck(ds: Dataset): HealthCheck {
  const names = new Set(ds.bills.map((bill) => bill.name));
  const orphaned = (ds.billChanges ?? []).filter((change) => !names.has(change.bill));
  if (!orphaned.length) {
    return {
      id: 'bill-changes',
      title: 'Bill changes',
      severity: 'ok',
      summary: 'Every bill change points to a bill that exists.',
      items: [],
      action: { label: 'Open Bills', view: 'bills' },
    };
  }
  return {
    id: 'bill-changes',
    title: 'Bill changes with no bill',
    severity: 'warning',
    summary: `${orphaned.length} change${orphaned.length === 1 ? '' : 's'} refer to a bill that is no longer in the budget, so they cannot affect a schedule.`,
    items: orphaned.map((change) => `${change.bill}: ${change.appliesFrom || 'no start'} to ${change.appliesTo || 'no end'}`),
    action: { label: 'Review in Bills', view: 'bills' },
  };
}

function balanceDifferences(
  label: string,
  saved: readonly { name: string; balancePence: number }[] | undefined,
  live: readonly { name: string; balancePence: number }[],
): string[] {
  if (!Array.isArray(saved)) return [`${label}: no snapshot was recorded.`];
  const current = new Map(live.map((item) => [item.name, item.balancePence]));
  const seen = new Set<string>();
  const differences: string[] = [];

  for (const row of saved) {
    seen.add(row.name);
    if (!current.has(row.name)) {
      differences.push(`${label} ${row.name}: removed after the lock (snapshot ${money(row.balancePence)}).`);
    } else if (current.get(row.name) !== row.balancePence) {
      differences.push(`${label} ${row.name}: snapshot ${money(row.balancePence)}, live ${money(current.get(row.name) ?? 0)}.`);
    }
  }
  for (const [name, balancePence] of current) {
    if (!seen.has(name)) differences.push(`${label} ${name}: added after the lock (live ${money(balancePence)}).`);
  }
  return differences;
}

function lockedMonthCheck(ds: Dataset, engine: Engine): HealthCheck {
  const locks = Object.entries(ds.monthLocks ?? {});
  if (!locks.length) {
    return {
      id: 'locked-month-drift',
      title: 'Locked month snapshots',
      severity: 'ok',
      summary: 'No months have been locked yet.',
      items: [],
      action: { label: 'Open Month end', view: 'monthEnd' },
    };
  }

  const issues: string[] = [];
  let differing = 0;

  for (const [key, lock] of locks) {
    const match = /^(\d{4})-(\d{2})$/.exec(key);
    const year = match ? Number(match[1]) : 0;
    const month = match ? Number(match[2]) : 0;
    if (!match || month < 1 || month > 12) {
      differing += 1;
      issues.push(`${key}: the lock key is not a valid year-month.`);
      continue;
    }
    if (!lock || typeof lock !== 'object') {
      differing += 1;
      issues.push(`${key}: the lock has no snapshot.`);
      continue;
    }

    const dashboard = engine.dashboard(year, month);
    const differences: string[] = [];
    if (!lock.lockedAt) differences.push('no lock timestamp');
    differences.push(...balanceDifferences('Account', lock.accounts, dashboard.accounts));
    differences.push(...balanceDifferences('Card', lock.cards, dashboard.cards));
    differences.push(...balanceDifferences(
      'Person',
      lock.people?.map((person) => ({ name: person.shortName, balancePence: person.balancePence })),
      dashboard.owedByPerson.map((person) => ({ name: person.shortName, balancePence: person.balancePence })),
    ));
    if (lock.bills !== undefined) {
      differences.push(...balanceDifferences(
        'Bill',
        lock.bills.map((bill) => ({ name: bill.name, balancePence: bill.amountPence })),
        dashboard.bills.map((bill) => ({ name: bill.name, balancePence: bill.amountPence })),
      ));
    }
    if (lock.providers !== undefined) {
      differences.push(...balanceDifferences(
        'Provider',
        lock.providers.map((provider) => ({ name: provider.name, balancePence: provider.balancePence })),
        providerBalancesForYear(ds, year, monthEnd(year, month)).map((provider) => ({ name: provider.name, balancePence: provider.balancePence })),
      ));
    }

    if (differences.length) {
      differing += 1;
      issues.push(`${key}: ${differences.join('; ')}`);
    }
  }

  if (!issues.length) {
    return {
      id: 'locked-month-drift',
      title: 'Locked month snapshots',
      severity: 'ok',
      summary: `${locks.length} locked month${locks.length === 1 ? '' : 's'} still match the live balances and bills.`,
      items: [],
      action: { label: 'Open Month end', view: 'monthEnd' },
    };
  }

  return {
    id: 'locked-month-drift',
    title: 'Locked months have drifted',
    severity: 'warning',
    summary: `${differing} locked month${differing === 1 ? '' : 's'} no longer match the live data behind the snapshot.`,
    items: issues,
    action: { label: 'Review Month end', view: 'monthEnd' },
  };
}

/**
 * Direct statement-vs-snapshot comparison.
 *
 * A lock records each account's closing balance. Re-running that month's
 * statement must reproduce the same closing figure; when it does not, history
 * has changed behind the lock and the owner needs to see it rather than guess.
 */
export function statementSnapshotFindings(ds: Dataset, engine: Engine): string[] {
  const findings: string[] = [];
  for (const [key, lock] of Object.entries(ds.monthLocks ?? {})) {
    if (!lock || !Array.isArray(lock.accounts) || lock.accounts.length === 0) continue;
    const match = /^(\d{4})-(\d{2})$/.exec(key);
    if (!match) continue;
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (month < 1 || month > 12) continue;
    for (const account of lock.accounts) {
      const closing = engine.statement(account.name, year, month).closingPence;
      const snapshot = Number(account.balancePence) || 0;
      if (closing !== snapshot) {
        findings.push(`${key} · ${account.name}: locked ${money(snapshot)} vs statement ${money(closing)} (differs by ${money(closing - snapshot)}).`);
      }
    }
  }
  return findings;
}

function statementCheck(ds: Dataset, engine: Engine): HealthCheck {
  const findings = statementSnapshotFindings(ds, engine);
  if (!findings.length) {
    return {
      id: 'statement-snapshot',
      title: 'Statements against locked snapshots',
      severity: 'ok',
      summary: 'Every locked month still reproduces its recorded account closing balances.',
      items: [],
      action: { label: 'Open Month end', view: 'monthEnd' },
    };
  }
  return {
    id: 'statement-snapshot',
    title: 'Statements disagree with a locked snapshot',
    severity: 'warning',
    summary: `${findings.length} account closing balance${findings.length === 1 ? '' : 's'} no longer match the month that was locked.`,
    items: findings,
    action: { label: 'Review Month end', view: 'monthEnd' },
  };
}

function dormantAccountCheck(ds: Dataset): HealthCheck {
  const year = ds.settings.targetYear;
  const moved = new Set(
    ds.transactions
      .filter((transaction) => transaction.autoBill !== true && transaction.date.slice(0, 4) === String(year))
      .map((transaction) => transaction.account),
  );
  const dormant = ds.accounts.filter((account) => account.active && !moved.has(account.name));
  if (!dormant.length) {
    return {
      id: 'dormant-accounts',
      title: 'Dormant accounts',
      severity: 'ok',
      summary: `Every active account has a movement in ${year}.`,
      items: [],
      action: { label: 'Open Accounts', view: 'accounts' },
    };
  }
  return {
    id: 'dormant-accounts',
    title: 'Active accounts with no movements',
    severity: 'info',
    summary: `${dormant.length} active account${dormant.length === 1 ? '' : 's'} had no movement in ${year}. This is a note, not an error.`,
    items: dormant.map((account) => `${account.name}: no non-generated transaction in ${year}.`),
    action: { label: 'Review in Accounts', view: 'accounts' },
  };
}

function syncConflictCheck(count: number): HealthCheck {
  if (count <= 0) {
    return {
      id: 'sync-conflicts',
      title: 'Sync conflicts',
      severity: 'ok',
      summary: 'No unresolved sync conflicts are waiting for a decision.',
      items: [],
      action: { label: 'Open Settings', view: 'settings' },
    };
  }
  return {
    id: 'sync-conflicts',
    title: 'Unresolved sync conflicts',
    severity: 'warning',
    summary: `${count} conflict${count === 1 ? '' : 's'} need a local-or-remote choice. Both copies remain available until you decide.`,
    items: [`${count} unresolved conflict${count === 1 ? '' : 's'}.`],
    action: { label: 'Open Settings', view: 'settings' },
  };
}

function syncStateCheck(sync: DataHealthOptions['sync']): HealthCheck {
  if (!sync) {
    return {
      id: 'sync-state',
      title: 'Cloud sync',
      severity: 'ok',
      summary: 'Cloud sync is not enabled for this workspace.',
      items: [],
    };
  }
  const pending = Math.max(0, sync.pending ?? 0);
  const problem = sync.phase === 'error' || sync.phase === 'conflict' || sync.phase === 'offline' || pending > 0;
  if (!problem) {
    return {
      id: 'sync-state',
      title: 'Cloud sync',
      severity: 'ok',
      summary: sync.lastSyncedAt ? `Last synced ${sync.lastSyncedAt}.` : 'Cloud sync is ready.',
      items: [],
      action: { label: 'Open Settings', view: 'settings' },
    };
  }
  const details = [
    sync.phase ? `Phase: ${sync.phase}.` : '',
    pending ? `${pending} change${pending === 1 ? '' : 's'} waiting to push.` : '',
    sync.message ?? '',
  ].filter(Boolean);
  return {
    id: 'sync-state',
    title: sync.phase === 'conflict' ? 'Sync conflict needs a decision' : 'Cloud sync is not up to date',
    severity: 'warning',
    summary: 'The current budget is safe on this device, but the cloud copy is behind or needs attention.',
    items: details,
    action: { label: 'Open sync settings', view: 'settings' },
  };
}

function backupAgeCheck(backup: DataHealthOptions['backup']): HealthCheck {
  const now = backup?.now ?? new Date().toISOString();
  const candidates = [backup?.lastExportedAt, backup?.lastRestorePointAt].filter((value): value is string => Boolean(value));
  if (!candidates.length) {
    return {
      id: 'backup-age',
      title: 'Encrypted backups',
      severity: 'info',
      summary: 'No encrypted backup or restore point is recorded on this device yet.',
      items: ['Create an encrypted backup in Settings → Data & backups before a large edit or import.'],
      action: { label: 'Open backups', view: 'settings' },
    };
  }
  const latest = candidates.sort().at(-1) as string;
  const ageDays = Math.max(0, Math.floor((Date.parse(now) - Date.parse(latest)) / 86_400_000));
  if (!Number.isFinite(ageDays) || ageDays > 30) {
    return {
      id: 'backup-age',
      title: 'Encrypted backup is old',
      severity: 'warning',
      summary: `The newest encrypted backup or restore point is ${Number.isFinite(ageDays) ? `${ageDays} days` : 'an unknown time'} old.`,
      items: ['Create a fresh restore point in Settings → Data & backups.'],
      action: { label: 'Open backups', view: 'settings' },
    };
  }
  return {
    id: 'backup-age',
    title: 'Encrypted backups',
    severity: 'ok',
    summary: `The newest encrypted backup is ${ageDays === 0 ? 'from today' : `${ageDays} day${ageDays === 1 ? '' : 's'} old`}.`,
    items: [],
    action: { label: 'Open backups', view: 'settings' },
  };
}

/** A-07: report what the load-time repair changed, rather than hiding it. */
function schemaRepairCheck(ds: Dataset): HealthCheck {
  const repairs = Array.isArray((ds as any).meta?.schemaRepairs)
    ? (ds as any).meta.schemaRepairs.filter((entry: unknown): entry is string => typeof entry === 'string')
    : [];
  if (!repairs.length) {
    return {
      id: 'schema-repairs',
      title: 'Saved document',
      severity: 'ok',
      summary: 'The saved budget opened without repairs.',
      items: [],
    };
  }
  return {
    id: 'schema-repairs',
    title: 'Saved document was repaired',
    severity: 'info',
    summary: `${repairs.length} repair${repairs.length === 1 ? ' was' : 's were'} applied when this budget loaded. Usable values were kept and nothing was recalculated.`,
    items: repairs.slice(-5),
    action: { label: 'Open backups', view: 'settings' },
  };
}

/** A-09: warn before a growing document fills the browser cache. */
function capacityCheck(ds: Dataset): HealthCheck {
  const report = capacityReport(ds);
  return {
    id: 'capacity',
    title: 'Storage headroom',
    severity: report.level === 'ok' ? 'ok' : report.level,
    summary: report.message,
    items: [],
    action: { label: 'Open backups', view: 'settings' },
  };
}

export function buildDataHealth(ds: Dataset, engine: Engine, options: DataHealthOptions = {}): DataHealthReport {
  const periodYear = Number.isInteger(options.year) ? Number(options.year) : ds.settings.targetYear;
  const rawMonth = Number.isInteger(options.month) ? Number(options.month) : Number(ds.settings.asOfDate.slice(5, 7));
  const periodMonth = rawMonth >= 1 && rawMonth <= 12 ? rawMonth : 12;
  const checks = [
    unknownAccountCheck(ds),
    duplicateCheck(ds),
    unmatchedBillsCheck(ds, engine, periodYear, periodMonth),
    importGapsCheck(ds, periodYear, periodMonth),
    providerYearCheck(ds),
    billLinkCheck(ds, options.sheets ?? []),
    billChangeCheck(ds),
    lockedMonthCheck(ds, engine),
    statementCheck(ds, engine),
    dormantAccountCheck(ds),
    syncConflictCheck(options.syncConflicts ?? 0),
    syncStateCheck(options.sync),
    backupAgeCheck(options.backup),
    schemaRepairCheck(ds),
    capacityCheck(ds),
  ];

  const counts: Record<HealthSeverity, number> = { ok: 0, info: 0, warning: 0, critical: 0 };
  for (const check of checks) counts[check.severity] += 1;

  return {
    status: counts.critical ? 'critical' : counts.warning ? 'warning' : 'ok',
    counts,
    issueCount: counts.warning + counts.critical,
    checks,
    stats: {
      transactions: ds.transactions.length,
      accounts: ds.accounts.length,
      people: ds.people.length,
      cards: ds.cards.length,
      bills: ds.bills.length,
      providers: Object.keys(ds.providers ?? {}).length,
      lockedMonths: Object.keys(ds.monthLocks ?? {}).length,
    },
  };
}
