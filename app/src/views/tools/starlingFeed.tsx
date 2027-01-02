import { useEffect, useMemo, useRef, useState } from 'react';
import { primaryAccountName, type Dataset } from '../../../../core/engine';
import type { ViewProps } from '../../types';
import { Badge, Field, Section } from '../../components';
import { dateUk, gbp, todayIso } from '../../format';
import { importOutOfWindow, importWindowEnd } from '../../../../core/importLimits';
import {
  normaliseStarlingAccounts, starlingBalance, starlingFetchWindow, starlingImportRows, starlingLatestWindow,
  type StarlingAccount, type StarlingBalance,
} from '../../../../core/starling';
import type { StageCandidate, StageRow } from './staging';
import { PersonImportPanel } from './personImportPanel';
import type { ImportRule } from '../../../../core/importRules';
import { PSEUDO_ACCOUNTS } from '../../../../core/accounts';
import { currentStarlingBridge } from '../../starlingNative';

type StarlingFeedProps = Pick<ViewProps, 'notify'> & {
  ds: Dataset;
  /** First day of the open period, matched to the open month in the top bar. */
  periodStart: string;
  /** The reviewed rows already in the grid, so a rule can be applied at once. */
  staged: StageRow[];
  stageCandidates: (candidates: StageCandidate[], source: string, mode?: 'replace' | 'merge', refreshStarling?: boolean) => void;
  clearImportError: () => void;
  onFeedAccountChange: (next: string) => void;
  onSaveRules: (rules: ImportRule[], removeIds: string[]) => void;
  onRemoveRules: (ruleIds: string[]) => void;
};

/**
 * The Starling personal-API feed: the Windows bridge, or on iPhone the shell's
 * local server. It owns its own token state and hands reviewed rows to the
 * import grid; it never writes to the budget itself.
 */
