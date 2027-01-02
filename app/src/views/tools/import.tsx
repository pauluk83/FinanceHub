import { useEffect, useState } from 'react';
import type { ViewProps } from '../../types';
import { Badge, Empty, Field, Section, Table } from '../../components';
import { dateTimeUk, dateUk, gbp, todayIso } from '../../format';
import { detectDuplicates } from '../../../../core/importDedupe';
import { scheduleChecker } from '../../../../core/importFlags';
import {
  countCsvRows, csvFileProblem, csvRowProblem, importOutOfWindow, importWindowEnd, openPeriodStart,
} from '../../../../core/importLimits';
import { advanceAsOfToLatestTransaction, primaryAccountName } from '../../../../core/engine';
import {
  CSV_DELIMITERS, CSV_PROFILE_LIMIT, builtInCsvRows, detectCsvProfile, guessDelimiter, mapCsvRows,
  normaliseProfile, parseDelimited, type CsvDelimiter, type CsvProfile,
} from '../../../../core/csvMapping';
import { batchLockedMonths, commitImportBatch, undoImportBatch } from '../../../../core/reconciliation';
import { classifyAccount, importAccountTarget, PSEUDO_ACCOUNTS } from '../../../../core/accounts';
import { categoryOptions, normaliseCategory, normaliseTags } from '../../../../core/categories';
import { ruleFieldText, suggestForTransaction, type ImportRule } from '../../../../core/importRules';
import {
  applyStagingDefaults, isReadyToAdd, mergeStagedRows, reviewGroups, withScheduleFlags,
  type StageCandidate, type StageRow,
} from './staging';
import { StarlingFeedSection } from './starlingFeed';
import { onIncomingImport, takeIncomingImport } from '../../incomingImport';
import { extractPdfText } from '../../../../core/pdfText';
import { looksLikePdf, parseStatementLines, statementToCsv } from '../../../../core/pdfStatement';
import {
  applyGuess, buildGuessRequest, monthlyPicture, type MonthlyPicture,
} from '../../aiImport';
import { aiWorkspace, askGuess } from '../../aiClient';
import { readStarterDraft, writeStarterDraft } from '../../starterSetup';

/** One parser for the built-in path and the column-mapping wizard. */
const parseCsv = (text: string, delimiter: CsvDelimiter = ',') => parseDelimited(text, delimiter);