export function StarlingFeedSection({
  ds, periodStart, notify, staged, stageCandidates, clearImportError, onFeedAccountChange, onSaveRules, onRemoveRules,
}: StarlingFeedProps) {
  const starlingBridge = useMemo(() => currentStarlingBridge() ?? undefined, []);
  const [bankToken, setBankToken] = useState('');
  const [bankHasToken, setBankHasToken] = useState(false);
  const [bankSecure, setBankSecure] = useState(true);
  const [bankAccounts, setBankAccounts] = useState<StarlingAccount[]>([]);
  const [bankAccountUid, setBankAccountUid] = useState('');
  const [bankBusy, setBankBusy] = useState(false);
  const [bankError, setBankError] = useState('');
  const [bankBalance, setBankBalance] = useState<StarlingBalance | null>(null);
  const [checking, setChecking] = useState(false);
  // Where the reviewed rows land. Petrol and Other are cash ledgers, not bank
  // accounts, so they are offered here as well as the bank and people accounts.
  const [feedInto, setFeedInto] = useState(
    ds.accounts.find((entry) => entry.name === primaryAccountName(ds))?.name
      ?? ds.accounts[0]?.name ?? '',
  );
  const intoNames = [
    ...ds.accounts.map((entry) => entry.name),
    ...ds.people.filter((person) => person.active !== false).map((person) => person.shortName),
    ...PSEUDO_ACCOUNTS,
  ];
  // Each account is checked once per visit, so switching accounts back and forth
  // does not pull the same month again.
  const pulledAccounts = useRef<Set<string>>(new Set());
  const checkRun = useRef(0);
  // Only this feed's rows count as "this pull"; a CSV staged in the same visit
  // is a different source.
  const starlingStaged = useMemo(() => staged.filter((row) => row.id.startsWith('starling_')), [staged]);

  useEffect(() => {
    if (!starlingBridge) return;
    let cancelled = false;
    void starlingBridge.status().then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        setBankError(result.error ?? 'The Starling token status could not be read.');
        return;
      }
      setBankHasToken(Boolean(result.value?.hasToken));
      setBankSecure(Boolean(result.value?.secureStorage));
    }).catch(() => {
      if (!cancelled) setBankError('The Starling token status could not be read.');
    });
    return () => { cancelled = true; };
  }, [starlingBridge]);

  const importThrough = importWindowEnd(ds.settings.asOfDate, todayIso());

  /** The bank's own figures, so the ledger is reconciled against what Starling says. */
  const loadBalance = async (accountUid: string) => {
    if (!starlingBridge || !accountUid) return;
    const result = await starlingBridge.balance({ accountUid });
    if (!result.ok) {
      setBankBalance(null);
      setBankError(result.error ?? 'The Starling balance could not be loaded.');
      return;
    }
    setBankBalance(starlingBalance(result.value));
  };

  useEffect(() => {
    if (!bankHasToken || !bankAccountUid) { setBankBalance(null); return; }
    void loadBalance(bankAccountUid);
  }, [bankHasToken, bankAccountUid, starlingBridge]);

  const loadStarlingAccounts = async () => {
    if (!starlingBridge) return [];
    setBankError('');
    const result = await starlingBridge.accounts();
    if (!result.ok) {
      setBankError(result.error ?? 'Starling accounts could not be loaded.');
      return [];
    }
    const accounts = normaliseStarlingAccounts(result.value);
    setBankAccounts(accounts);
    setBankAccountUid((current) => accounts.some((entry) => entry.accountUid === current)
      ? current
      : (accounts.find((entry) => entry.currency === 'GBP')?.accountUid ?? accounts[0]?.accountUid ?? ''));
    if (accounts.length === 0) setBankError('Starling returned no usable accounts for this token.');
    return accounts;
  };

  const saveStarlingToken = async () => {
    if (!starlingBridge) return;
    const token = bankToken.trim();
    if (!token) {
      setBankError('Paste a Starling personal access token first.');
      return;
    }
    setBankBusy(true);
    setBankError('');
    try {
      const saved = await starlingBridge.saveToken(token);
      setBankToken('');
      if (!saved.ok) {
        setBankError(saved.error ?? 'The Starling token could not be saved.');
        return;
      }
      setBankHasToken(Boolean(saved.value?.hasToken));
      setBankSecure(Boolean(saved.value?.secureStorage));
      notify('Starling token saved in this device’s encrypted store');
      await loadStarlingAccounts();
    } catch {
      setBankToken('');
      setBankError('The Starling token could not be saved.');
    } finally {
      setBankBusy(false);
    }
  };

  const forgetStarlingToken = async () => {
    if (!starlingBridge) return;
    if (!confirm('Forget the Starling token on this device? This removes FinanceHub’s stored token. Revoke it separately in the Starling developer portal if you want to invalidate it.')) return;
    setBankBusy(true);
    setBankError('');
    try {
      const result = await starlingBridge.forget();
      if (!result.ok) {
        setBankError(result.error ?? 'The Starling token could not be removed.');
        return;
      }
      setBankHasToken(false);
      setBankAccounts([]);
      setBankAccountUid('');
      pulledAccounts.current.clear();
      setChecking(false);
      notify('Starling token forgotten');
    } catch {
      setBankError('The Starling token could not be removed.');
    } finally {
      setBankBusy(false);
    }
  };

  /**
   * Pull one account's feed into the review grid. Starling returns settled and
   * pending items together; pending rows are flagged and nothing is written to
   * the budget until the owner adds the rows they want.
   */
  const pullFeed = async (
    selected: StarlingAccount,
    range: { min: string; max: string; problem: string | null },
    source: 'auto' | 'manual',
  ): Promise<boolean> => {
    if (!starlingBridge) return false;
    if (range.problem) {
      setBankError(range.problem);
      return false;
    }
    setBankBusy(true);
    setBankError('');
    try {
      const result = await starlingBridge.transactions({
        accountUid: selected.accountUid,
        categoryUid: selected.defaultCategoryUid,
        min: range.min,
        max: range.max,
      });
      if (!result.ok) {
        setBankError(result.error ?? 'Starling transactions could not be loaded.');
        return false;
      }
      const rows = starlingImportRows(result.value);
      const candidates = rows.map((row) => ({
        id: `starling_${row.id}`,
        date: row.date,
        description: row.description,
        amountPence: row.amountPence,
        type: row.type,
        pending: row.pending,
        outOfWindow: importOutOfWindow(row.date, periodStart, ds.settings.asOfDate, todayIso()),
        // The account chosen beside the Starling account; a rule that names an
        // account still wins, and the owner can change any row in the grid.
        ...(feedInto ? { targetAccount: feedInto } : {}),
      }));
      const pendingCount = rows.filter((row) => row.pending).length;
      void loadBalance(selected.accountUid);
      // Merge, never replace: a CSV (or an edit) already in the review grid is
      // the owner's work, and a pull that finds nothing must leave it alone.
      if (rows.length > 0) stageCandidates(candidates, `Starling — ${selected.name}`, 'merge', true);
      clearImportError();
      const afterAsOf = rows.filter((row) => row.date > ds.settings.asOfDate).length;
      // An automatic check stays quiet when there is nothing new; a manual fetch
      // always answers, including “none in this range”.
      if (source === 'manual' || rows.length > 0) {
        notify(rows.length === 0
          ? 'No Starling transactions in this range'
          : `${rows.length} Starling transaction${rows.length === 1 ? '' : 's'} loaded — review before adding${pendingCount > 0 ? ` (${pendingCount} pending)` : ''}${afterAsOf > 0 ? ` (${afterAsOf} after your As-of date of ${dateUk(ds.settings.asOfDate)})` : ''}`);
      }
      return true;
    } catch {
      setBankError('Starling transactions could not be loaded.');
      return false;
    } finally {
      setBankBusy(false);
    }
  };

  const fetchStarling = async () => {
    if (!starlingBridge || !bankHasToken) return;
    const selected = bankAccounts.find((entry) => entry.accountUid === bankAccountUid);
    if (!selected) {
      setBankError('Choose a Starling account first.');
      return;
    }
    if (selected.currency && selected.currency !== 'GBP') {
      setBankError('This budget is in GBP. Choose a GBP Starling account.');
      return;
    }
    await pullFeed(
      selected,
      starlingFetchWindow(periodStart, ds.settings.asOfDate, todayIso()),
      'manual',
    );
  };

  // A saved token loads its account list without the owner pressing anything.
  useEffect(() => {
    if (!starlingBridge || !bankHasToken || bankAccounts.length > 0) return;
    void loadStarlingAccounts();
  }, [starlingBridge, bankHasToken, bankAccounts.length]);

  /**
   * A saved token is enough: opening Import checks the selected account on its
   * own for the latest settled and pending rows. It runs once per account per
   * visit and never adds anything — the rows land in the review grid.
   */
  useEffect(() => {
    if (!starlingBridge || !bankHasToken || !bankAccountUid) return;
    if (pulledAccounts.current.has(bankAccountUid)) return;
    const selected = bankAccounts.find((entry) => entry.accountUid === bankAccountUid);
    if (!selected) return;
    const run = checkRun.current + 1;
    checkRun.current = run;
    setChecking(true);
    // Claim the account before the request so a re-render cannot start a second
    // check; a failure gives it back for the next attempt.
    pulledAccounts.current.add(bankAccountUid);
    void pullFeed(
      selected,
      starlingLatestWindow(periodStart, ds.settings.asOfDate, todayIso()),
      'auto',
    ).then((ok) => {
      if (!ok) pulledAccounts.current.delete(bankAccountUid);
    }).finally(() => {
      if (checkRun.current === run) setChecking(false);
    });
  }, [starlingBridge, bankHasToken, bankAccountUid, bankAccounts]);

  if (!starlingBridge) return null;

  return (
      <Section
        className="starling-feed"
        title="Starling personal feed"
        sub="Read-only import from your own Starling account — not Open Banking"
        actions={<Badge tone={checking ? 'amber' : bankHasToken ? 'green' : 'blue'}>
          {checking ? 'Checking Starling…' : bankHasToken ? 'Token saved' : 'Setup'}
        </Badge>}
      >
        <div style={{ padding: 16, display: 'grid', gap: 12 }}>
          <div className="notice info">
            <strong>This is Starling’s own personal API, not an Open Banking/AISP connection.</strong>{' '}
            It reads only the Starling account you link with a personal access token. The token is stored in this
            device’s OS-encrypted store, not in the budget, a backup or cloud sync. Rows are read-only and enter the
            review grid above; nothing is posted automatically.
          </div>

          {!bankSecure && (
            <div className="notice danger">
              This device’s secure storage is unavailable, so FinanceHub will not save a bank token.
            </div>
          )}

          {starlingBridge && !bankHasToken && (
            <>
              <div className="form-grid">
                <Field
                  label="Starling personal access token"
                  hint="Create it in the Starling developer portal with account:read and transaction:read. It is like a password — do not share it."
                >
                  <input
                    className="input"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={bankToken}
                    onChange={(event) => setBankToken(event.target.value)}
                    placeholder="Paste the token"
                  />
                </Field>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button className="btn primary" onClick={() => void saveStarlingToken()} disabled={bankBusy || !bankToken.trim()}>
                  {bankBusy ? 'Saving…' : 'Save token'}
                </button>
                <a className="btn ghost" href="https://developer.starlingbank.com/personal" target="_blank" rel="noreferrer">
                  Open Starling developer portal ↗
                </a>
              </div>
              <div className="muted small">
                FinanceHub does not ask for your Starling password, PIN or one-time code. Revoke the token in the Starling developer portal when you no longer need it.
              </div>
            </>
          )}

          {starlingBridge && bankHasToken && (
            <>
              {bankBalance && (
                <div className="metric-list">
                  <div className="metric">
                    <span>Cleared balance</span>
                    <strong>{gbp(bankBalance.clearedPence)}</strong>
                  </div>
                  <div className="metric">
                    <span>Effective balance</span>
                    <strong>{gbp(bankBalance.effectivePence)}</strong>
                  </div>
                  <div className="metric">
                    <span>Pending</span>
                    <strong>{gbp(bankBalance.pendingPence)}</strong>
                  </div>
                  <div className="metric">
                    <span>Available to spend</span>
                    <strong>{gbp(bankBalance.availablePence)}</strong>
                  </div>
                </div>
              )}
              <div className="toolbar" style={{ padding: 0, border: 0 }}>
                <select
                  className="select"
                  aria-label="Starling account"
                  value={bankAccountUid}
                  onChange={(event) => setBankAccountUid(event.target.value)}
                  disabled={bankBusy}
                >
                  <option value="">{bankAccounts.length ? 'Choose a Starling account' : 'No accounts loaded'}</option>
                  {bankAccounts.map((entry) => (
                    <option key={entry.accountUid} value={entry.accountUid}>
                      {entry.name}{entry.currency ? ` · ${entry.currency}` : ''}{entry.accountType ? ` · ${entry.accountType}` : ''}
                    </option>
                  ))}
                </select>
                <select
                  className="select"
                  aria-label="Add Starling rows into"
                  value={feedInto}
                  onChange={(event) => {
                    setFeedInto(event.target.value);
                    onFeedAccountChange(event.target.value);
                  }}
                  disabled={bankBusy}
                >
                  {!intoNames.includes(feedInto) && <option value={feedInto}>{feedInto || 'Choose an account'}</option>}
                  <optgroup label="Bank accounts">
                    {ds.accounts.map((entry) => <option key={entry.name} value={entry.name}>{entry.name}</option>)}
                  </optgroup>
                  {ds.people.filter((person) => person.active !== false).length > 0 && (
                    <optgroup label="People">
                      {ds.people.filter((person) => person.active !== false).map((person) => (
                        <option key={person.shortName} value={person.shortName}>{person.shortName}</option>
                      ))}
                    </optgroup>
                  )}
                  <optgroup label="Cash accounts">
                    {PSEUDO_ACCOUNTS.map((name) => <option key={name} value={name}>{name}</option>)}
                  </optgroup>
                </select>
                <button className="btn" onClick={() => void loadStarlingAccounts()} disabled={bankBusy}>
                  {bankBusy ? 'Working…' : 'Refresh accounts'}
                </button>
                <button className="btn primary" onClick={() => void fetchStarling()} disabled={bankBusy || !bankAccountUid}>
                  {bankBusy ? 'Working…' : 'Fetch settled and pending'}
                </button>
                <button className="btn ghost" onClick={() => void forgetStarlingToken()} disabled={bankBusy}>
                  Forget token
                </button>
              </div>
              <div className="muted small">
                The latest month is checked automatically when this page opens, so new settled and pending rows appear without a fetch. Fetch again to cover {dateUk(periodStart)} through today, or through the As-of date when that is later. Rows dated up to {dateUk(importThrough)} can be added; adding a row dated after the As-of date ({dateUk(ds.settings.asOfDate)}) moves that date forward, up to today. Pending rows are flagged in the grid because their amount or date can still move, and reversed items are left out. The balance figures are Starling’s own, not the ledger’s.
              </div>
            </>
          )}

          <PersonImportPanel
            ds={ds}
            staged={starlingStaged}
            onSaveRules={onSaveRules}
            onRemoveRules={onRemoveRules}
          />

          {bankError && <div className="notice danger">{bankError}</div>}
        </div>
      </Section>
  );
}