export function ImportView({ ds, engine, month, year, update, go, notify, userId, workspace: workspaceMode }: ViewProps) {
  const [staging, setStaging] = useState<StageRow[]>([]);
  // The row whose checkbox was just toggled; focus follows it to its new group.
  const [toggleFocus, setToggleFocus] = useState<string | null>(null);
  const [guessing, setGuessing] = useState(false);
  const [picture, setPicture] = useState<MonthlyPicture | null>(null);
  const [fileName, setFileName] = useState('');
  // What a PDF statement gave us: pages read and rows found, or why not.
  const [pdfNote, setPdfNote] = useState('');
  const [error, setError] = useState('');
  const [rawGrid, setRawGrid] = useState<string[][] | null>(null);
  const [rawDelimiter, setRawDelimiter] = useState<CsvDelimiter>(',');
  const [mappingOpen, setMappingOpen] = useState(false);
  const [profileDraft, setProfileDraft] = useState<CsvProfile | null>(null);
  const [profileName, setProfileName] = useState('');
  const [account, setAccount] = useState(
    ds.accounts.find((a) => a.name === primaryAccountName(ds))?.name ?? ds.accounts[0]?.name ?? '',
  );
  // Imports run to today even when the As-of date has not caught up yet; adding a
  // row dated after it moves the As-of date forward (never past today).
  const importThrough = importWindowEnd(ds.settings.asOfDate, todayIso());
  // The open period follows the open month shown in the top bar, not the lock
  // cutoff that can still point at the month before.
  const periodStart = openPeriodStart(
    (y, m) => engine.monthlySummary(y, m).locked,
    year,
    month,
    ds.settings.lockCutoff,
    importThrough,
  );
  const duplicateCount = staging.filter((r) => r.duplicateWith).length;
  const outsideCount = staging.filter((r) => r.outOfWindow).length;
  const ready = staging.filter(isReadyToAdd);
  // Ticked rows sit above the Add button; the rest sit below it. Both groups
  // show the newest row first, and the button adds the rows in the top group.
  const { likely: likelyRows, other: otherRows } = reviewGroups(staging);

  // A bank feed (Starling or Enable Banking) is the only place a person can be
  // the target, because only there does the money leave the owner's own account.
  const isBankFeedRow = (id: string) => id.startsWith('starling_');
  /** A person target only applies to a bank feed import; a bank target applies anywhere. */
  const allowedRuleTarget = (id: string, target: string | undefined): string | undefined => {
    const name = String(target ?? '').trim();
    if (!name) return undefined;
    if (isBankFeedRow(id)) return name;
    return ds.people.some((entry) => entry.shortName === name) ? undefined : name;
  };

  const stageCandidates = (candidates: StageCandidate[], source: string, mode: 'replace' | 'merge' = 'replace', refreshStarling = false) => {
    const existing = ds.transactions.filter((t) => t.autoBill !== true);
    const checker = scheduleChecker(ds);
    const suggestions = candidates.map((candidate) => suggestForTransaction(ds.importRules ?? [], {
      description: candidate.description,
      account,
      amountPence: candidate.amountPence,
    }));
    const targets = candidates.map((candidate, index) => {
      // A rule that names an account wins; otherwise the account chosen beside
      // the bank feed (or in the grid) stays on the row.
      const ruleTarget = allowedRuleTarget(candidate.id, suggestions[index].targetAccount);
      const chosenTarget = candidate.targetAccount
        ? allowedRuleTarget(candidate.id, candidate.targetAccount)
        : undefined;
      return ruleTarget ?? chosenTarget;
    });
    const flags = detectDuplicates(existing, candidates.map((candidate, index) => ({
      ...candidate,
      targetAccount: targets[index],
    })));
    const prepared = candidates.map((candidate, index) => {
      const suggestion = suggestions[index];
      const ruleTarget = allowedRuleTarget(candidate.id, suggestion.targetAccount);
      const target = targets[index];
      const keepRule = Boolean(target) || Boolean(suggestion.category) || suggestion.tags.length > 0 || Boolean(suggestion.name);
      // The rules sheet is the only naming authority: the merchant dictionary
      // seeds those rules, so a name amended or removed there takes effect here.
      const preparedRow: StageRow = {
        ...candidate,
        duplicateWith: flags[index],
        add: false,
        comment: suggestion.name || candidate.description,
        category: suggestion.category || undefined,
        tags: suggestion.tags.length > 0 ? suggestion.tags : undefined,
        targetAccount: target,
        accountSource: ruleTarget ? 'rule' : undefined,
        // The account chosen beside the feed is a default, not the owner's edit
        // in this grid, so a rule that names someone still moves the row.
        ruleId: keepRule ? suggestion.rule?.id : undefined,
        ruleLabel: keepRule && suggestion.rule ? (suggestion.rule.label || ruleFieldText(suggestion.rule)) : undefined,
      };
      const flagged = applyStagingDefaults(checker, preparedRow, account);
      // Bills and benefits already in the plan start unticked. Pending bank rows
      // are ticked like settled ones; untick any you expect to change first.
      return {
        ...flagged,
        add: flags[index] === null && !candidate.outOfWindow && !flagged.benefit && !flagged.scheduledBill,
      };
    });
    const recalculateRow = (row: StageRow): StageRow => {
      const updated = withScheduleFlags(checker, row, account);
      return (updated.benefit || updated.scheduledBill) && !(row.benefit || row.scheduledBill)
        ? { ...updated, add: false }
        : updated;
    };
    setStaging((current) => (mode === 'merge'
      ? mergeStagedRows(current, prepared, { refreshStarling, recalculateRow })
      : prepared));
    setFileName((current) => (mode === 'merge' && current ? current : source));
  };

  /**
   * Re-run the rules over the review grid. A rule may move a row to a person's
   * account and set the category the log uses; an account the owner chose in the
   * grid stays theirs, even when a later rule names someone else. A removed
   * rule's own fields are cleared before the remaining rules run, so a deleted
   * category or person does not linger on a row already in the grid.
   */
  const applyRulesToStaging = (rules: readonly ImportRule[], removedRules: readonly ImportRule[] = []) => {
    const checker = scheduleChecker(ds);
    setStaging((rows) => rows.map((row) => {
      const manual = row.accountSource === 'manual';
      const removedRule = row.ruleId ? removedRules.find((rule) => rule.id === row.ruleId) : undefined;
      let base: StageRow = row;
      if (removedRule) {
        const rowTags = row.tags ?? [];
        const ruleTags = removedRule.tags ?? [];
        const sameTags = rowTags.length === ruleTags.length && rowTags.every((tag) => ruleTags.includes(tag));
        const sameCategory = normaliseCategory(row.category ?? '') === normaliseCategory(removedRule.category ?? '');
        const sameTarget = !manual && row.targetAccount === removedRule.targetAccount;
        base = {
          ...row,
          // Clear what the rule had set; a category, tag or account the owner
          // edited to a different value stays theirs.
          category: sameCategory ? undefined : row.category,
          tags: sameTags ? undefined : row.tags,
          targetAccount: sameTarget ? undefined : row.targetAccount,
          accountSource: sameTarget ? undefined : row.accountSource,
          ruleId: undefined,
          ruleLabel: undefined,
        };
      }
      const suggestion = suggestForTransaction(rules, {
        description: base.description,
        account,
        amountPence: base.amountPence,
      });
      // A rule wins; otherwise the row keeps the account it already carries —
      // the feed's default, or the account the owner chose in this grid.
      const ruleTarget = allowedRuleTarget(base.id, suggestion.targetAccount);
      const target = manual ? base.targetAccount : ruleTarget ?? base.targetAccount;
      const keepRule = Boolean(target) || Boolean(suggestion.category) || suggestion.tags.length > 0 || Boolean(suggestion.name);
      const nextRow: StageRow = {
        ...base,
        comment: suggestion.name || base.comment || base.description,
        category: suggestion.category || base.category,
        tags: suggestion.tags.length > 0 ? suggestion.tags : base.tags,
        targetAccount: target,
        accountSource: manual ? 'manual' : ruleTarget ? 'rule' : base.accountSource,
        ruleId: keepRule ? suggestion.rule?.id : undefined,
        ruleLabel: keepRule && suggestion.rule ? (suggestion.rule.label || ruleFieldText(suggestion.rule)) : undefined,
      };
      const flagged = applyStagingDefaults(checker, nextRow, account);
      return (flagged.benefit || flagged.scheduledBill) && !(row.benefit || row.scheduledBill)
        ? { ...flagged, add: false }
        : flagged;
    }));
  };

  const applySuggestions = () => {
    applyRulesToStaging(ds.importRules ?? []);
    notify('Rule suggestions applied in the review grid — nothing has been added yet');
  };

  /**
   * One AI pass over the unique merchants in the grid. It fills empty cells only,
   * and the monthly picture below the metrics is an estimate from the staged rows
   * alone. Nothing is posted from either; the owner reviews every row.
   */
  const guessWithAi = async () => {
    if (staging.length === 0) return;
    // People are a bank feed target only, so they are offered here only when a
    // bank row is in the grid — the same rule the account lists follow.
    const accounts = [
      ...ds.accounts.map((entry) => entry.name),
      ...PSEUDO_ACCOUNTS,
      ...(staging.some((row) => isBankFeedRow(row.id))
        ? ds.people.filter((person) => person.active !== false).map((person) => person.shortName)
        : []),
    ];
    const request = buildGuessRequest({ rows: staging, transactions: ds.transactions ?? [], accounts });
    if (!request) return notify('There is nothing in the grid to label yet');
    setGuessing(true);
    try {
      const workspace = await aiWorkspace(userId, workspaceMode);
      const guess = await askGuess(workspace, request);
      const applied = applyGuess(staging, guess);
      setStaging(applied.rows);
      setPicture(monthlyPicture(applied.rows));
      notify(applied.filled === 0
        ? 'The AI had no new labels for these rows — nothing changed'
        : `AI filled ${applied.filled} row${applied.filled === 1 ? '' : 's'} — check them before adding`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'The AI guess did not finish');
    } finally {
      setGuessing(false);
    }
  };

  /** A person's name rule and category rule are saved together, then applied. */
  const savePersonRules = (rules: ImportRule[], removeIds: string[]) => {
    const current = ds.importRules ?? [];
    const next = current.filter((entry) => !removeIds.includes(entry.id));
    for (const rule of rules) {
      const index = next.findIndex((entry) => entry.id === rule.id);
      if (index >= 0) next[index] = rule;
      else next.push(rule);
    }
    update((dataset) => { dataset.importRules = next; });
    // A category that changed on a saved rule must not linger on rows it had
    // already categorised; the account is re-applied by the name rule.
    const categoryChangedIds = rules
      .filter((rule) => {
        const before = current.find((entry) => entry.id === rule.id);
        return before && normaliseCategory(before.category ?? '') !== normaliseCategory(rule.category ?? '');
      })
      .map((rule) => rule.id);
    const removedRules = current.filter((entry) => removeIds.includes(entry.id) || categoryChangedIds.includes(entry.id));
    applyRulesToStaging(next, removedRules);
    const person = rules[0]?.targetAccount ?? '';
    const category = rules.find((rule) => rule.category)?.category ?? '';
    notify(`Rules saved${person ? ` — ${person}` : ''}${category ? ` · ${category}` : ''}`);
  };

  const removePersonRules = (ruleIds: string[]) => {
    const removedRules = (ds.importRules ?? []).filter((entry) => ruleIds.includes(entry.id));
    const rules = (ds.importRules ?? []).filter((entry) => !ruleIds.includes(entry.id));
    update((dataset) => { dataset.importRules = rules; });
    applyRulesToStaging(rules, removedRules);
    notify('Rules removed — their changes in the grid were cleared; edits you made yourself were kept');
  };

  /**
   * One staging path for a picked file and a CSV the iPhone app was opened with,
   * so a shared file reaches the same review grid as one chosen in the browser.
   */
  const stageText = (name: string, text: string) => {
    setFileName(name);
    setError('');
    if (!/\.pdf$/i.test(name)) setPdfNote('');
    // A new file is a new picture; the estimate must not outlive its rows.
    setPicture(null);
    const sizeProblem = csvFileProblem(text.length);
    if (sizeProblem) {
      setStaging([]);
      setError(sizeProblem);
      return;
    }
    const rowProblem = csvRowProblem(countCsvRows(text));
    if (rowProblem) {
      setStaging([]);
      setError(rowProblem);
      return;
    }
    const delimiter = guessDelimiter(text);
    const grid = parseCsv(text, delimiter);
    if (grid.length < 2) { setError('The CSV needs a header row and at least one transaction.'); return; }
    setRawGrid(grid);
    setRawDelimiter(delimiter);
    const mapped = builtInCsvRows(grid);
    if (!mapped) {
      const draft = detectCsvProfile(grid, { delimiter });
      setProfileDraft(draft);
      setProfileName(draft?.name ?? '');
      setMappingOpen(true);
      setError('The Date and Amount columns were not recognised. Map them below; nothing is imported yet.');
      return;
    }
    const candidates: Array<Omit<StageRow, 'duplicateWith' | 'add'>> = mapped.map((row, index) => ({
      id: `stage_${index + 1}`,
      ...row,
      outOfWindow: importOutOfWindow(row.date, periodStart, ds.settings.asOfDate, todayIso()),
    }));
    stageCandidates(candidates, name);
  };

  /**
   * A picked file is read by its content, not its name: a PDF statement is read
   * on this device and its rows go through the same CSV staging path, so
   * dedupe, the import window and the rules behave exactly as they do for an
   * export. A scan with no text layer says so instead of guessing.
   */
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const fileProblem = csvFileProblem(file.size);
    if (fileProblem) {
      setFileName(file.name);
      setStaging([]);
      setError(fileProblem);
      return;
    }
    // A PDF is recognised by its magic bytes, so a renamed file cannot slip a
    // binary into the CSV reader. Everything else keeps the CSV text path.
    const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
    if (!looksLikePdf(head)) {
      setPdfNote('');
      stageText(file.name, await file.text());
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    setFileName(file.name);
    setStaging([]);
    setPicture(null);
    setError('');
    setPdfNote('Reading the statement…');
    try {
      const pdf = await extractPdfText(bytes);
      if (pdf.scanned) {
        setPdfNote('');
        setError('That statement is a picture, so there is no text to read. Ask the bank for a text PDF or a CSV export.');
        return;
      }
      // Some PDFs draw their letters with a font that carries no letter table, so
      // the page comes back as codes, not words. Say that plainly.
      if (!/[A-Za-z]{2}/.test(pdf.text)) {
        setPdfNote('');
        setError('That PDF stores its letters in a way this reader cannot open, so there are no words to read. Ask the bank for a CSV export of the same period.');
        return;
      }
      const parsed = parseStatementLines(pdf.lines);
      const pages = pdf.pages === 1 ? '1 page' : `${pdf.pages} pages`;
      if (parsed.rows.length === 0) {
        const sample = pdf.lines.find((line) => line.trim()) ?? '';
        setPdfNote(`Read ${pages} from ${file.name}: ${pdf.lines.length} line${pdf.lines.length === 1 ? '' : 's'} of text, but found no rows.`);
        setError(sample ? `${parsed.reason} The first line read was “${sample.slice(0, 120)}”.` : parsed.reason);
        return;
      }
      setPdfNote(`Read ${pages} from ${file.name}: ${parsed.rows.length} row${parsed.rows.length === 1 ? '' : 's'}${parsed.skipped ? `, ${parsed.skipped} other line${parsed.skipped === 1 ? '' : 's'} skipped` : ''}.`);
      stageText(file.name, statementToCsv(parsed.rows));
    } catch {
      setPdfNote('');
      setError('That PDF could not be read. Try the bank’s CSV export instead.');
    }
  };

  // A CSV sent from the iPhone share sheet or opened from Files. It was queued
  // before this view mounted, so collect that copy and stay listening.
  useEffect(() => {
    const queued = takeIncomingImport();
    if (queued) stageText(queued.name, queued.text);
    return onIncomingImport((file) => stageText(file.name, file.text));
  }, [ds, account]);

  const applyMapping = () => {
    if (!rawGrid || !profileDraft) return;
    const rows = mapCsvRows(rawGrid, profileDraft);
    if (rows.length === 0) {
      setError('That mapping produced no rows. Check the date, amount and date-format columns.');
      return;
    }
    const candidates: Array<Omit<StageRow, 'duplicateWith' | 'add'>> = rows.map((row, index) => ({
      id: `mapped_${index + 1}`,
      ...row,
      outOfWindow: importOutOfWindow(row.date, periodStart, ds.settings.asOfDate, todayIso()),
    }));
    stageCandidates(candidates, fileName || 'Mapped CSV');
    setMappingOpen(false);
    setError('');
    notify(`${rows.length} row${rows.length === 1 ? '' : 's'} mapped — review them above before adding`);
  };

  const saveProfile = () => {
    if (!profileDraft) return;
    const profile = normaliseProfile({
      ...profileDraft,
      id: profileDraft.id || `csv_${Date.now().toString(36)}`,
      name: profileName.trim() || `${fileName || 'Bank'} profile`,
    });
    update((dataset) => {
      dataset.csvProfiles = [...(dataset.csvProfiles ?? []).filter((entry) => entry.id !== profile.id), profile].slice(-CSV_PROFILE_LIMIT);
    });
    setProfileDraft(profile);
    setProfileName(profile.name);
    notify(`${profile.name} saved for this budget`);
  };

  const loadProfile = (id: string) => {
    const profile = (ds.csvProfiles ?? []).find((entry) => entry.id === id);
    if (!profile) return;
    setProfileDraft(profile);
    setProfileName(profile.name);
    setMappingOpen(true);
    notify(`${profile.name} loaded — choose the file to map`);
  };

  const deleteProfile = (id: string) => {
    update((dataset) => { dataset.csvProfiles = (dataset.csvProfiles ?? []).filter((entry) => entry.id !== id); });
    notify('Column profile removed');
  };

  const undoBatch = (id: string) => {
    const rows = ds.transactions.filter((row) => row.importBatchId === id).length;
    if (!rows) return notify('That import has no rows left to remove');
    if (!confirm(`Remove the ${rows} row${rows === 1 ? '' : 's'} from this import? Hand-entered rows and every other import are left alone.`)) return;
    let message = '';
    update((dataset) => { message = undoImportBatch(dataset, id).message; });
    notify(message || 'That import could not be undone');
  };

  const toggle = (id: string) => {
    setStaging((rows) => rows.map((r) => (r.id === id && !r.outOfWindow ? { ...r, add: !r.add } : r)));
    setToggleFocus(id);
  };

  // A toggled row moves to the other table, so its checkbox is a new element.
  // Put keyboard focus back on it after React has moved the row.
  useEffect(() => {
    if (!toggleFocus) return;
    const box = Array.from(document.querySelectorAll<HTMLInputElement>('input[data-stage-toggle]'))
      .find((input) => input.dataset.stageToggle === toggleFocus);
    if (box) box.focus();
    setToggleFocus(null);
  }, [toggleFocus, staging]);

  // The same resolution the commit uses, so the grid never shows one account
  // while the row would land on another. Person accounts are bank-feed only.
  const targetFor = (row: StageRow) => importAccountTarget(row.targetAccount, account, ds, {
    allowPeople: isBankFeedRow(row.id),
  });
  const personAccountNames = ds.people.filter((person) => person.active !== false).map((person) => person.shortName);
  // Petrol and Other are cash ledgers, not bank accounts, but a bank row can be
  // moved to one, so every account list that can move a row offers them.
  const rowAccountNames = [...ds.accounts.map((entry) => entry.name), ...personAccountNames, ...PSEUDO_ACCOUNTS];

  /** The toolbar account is the default for CSV rows that no rule targets. */
  const changeImportAccount = (next: string) => {
    const checker = scheduleChecker(ds);
    setAccount(next);
    setStaging((rows) => rows.map((row) => {
      if (row.targetAccount || row.accountSource) return row;
      const updated = applyStagingDefaults(checker, row, next);
      return updated.scheduledBill && !row.scheduledBill ? { ...updated, add: false } : updated;
    }));
  };

  /** Starling rows that still follow the feed default move with its account list. */
  const changeFeedAccount = (next: string) => {
    const checker = scheduleChecker(ds);
    setStaging((rows) => rows.map((row) => {
      if (!row.id.startsWith('starling_') || row.accountSource) return row;
      const updated = applyStagingDefaults(checker, { ...row, targetAccount: next }, next);
      return updated.scheduledBill && !row.scheduledBill ? { ...updated, add: false } : updated;
    }));
  };

  const changeRowAccount = (row: StageRow, next: string) => {
    const checker = scheduleChecker(ds);
    setStaging((rows) => rows.map((entry) => {
      if (entry.id !== row.id) return entry;
      const updated = applyStagingDefaults(checker, { ...entry, targetAccount: next, accountSource: 'manual' }, account);
      return updated.scheduledBill && !entry.scheduledBill ? { ...updated, add: false } : updated;
    }));
  };

  const commit = () => {
    if (ready.length === 0) return;
    if (ready.some((row) => classifyAccount(targetFor(row), ds) === 'unknown')) {
      setError('Choose a recognised bank account before importing.');
      return;
    }
    const today = todayIso();
    const newest = ready.map((r) => r.date).sort().slice(-1)[0] ?? '';
    const movedTo = newest > ds.settings.asOfDate ? (newest > today ? today : newest) : '';
    update((d) => {
      // The same helper serves a CSV, a mapped profile and both bank feeds.
      commitImportBatch(d, ready.map((r) => ({
        date: r.date,
        account: targetFor(r),
        type: r.type,
        amountPence: r.amountPence,
        comments: (r.comment ?? '').trim() || r.description,
        category: r.category,
        tags: r.tags,
      })), { source: fileName || 'Bank CSV' });
      advanceAsOfToLatestTransaction(d, today);
    });
    notify(`${ready.length} transactions appended${movedTo ? ` — As-of date moved to ${dateUk(movedTo)}` : ''} — nothing was auto-posted`);
    setStaging([]);
    setPicture(null);
    setFileName('');
  };

  const mappingHeaders = rawGrid
    ? (rawGrid[0] ?? []).map((cell) => cell.replace(/^\uFEFF/, '').trim() || 'Column')
    : [];

  const columnSelect = (label: string, value: number, onChange: (next: number) => void) => (
    <Field label={label}>
      <select className="select" value={value} onChange={(event) => onChange(Number(event.target.value))}>
        {mappingHeaders.map((header, index) => (
          <option key={`${header}-${index}`} value={index}>{index + 1}. {header}</option>
        ))}
      </select>
    </Field>
  );

  const starterImport = readStarterDraft(userId)?.importing === true;
  const returnToSetup = () => {
    const current = readStarterDraft(userId);
    if (current) writeStarterDraft(userId, { ...current, importing: false });
    go('setup');
  };

  const reviewHead = ['Add?', 'Date', 'Comment', 'Account', 'Type', 'Amount', 'Category', 'Tags', 'Rule', 'Flag'];
  const reviewRow = (r: StageRow) => (
    <tr key={r.id} className={r.duplicateWith || r.outOfWindow ? 'locked' : ''}>
      <td><input type="checkbox" data-stage-toggle={r.id} checked={r.add} disabled={r.outOfWindow} onChange={() => toggle(r.id)} aria-label={`Add ${r.description}`} /></td>
      <td className="muted nowrap">{dateUk(r.date)}</td>
      <td>
        <input
          className="input compact"
          style={{ minWidth: 150 }}
          value={r.comment ?? r.description}
          placeholder="—"
          aria-label={`Comment for ${r.description}`}
          onChange={(event) => setStaging((rows) => rows.map((row) => row.id === r.id ? { ...row, comment: event.target.value } : row))}
        />
        {((r.comment ?? r.description) !== r.description) && <div className="muted small">{r.description}</div>}
        {r.pending && <Badge tone="blue">Pending</Badge>}
      </td>
      <td>
        <select
          className="select compact"
          style={{ minWidth: 120 }}
          value={targetFor(r)}
          aria-label={`Account for ${r.description}`}
          title={r.accountSource === 'manual' ? 'Chosen here' : r.ruleLabel ? 'Chosen by a rule' : 'Default account'}
          onChange={(event) => changeRowAccount(r, event.target.value)}
        >
          {!rowAccountNames.includes(targetFor(r)) && <option value={targetFor(r)}>{targetFor(r)}</option>}
          <optgroup label="Bank accounts">
            {ds.accounts.map((entry) => <option key={entry.name} value={entry.name}>{entry.name}</option>)}
          </optgroup>
          {personAccountNames.length > 0 && isBankFeedRow(r.id) && (
            <optgroup label="People">
              {personAccountNames.map((name) => <option key={name} value={name}>{name}</option>)}
            </optgroup>
          )}
          <optgroup label="Cash accounts">
            {PSEUDO_ACCOUNTS.map((name) => <option key={name} value={name}>{name}</option>)}
          </optgroup>
        </select>
      </td>
      <td>{r.type}</td>
      <td className="num"><strong>{gbp(r.amountPence)}</strong></td>
      <td>
        <input
          className="input compact"
          style={{ minWidth: 110 }}
          value={r.category ?? ''}
          placeholder="—"
          aria-label={`Category for ${r.description}`}
          onChange={(event) => setStaging((rows) => rows.map((row) => row.id === r.id ? { ...row, category: event.target.value } : row))}
        />
      </td>
      <td>
        <input
          className="input compact"
          style={{ minWidth: 110 }}
          value={(r.tags ?? []).join(', ')}
          placeholder="—"
          aria-label={`Tags for ${r.description}`}
          onChange={(event) => setStaging((rows) => rows.map((row) => row.id === r.id ? { ...row, tags: normaliseTags(event.target.value) } : row))}
        />
      </td>
      <td>
        {r.ruleLabel ? <Badge tone="blue" >{r.ruleLabel}</Badge> : <span className="muted small">—</span>}
      </td>
      <td>
        {r.duplicateWith === 'staged' ? <Badge tone="amber">Duplicate in file</Badge>
          : r.duplicateWith === 'existing' ? <Badge tone="amber">In log</Badge>
            : r.outOfWindow ? <Badge tone="red">Out of window</Badge>
              : r.benefit ? <Badge tone="amber">PIP/UC scheduled</Badge>
                : r.scheduledBill ? <Badge tone="amber">Scheduled bill</Badge>
                  : <Badge tone="green">Ready</Badge>}
      </td>
    </tr>
  );

  return (
    <>
      {starterImport && (
        <div className="notice info starter-import-banner" role="status">
          <span>
            <strong>Starter setup in progress.</strong> Import your statement, then return to finish your top bills and safe-to-spend figure.
          </span>
          <button className="btn primary sm" type="button" onClick={returnToSetup}>Return to setup</button>
        </div>
      )}
      <Section
        className="import-csv"
        title="Bank CSV import"
        sub="Bank CSV export or PDF statement → flagged review → ready to add. Rows are never posted automatically."
      >
        <div className="toolbar">
          <select className="select" aria-label="Import into account" value={account} onChange={(e) => changeImportAccount(e.target.value)}>
            {ds.accounts.length === 0 && <option value={account}>{account}</option>}
            <optgroup label="Bank accounts">
              {ds.accounts.map((a) => <option key={a.name} value={a.name}>{a.name}</option>)}
            </optgroup>
            <optgroup label="Cash accounts">
              {PSEUDO_ACCOUNTS.map((name) => <option key={name} value={name}>{name}</option>)}
            </optgroup>
          </select>
          <input className="input" type="file" accept=".csv,.pdf,text/csv,application/pdf" onChange={(e) => onFile(e.target.files?.[0])} />
          <span className="muted small">{fileName || 'Choose a bank CSV export or PDF statement'}</span>
          <div className="toolbar-spacer" />
          <Badge tone="blue">Open period {dateUk(periodStart)} → {dateUk(importThrough)}</Badge>
        </div>
        <div className="metric-list">
          <div className="metric"><span>Source rows</span><strong>{staging.length}</strong></div>
          <div className="metric"><span>Ready to add</span><strong>{ready.length}</strong></div>
          <div className="metric"><span>Duplicates (±1 day)</span><strong>{duplicateCount}</strong></div>
          <div className="metric"><span>Out of window</span><strong>{outsideCount}</strong></div>
        </div>
        {(staging.some((row) => row.benefit) || staging.some((row) => row.scheduledBill)) && (
          <div style={{ padding: '0 14px 12px' }}>
            <div className="notice info">
              Scheduled bills and PIP/Universal Credit credits start unticked because FinanceHub already counts them. Tick a row only if it is not already in the plan.
            </div>
          </div>
        )}
        {pdfNote && <div className="muted small" style={{ padding: '0 14px 12px' }}>{pdfNote}</div>}
        {picture && staging.length > 0 && (
          <div className="muted small" style={{ padding: '0 14px 12px', display: 'grid', gap: 4 }}>
            <div>
              First monthly picture from {picture.months} staged month{picture.months === 1 ? '' : 's'}: about{' '}
              <strong>{gbp(picture.incomePence)}</strong> in and <strong>{gbp(picture.spendPence)}</strong> out.
            </div>
            {picture.byCategory.length > 0 && (
              <div>{picture.byCategory.slice(0, 6).map((entry) => `${entry.category} ${gbp(entry.monthlyPence)}`).join(' · ')}</div>
            )}
            <div>An estimate from the staged rows only — nothing has been added to the log.</div>
          </div>
        )}
        {error && <div style={{ padding: 14 }}><div className="notice danger">{error}</div></div>}
        {staging.length > 0 ? (
          <>
            <div className="review-group review-group-likely" role="region" aria-labelledby="review-likely-title">
              <div className="review-group-head">
                <div>
                  <h3 id="review-likely-title">Likely to add</h3>
                  <p>Ticked rows ready to add — rows already in the log start unticked.</p>
                </div>
                <Badge tone={ready.length > 0 ? 'green' : 'neutral'}>{ready.length} ready</Badge>
              </div>
              <span className="sr-only" role="status">{ready.length} row{ready.length === 1 ? '' : 's'} ready to add</span>
              {likelyRows.length > 0 ? (
                <div className="review-scroll">
                  <Table className="review-rows" head={reviewHead}>
                    {likelyRows.map(reviewRow)}
                  </Table>
                </div>
              ) : (
                <div className="muted small review-group-empty">No rows are ticked yet. Tick a row in Other rows to add it to the log.</div>
              )}
            </div>
            <div className="toolbar" style={{ borderTop: '1px solid var(--line)' }}>
              <span className="muted small">
                Rows before {dateUk(periodStart)} or after {dateUk(importThrough)} cannot be added.
              </span>
              <div className="toolbar-spacer" />
              <button
                className="btn ghost"
                type="button"
                aria-label="Guess categories from history"
                title="Name each merchant’s category, tags and account with the FinanceHub agent on camelRun"
                disabled={staging.length === 0 || guessing}
                onClick={() => void guessWithAi()}
              >
                {guessing ? 'Guessing…' : 'Guess with AI'}
              </button>
              <button className="btn ghost" type="button" disabled={staging.length === 0 || (ds.importRules ?? []).length === 0} onClick={applySuggestions}>
                Apply rule suggestions
              </button>
              <button className="btn ghost" onClick={() => go('bills')}>Review subscriptions</button>
              <button className="btn primary" disabled={ready.length === 0} onClick={commit}>Add {ready.length} to log</button>
            </div>
            {otherRows.length > 0 && (
              <div className="review-group review-group-other" role="region" aria-labelledby="review-other-title">
                <div className="review-group-head">
                  <div>
                    <h3 id="review-other-title">Other rows</h3>
                    <p>Not ticked, already in the log, duplicate in the file, or out of window.</p>
                  </div>
                  <Badge tone="neutral">{otherRows.length} rows</Badge>
                </div>
                <div className="review-scroll">
                  <Table className="review-rows" head={reviewHead}>
                    {otherRows.map(reviewRow)}
                  </Table>
                </div>
              </div>
            )}
          </>
        ) : (
          <Empty>Load a bank CSV export or a PDF statement to build the review grid. Nothing is imported until you confirm.</Empty>
        )}
      </Section>

      <Section
        title="Recent imports"
        sub="Every batch keeps its own ID, so a bad import can be undone without touching hand-entered rows or another batch."
        actions={<Badge tone="neutral">{(ds.importBatches ?? []).length} kept</Badge>}
      >
        {(ds.importBatches ?? []).length > 0 ? (
          <Table head={['Imported', 'Source', 'Into', 'Rows', 'Dates', 'Net', '']} numHead={[3, 5]}>
            {[...(ds.importBatches ?? [])].reverse().map((batch) => {
              const locked = batchLockedMonths(ds, batch.id);
              return (
                <tr key={batch.id}>
                  <td className="muted nowrap">{dateTimeUk(batch.importedAt)}</td>
                  <td>{batch.source}</td>
                  <td className="muted">{batch.account}</td>
                  <td className="num">{batch.rows}</td>
                  <td className="muted small nowrap">{dateUk(batch.from)} – {dateUk(batch.to)}</td>
                  <td className="num">{gbp(batch.totalPence, { sign: true })}</td>
                  <td>
                    <button
                      className="btn ghost sm"
                      disabled={locked.length > 0}
                      title={locked.length > 0 ? `Locked: ${locked.join(', ')}` : 'Remove only this batch'}
                      onClick={() => undoBatch(batch.id)}
                    >
                      Undo import
                    </button>
                  </td>
                </tr>
              );
            })}
          </Table>
        ) : (
          <Empty>No import batches yet. Adding a reviewed CSV or bank-feed import creates one you can undo.</Empty>
        )}
      </Section>

      <Section
        title="CSV column mapping"
        sub="For another bank's layout: choose the columns once, save the profile, and the rows land in the same review grid as a built-in import."
        actions={<Badge tone={mappingOpen ? 'amber' : 'neutral'}>{mappingOpen ? 'Mapping' : `${(ds.csvProfiles ?? []).length} profiles`}</Badge>}
      >
        {mappingOpen && rawGrid && profileDraft ? (
          <div style={{ padding: 16, display: 'grid', gap: 12 }}>
            <div className="form-grid">
              <Field label="Profile name">
                <input className="input" value={profileName} onChange={(event) => setProfileName(event.target.value)} placeholder="e.g. Nationwide current account" />
              </Field>
              <Field label="Delimiter">
                <select
                  className="select"
                  value={profileDraft.delimiter}
                  onChange={(event) => setProfileDraft({ ...profileDraft, delimiter: event.target.value as CsvDelimiter })}
                >
                  {CSV_DELIMITERS.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
                </select>
              </Field>
              {columnSelect('Date column', profileDraft.dateColumn, (value) => setProfileDraft({ ...profileDraft, dateColumn: value }))}
              {columnSelect('Description column', profileDraft.descriptionColumn, (value) => setProfileDraft({ ...profileDraft, descriptionColumn: value }))}
              {columnSelect('Amount column', profileDraft.amountColumn, (value) => setProfileDraft({ ...profileDraft, amountColumn: value }))}
              <Field label="Direction column" hint="Optional: the built-in importer reads a type or direction column when the file has one.">
                <select
                  className="select"
                  value={profileDraft.typeColumn === null ? 'none' : profileDraft.typeColumn}
                  onChange={(event) => setProfileDraft({ ...profileDraft, typeColumn: event.target.value === 'none' ? null : Number(event.target.value) })}
                >
                  <option value="none">None — use the amount sign</option>
                  {mappingHeaders.map((header, index) => <option key={`type-${index}`} value={index}>{index + 1}. {header}</option>)}
                </select>
              </Field>
              <Field label="Date format">
                <select
                  className="select"
                  value={profileDraft.dateFormat}
                  onChange={(event) => setProfileDraft({ ...profileDraft, dateFormat: event.target.value as CsvProfile['dateFormat'] })}
                >
                  <option value="iso">Year first (2026-11-18)</option>
                  <option value="uk">Day first (18/11/2026)</option>
                  <option value="us">Month first (11-18-2026)</option>
                </select>
              </Field>
              <Field label="Sign">
                <select
                  className="select"
                  value={profileDraft.sign}
                  onChange={(event) => setProfileDraft({ ...profileDraft, sign: event.target.value as CsvProfile['sign'] })}
                >
                  <option value="signed">As written — minus means spending</option>
                  <option value="inverted">Inverted — plus means spending</option>
                </select>
              </Field>
            </div>
            <div className="muted small">
              {mapCsvRows(rawGrid, profileDraft).length} rows will be staged. First three:{' '}
              {mapCsvRows(rawGrid, profileDraft).slice(0, 3).map((row) => `${row.date} ${row.description || '—'} ${row.type} ${gbp(row.amountPence)}`).join(' · ') || 'none'}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn primary" onClick={applyMapping}>Apply mapping</button>
              <button className="btn" onClick={saveProfile}>Save profile</button>
              <button className="btn ghost" onClick={() => setMappingOpen(false)}>Cancel</button>
            </div>
          </div>
        ) : (
          <>
            <Empty>
              {rawGrid
                ? 'Choose a saved profile, or map the columns for the file you just loaded.'
                : 'Load a CSV above first. If its columns are not recognised, map them here — nothing is imported until you add the reviewed rows.'}
            </Empty>
            {(ds.csvProfiles ?? []).length > 0 && (
              <Table head={['Profile', 'Columns', '']}>
                {(ds.csvProfiles ?? []).map((profile) => (
                  <tr key={profile.id}>
                    <td><strong>{profile.name}</strong><div className="muted small">{profile.delimiter === '\t' ? 'Tab' : profile.delimiter === ';' ? 'Semicolon' : 'Comma'} · {profile.dateFormat.toUpperCase()}</div></td>
                    <td className="muted small">Date {profile.dateColumn + 1} · Description {profile.descriptionColumn + 1} · Amount {profile.amountColumn + 1}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button className="btn ghost sm" onClick={() => loadProfile(profile.id)}>Use</button>
                        <button className="btn ghost sm" onClick={() => deleteProfile(profile.id)}>Remove</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </Table>
            )}
          </>
        )}
      </Section>

      <StarlingFeedSection
        ds={ds}
        periodStart={periodStart}
        notify={notify}
        staged={staging}
        stageCandidates={stageCandidates}
        clearImportError={() => setError('')}
        onFeedAccountChange={changeFeedAccount}
        onSaveRules={savePersonRules}
        onRemoveRules={removePersonRules}
      />

    </>
  );
}
