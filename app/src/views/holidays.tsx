import { useEffect, useMemo, useRef, useState } from 'react';
import type { ViewProps } from '../types';
import { Badge, Empty, Field, Section, Table } from '../components';
import { dateUk, gbp, parseMoney } from '../format';
import { CAPACITY_LIMITS, datasetBytes } from '../../../core/capacity';
import { daysBetween, groupHolidayTrips, nightsBetween } from '../../../core/holidays';
import { isHolidayAttachment, type HolidayAttachment } from '../../../core/holidayAttachments';
import { attachmentSizeLabel, openHolidayAttachment, readHolidayAttachment } from '../holidayAttachments';
import { costPrefillFromTransaction, transactionMatchesQuery, txOptionLabel } from '../holidayCostLink';

type Holiday = {
  event?: string;
  start?: string;
  end?: string;
  nights?: number | string;
  ref?: string;
  status?: string;
  notes?: string;
  paid?: string;
  totalText?: string;
  totalPence?: number | null;
  address?: string;
  /** The transaction log row this cost line was matched to. */
  transactionRow?: number;
  /** One photo or PDF stored with the cost line. */
  attachment?: HolidayAttachment;
};

type HolidayRow = { year: number; index: number; holiday: Holiday };

type CostTarget = { key: string; trip: string; year: number; start: string; end: string };

type HolidayDraft = {
  event: string;
  start: string;
  end: string;
  ref: string;
  paid: string;
  total: string;
  address: string;
  notes: string;
};

type CostDraft = {
  label: string;
  amount: string;
  paid: string;
  ref: string;
  notes: string;
  transactionRow: number | null;
  attachment: HolidayAttachment | null;
  autoLabel: string;
  autoAmount: string;
};

const TX_OPTIONS_LIMIT = 250;

function emptyCostDraft(): CostDraft {
  return {
    label: '',
    amount: '',
    paid: '✓ Paid',
    ref: '',
    notes: '',
    transactionRow: null,
    attachment: null,
    autoLabel: '',
    autoAmount: '',
  };
}

function holidayAttachmentOf(holiday: Holiday): HolidayAttachment | null {
  return isHolidayAttachment(holiday.attachment) ? holiday.attachment : null;
}

function emptyDraft(): HolidayDraft {
  return {
    event: '',
    start: '',
    end: '',
    ref: '',
    paid: '✓ Paid',
    total: '',
    address: '',
    notes: '',
  };
}

function draftFor(holiday: Holiday): HolidayDraft {
  return {
    event: holiday.event ?? '',
    start: holiday.start ?? '',
    end: holiday.end ?? '',
    ref: holiday.ref ?? '',
    paid: holiday.paid ?? '',
    total: holiday.totalPence === null || holiday.totalPence === undefined ? '' : (holiday.totalPence / 100).toFixed(2),
    address: holiday.address ?? '',
    notes: holiday.notes ?? '',
  };
}

function collectRows(ds: ViewProps['ds']): HolidayRow[] {
  return Object.entries(ds.holidays ?? {})
    .flatMap(([year, list]) => (list ?? []).map((holiday, index) => ({
      year: Number(year),
      index,
      holiday: holiday as Holiday,
    })))
    .filter((row) => Number.isFinite(row.year))
    .sort((a, b) => a.year - b.year || (a.holiday.start ?? '').localeCompare(b.holiday.start ?? ''));
}

function daysUntil(start: string | undefined, asOf: string): number | null {
  if (!start) return null;
  const days = Math.ceil((Date.parse(`${start}T00:00:00Z`) - Date.parse(`${asOf}T00:00:00Z`)) / 86400000);
  return Number.isFinite(days) ? days : null;
}

function paidBadge(paid: string | undefined) {
  const value = String(paid ?? '').toLowerCase();
  if (value.includes('unpaid')) return <Badge tone="amber">Unpaid</Badge>;
  if (value.includes('paid')) return <Badge tone="green">Paid</Badge>;
  return <Badge>Not set</Badge>;
}

function totalLabel(holiday: Holiday): string {
  if (typeof holiday.totalPence === 'number') return gbp(holiday.totalPence);
  if (holiday.totalText) return `${holiday.totalText} (text)`;
  return '—';
}

function nightsLabel(holiday: Holiday): string {
  if (typeof holiday.nights === 'number') return `${holiday.nights} night${holiday.nights === 1 ? '' : 's'}`;
  return holiday.nights && holiday.nights !== '-' ? String(holiday.nights) : '—';
}

export function Holidays({ ds, year, update, notify }: ViewProps) {
  const [editing, setEditing] = useState<HolidayRow | null>(null);
  const [adding, setAdding] = useState(false);
  const [costFor, setCostFor] = useState<CostTarget | null>(null);
  const [editingCost, setEditingCost] = useState<HolidayRow | null>(null);
  const [costDraft, setCostDraft] = useState<CostDraft>(emptyCostDraft);
  const [txQuery, setTxQuery] = useState('');
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const attachmentRead = useRef(0);
  const [openTrips, setOpenTrips] = useState<Set<string>>(() => new Set());
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState<HolidayDraft>(emptyDraft);
  const formRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>());
  const returnKey = useRef<string | null>(null);
  // `nonce` only makes a repeat reveal of the same key a new effect run.
  const [reveal, setReveal] = useState<{ key: string; nonce: number } | null>(null);
  const allRows = collectRows(ds);
  // The tracker follows the year in the top bar, like every other ledger page.
  const rows = allRows.filter((row) => row.year === year);
  const otherYears = [...new Set(allRows.filter((row) => row.year !== year).map((row) => row.year))].sort();
  const asOf = ds.settings.asOfDate;
  const trips = groupHolidayTrips(rows, (row) => row.holiday);
  // Newest transactions first, so the picker opens on the rows most likely to
  // match a recent booking or receipt.
  const sortedTransactions = useMemo(
    () => [...ds.transactions].sort((a, b) => b.date.localeCompare(a.date) || b.row - a.row),
    [ds.transactions],
  );
  const txSearch = txQuery.trim().toLowerCase();
  const matchingTransactions = useMemo(() => {
    if (!txSearch) return sortedTransactions;
    return sortedTransactions.filter((tx) => transactionMatchesQuery(tx, txSearch));
  }, [sortedTransactions, txSearch]);
  const selectedTx = costDraft.transactionRow === null
    ? undefined
    : ds.transactions.find((tx) => tx.row === costDraft.transactionRow);
  const txOptions = matchingTransactions.slice(0, TX_OPTIONS_LIMIT);
  if (selectedTx && !txOptions.some((tx) => tx.row === selectedTx.row)) txOptions.unshift(selectedTx);
  const formOpen = adding || Boolean(editing);
  // The form's own count as the dates change: 22 to 29 December is 8 days, 7 nights.
  const draftDays = draft.start ? daysBetween(draft.start, draft.end || draft.start) : null;
  const draftNights = draft.start ? nightsBetween(draft.start, draft.end || draft.start) : null;
  const upcoming = trips.filter((trip) => trip.start && trip.start >= asOf);
  const query = search.trim().toLowerCase();
  const visibleTrips = query
    ? trips.filter((trip) => {
      const rows = [trip.headline, ...trip.extras].map((row) => [
        row.holiday.event,
        row.holiday.address,
        row.holiday.ref,
        row.holiday.notes,
        row.holiday.start,
        row.holiday.end,
      ].filter(Boolean).join(' '));
      return rows.join(' ').toLowerCase().includes(query);
    })
    : trips;
  // The figures follow the search box: a list narrowed to two trips must not
  // report the nights and cost of all of them.
  // Nights come from the dates, so a trip added with just a start and end date counts here.
  const totalNights = visibleTrips.reduce((sum, trip) => sum + (trip.nights ?? 0), 0);
  // Trip totals, not every row: a trip whose total already covers its cost lines is counted once.
  const totalSpend = visibleTrips.reduce((sum, trip) => sum + (trip.totalPence ?? 0), 0);

  /**
   * Both forms are conditional and only one is mounted at a time, so one ref can
   * follow whichever form is open. A null detach is ignored: the effect only
   * reads the ref while a form is showing, and a new form attaches its node
   * before that effect runs.
   */
  const trackForm = (node: HTMLDivElement | null) => {
    if (node) formRef.current = node;
  };

  // The form opens at the top of the section, above the list. On a phone a row
  // near the bottom of a long tracker sits thousands of pixels below it, so
  // tapping Edit or Add cost line changed state that was never on screen and
  // looked like it did nothing. Bring the form into view whenever it opens or
  // the row being edited changes (a form may already be open).
  useEffect(() => {
    if (!formOpen && !costFor) return;
    const frame = requestAnimationFrame(() => {
      // 'start', not 'nearest': the holiday form is taller than a phone's
      // content pane, and 'nearest' aligns its bottom edge, which hides the
      // name, dates and payment fields under the toolbar.
      formRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(frame);
  }, [formOpen, costFor, editing]);

  /** The trip row a row belongs to, so cancelling can return the user to it. */
  const tripKeyFor = (row: HolidayRow) => trips
    .find((trip) => [trip.headline, ...trip.extras].some((candidate) => candidate.year === row.year && candidate.index === row.index))
    ?.key ?? null;

  /**
   * The trip key a saved holiday will have after the update. The key includes the
   * dates, so an edit that moves the trip changes it: the reveal has to target
   * the new key, not the one from when the form opened. Null when the holiday
   * lands in another year, where this page's list cannot show it.
   */
  const savedTripKey = (saved: Holiday, holidayYear: number, removed: HolidayRow | null): string | null => {
    if (holidayYear !== year) return null;
    const others = rows
      .filter((row) => !removed || row.year !== removed.year || row.index !== removed.index)
      .map((row) => row.holiday);
    return groupHolidayTrips([...others, saved], (holiday) => holiday)
      .find((candidate) => candidate.headline === saved || candidate.extras.includes(saved))
      ?.key ?? null;
  };

  // After saving, the form closes and the list moves back up: without this the
  // new or changed row would sit off-screen again, which reads as the save
  // having done nothing.
  const revealTrip = (key: string | null) => {
    if (key) setReveal({ key, nonce: Date.now() });
  };

  useEffect(() => {
    if (!reveal) return;
    const frame = requestAnimationFrame(() => {
      rowRefs.current.get(reveal.key)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(frame);
  }, [reveal]);

  const toggleTrip = (key: string) => setOpenTrips((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });

  const openAdd = () => {
    attachmentRead.current += 1;
    setAttachmentBusy(false);
    setTxQuery('');
    setEditingCost(null);
    setCostFor(null);
    setEditing(null);
    setAdding(true);
    setDraft(emptyDraft());
    returnKey.current = null;
  };

  const openCostLine = (target: CostTarget) => {
    attachmentRead.current += 1;
    setAttachmentBusy(false);
    setTxQuery('');
    setAdding(false);
    setEditing(null);
    setEditingCost(null);
    setCostDraft(emptyCostDraft());
    setCostFor(target);
    returnKey.current = target.key;
  };

  const openEditCostLine = (target: CostTarget, row: HolidayRow) => {
    attachmentRead.current += 1;
    setAttachmentBusy(false);
    setTxQuery('');
    setAdding(false);
    setEditing(null);
    setEditingCost(row);
    setCostDraft({
      label: row.holiday.event ?? '',
      amount: typeof row.holiday.totalPence === 'number' ? (row.holiday.totalPence / 100).toFixed(2) : '',
      paid: row.holiday.paid ?? '',
      ref: row.holiday.ref ?? '',
      notes: row.holiday.notes ?? '',
      transactionRow: typeof row.holiday.transactionRow === 'number' ? row.holiday.transactionRow : null,
      attachment: holidayAttachmentOf(row.holiday),
      autoLabel: '',
      autoAmount: '',
    });
    setCostFor(target);
    returnKey.current = target.key;
  };

  const chooseTransaction = (value: string) => {
    if (!value) {
      setCostDraft((current) => ({ ...current, transactionRow: null }));
      return;
    }
    const tx = ds.transactions.find((candidate) => candidate.row === Number(value));
    if (!tx) return;
    const { label: autoLabel, amount: autoAmount } = costPrefillFromTransaction(tx);
    setCostDraft((current) => ({
      ...current,
      transactionRow: tx.row,
      label: !current.label.trim() || current.label === current.autoLabel ? autoLabel : current.label,
      amount: !current.amount.trim() || current.amount === current.autoAmount ? autoAmount : current.amount,
      autoLabel,
      autoAmount,
    }));
  };

  const pickAttachment = async (file: File | undefined) => {
    if (!file) return;
    const ticket = ++attachmentRead.current;
    setAttachmentBusy(true);
    try {
      const attachment = await readHolidayAttachment(file);
      if (attachmentRead.current !== ticket) return;
      setCostDraft((current) => ({ ...current, attachment }));
      notify(`${attachment.mime === 'application/pdf' ? 'PDF' : 'Photo'} ready: ${attachment.name}`);
    } catch (error) {
      if (attachmentRead.current !== ticket) return;
      notify(error instanceof Error && error.message ? error.message : 'That file could not be read');
    } finally {
      if (attachmentRead.current === ticket) setAttachmentBusy(false);
    }
  };

  const clearAttachment = () => {
    attachmentRead.current += 1;
    setAttachmentBusy(false);
    setCostDraft((current) => ({ ...current, attachment: null }));
  };

  const openAttachment = (attachment: HolidayAttachment, name: string) => {
    void openHolidayAttachment(attachment).then((opened) => {
      if (!opened) notify(`${name} could not be opened`);
    });
  };

  const saveCostLine = () => {
    if (!costFor) return;
    if (attachmentBusy) return notify('Wait for the photo or PDF to finish loading');
    const label = costDraft.label.trim();
    if (!label) return notify('Name the cost line, e.g. Hotel, car park or travel insurance');
    if (costDraft.attachment && !isHolidayAttachment(costDraft.attachment)) {
      notify('That attachment could not be saved. Choose the file again');
      return;
    }
    if (costDraft.attachment) {
      const currentBytes = datasetBytes(ds);
      const replacedChars = editingCost?.row.holiday.attachment?.data.length ?? 0;
      const addedChars = costDraft.attachment.data.length + costDraft.attachment.name.length - replacedChars;
      if (addedChars > 0 && currentBytes + addedChars >= CAPACITY_LIMITS.warnBytes
        && !confirm('This photo or PDF brings the budget near its storage warning limit. Keep a backup and continue?')) {
        return;
      }
    }
    const amount = costDraft.amount.trim();
    const existing = editingCost?.row.holiday;
    const next: Holiday = {
      ...(existing ?? {}),
      event: label,
      start: costFor.start,
      end: costFor.end,
      nights: '-',
      paid: costDraft.paid,
      totalPence: amount ? parseMoney(amount) : existing?.totalPence ?? null,
      totalText: amount ? undefined : existing?.totalText,
      ref: costDraft.ref.trim(),
      notes: costDraft.notes.trim(),
    };
    if (costDraft.transactionRow !== null) next.transactionRow = costDraft.transactionRow;
    else delete next.transactionRow;
    if (costDraft.attachment) next.attachment = costDraft.attachment;
    else delete next.attachment;
    update((dataset) => {
      dataset.holidays = dataset.holidays ?? {};
      const key = String(editingCost ? editingCost.row.year : costFor.year);
      const list = dataset.holidays[key] ?? [];
      if (editingCost) {
        if (!list[editingCost.row.index]) return;
        list[editingCost.row.index] = next;
        dataset.holidays[key] = list;
      } else {
        dataset.holidays[key] = [...list, next];
      }
    });
    setOpenTrips((current) => new Set(current).add(costFor.key));
    notify(editingCost ? `${label} updated` : `${label} added to ${costFor.trip}`);
    attachmentRead.current += 1;
    setAttachmentBusy(false);
    setEditingCost(null);
    setCostFor(null);
    revealTrip(costFor.key);
  };

  const openEdit = (row: HolidayRow) => {
    attachmentRead.current += 1;
    setAttachmentBusy(false);
    setTxQuery('');
    setEditingCost(null);
    setCostFor(null);
    setAdding(false);
    setEditing(row);
    setDraft(draftFor(row.holiday));
    returnKey.current = tripKeyFor(row);
  };

  const closeForm = () => {
    const key = returnKey.current;
    returnKey.current = null;
    attachmentRead.current += 1;
    setAttachmentBusy(false);
    setEditing(null);
    setEditingCost(null);
    setAdding(false);
    setCostFor(null);
    setDraft(emptyDraft());
    revealTrip(key);
  };

  const save = () => {
    const event = draft.event.trim();
    if (!event) return notify('Give the holiday a name');
    if (!draft.start) return notify('Choose a start date');
    if (draft.end && draft.end < draft.start) return notify('The end date cannot be before the start date');
    const year = Number(draft.start.slice(0, 4));
    if (!Number.isFinite(year) || year < 2000 || year > 2100) return notify('Choose a start date with a valid year');

    // The nights are the dates, not a separate figure to type.
    const nights = nightsBetween(draft.start, draft.end || draft.start) ?? 0;
    const totalText = draft.total.trim();
    const existing = editing?.holiday;
    const next: Holiday = {
      ...(existing ?? {}),
      event,
      start: draft.start,
      end: draft.end,
      nights,
      ref: draft.ref.trim(),
      paid: draft.paid,
      totalPence: totalText ? parseMoney(totalText) : existing?.totalPence ?? null,
      totalText: totalText ? undefined : existing?.totalText,
      address: draft.address.trim(),
      notes: draft.notes.trim(),
    };

    update((dataset) => {
      dataset.holidays = dataset.holidays ?? {};
      if (editing) {
        const oldKey = String(editing.year);
        const newKey = String(year);
        const oldList = dataset.holidays[oldKey] ?? [];
        oldList.splice(editing.index, 1);
        dataset.holidays[oldKey] = oldList;
        const target = dataset.holidays[newKey] ?? [];
        target.push(next);
        dataset.holidays[newKey] = target;
        if (oldKey !== newKey && oldList.length === 0) delete dataset.holidays[oldKey];
      } else {
        const key = String(year);
        dataset.holidays[key] = [...(dataset.holidays[key] ?? []), next];
      }
    });

    notify(editing ? `${event} updated` : `${event} added to the holiday tracker`);
    // The saved row can carry a new trip key (renamed, or moved to new dates),
    // so compute where it will land instead of reusing the one from open time.
    returnKey.current = savedTripKey(next, year, editing);
    closeForm();
  };

  const remove = (row: HolidayRow) => {
    const name = row.holiday.event || 'this holiday';
    if (!confirm(`Remove “${name}”? This cannot be undone.`)) return;
    update((dataset) => {
      const key = String(row.year);
      const current = dataset.holidays?.[key] ?? [];
      const next = current.filter((_, index) => index !== row.index);
      if (!dataset.holidays) return;
      if (next.length === 0) delete dataset.holidays[key];
      else dataset.holidays[key] = next;
    });
    if ((editing?.year === row.year && editing.index === row.index)
      || (editingCost && editingCost.row.year === row.year && editingCost.row.index === row.index)) closeForm();
    notify(`${name} removed`);
  };

  return (
    <Section
      title="Holiday tracker"
      sub="Add, edit or remove trips, then add cost lines such as hotel, car park or travel insurance. Cost lines fold under their trip; expand one to edit them."
      actions={<button className="btn primary" onClick={formOpen ? closeForm : openAdd}>{formOpen ? 'Close form' : 'Add holiday'}</button>}
    >
      <div className="metric-list" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
        <div className="metric"><span>Trips</span><strong>{trips.length}</strong></div>
        <div className="metric"><span>Upcoming</span><strong>{upcoming.length}</strong></div>
        <div className="metric"><span>{query ? 'Nights shown' : 'Nights booked'}</span><strong>{totalNights}</strong></div>
        <div className="metric"><span>{query ? 'Recorded total (shown)' : 'Recorded total'}</span><strong>{gbp(totalSpend)}</strong></div>
      </div>

      {costFor && (
        <div ref={trackForm} style={{ padding: 16, borderBottom: '1px solid var(--line)' }}>
          <h3 className="card-title">{editingCost ? `Edit cost line for ${costFor.trip}` : `Add a cost line to ${costFor.trip}`}</h3>
          <p className="card-sub">
            {costFor.start ? `${dateUk(costFor.start)} → ${dateUk(costFor.end || costFor.start)}` : 'No dates on this trip'} — the cost line shares the trip's dates and is totalled with it.
          </p>
          <div className="form-grid">
            <Field label="Cost" hint="What it is, e.g. Hotel, car park, travel insurance">
              <input className="input" placeholder="e.g. Travel insurance" value={costDraft.label} onChange={(e) => setCostDraft({ ...costDraft, label: e.target.value })} />
            </Field>
            <Field label="Amount £"><input className="input" inputMode="decimal" placeholder="0.00" value={costDraft.amount} onChange={(e) => setCostDraft({ ...costDraft, amount: e.target.value })} /></Field>
            <Field label="Payment">
              <select className="select" value={costDraft.paid} onChange={(e) => setCostDraft({ ...costDraft, paid: e.target.value })}>
                <option value="✓ Paid">Paid</option>
                <option value="X Unpaid">Unpaid</option>
                <option value="">Not set</option>
              </select>
            </Field>
            <Field label="Reference"><input className="input" placeholder="Booking reference" value={costDraft.ref} onChange={(e) => setCostDraft({ ...costDraft, ref: e.target.value })} /></Field>
            <Field label="Notes"><input className="input" placeholder="e.g. Annual policy" value={costDraft.notes} onChange={(e) => setCostDraft({ ...costDraft, notes: e.target.value })} /></Field>
            <div className="field" style={{ gridColumn: '1 / -1' }} role="group" aria-labelledby="holiday-cost-transaction-label">
              <span id="holiday-cost-transaction-label">Transaction from the log (optional)</span>
              <div style={{ display: 'grid', gap: 6 }}>
                <input
                  className="input"
                  placeholder="Search by date, account, amount or comment…"
                  aria-label="Search transaction log"
                  value={txQuery}
                  onChange={(e) => setTxQuery(e.target.value)}
                />
                <select
                  className="select"
                  aria-label="Transaction from the log"
                  value={costDraft.transactionRow === null ? '' : String(costDraft.transactionRow)}
                  onChange={(e) => chooseTransaction(e.target.value)}
                >
                  <option value="">No linked transaction</option>
                  {txOptions.map((tx) => <option key={tx.row} value={String(tx.row)}>{txOptionLabel(tx)}</option>)}
                </select>
                <small>
                  {matchingTransactions.length === 0
                    ? 'No transactions match that search.'
                    : matchingTransactions.length > TX_OPTIONS_LIMIT
                      ? `Newest ${TX_OPTIONS_LIMIT} of ${matchingTransactions.length} matching transactions — type to narrow the list.`
                      : `${matchingTransactions.length} matching transaction${matchingTransactions.length === 1 ? '' : 's'} · newest first.`}
                </small>
                {selectedTx && (
                  <div className="notice info" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span>Linked to {txOptionLabel(selectedTx)}</span>
                    <button type="button" className="btn ghost sm" onClick={() => chooseTransaction('')}>Clear link</button>
                  </div>
                )}
              </div>
            </div>
            <div className="field" style={{ gridColumn: '1 / -1' }}>
              <span>Photo or PDF (optional)</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <label className="btn ghost sm provider-upload">
                  {attachmentBusy ? 'Reading file…' : costDraft.attachment ? 'Change photo or PDF' : 'Choose photo or PDF'}
                  <input
                    type="file"
                    accept="image/*,.pdf,application/pdf"
                    disabled={attachmentBusy}
                    aria-label="Choose a photo or PDF"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      void pickAttachment(file);
                    }}
                  />
                </label>
                {costDraft.attachment && !attachmentBusy && (
                  <>
                    {costDraft.attachment.mime.startsWith('image/') ? (
                      <img
                        src={costDraft.attachment.data}
                        alt=""
                        style={{ width: 56, height: 42, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--line)' }}
                      />
                    ) : (
                      <Badge tone="blue">PDF</Badge>
                    )}
                    <span className="muted small">{costDraft.attachment.name} · {attachmentSizeLabel(costDraft.attachment.size)}</span>
                    <button type="button" className="btn ghost sm" onClick={clearAttachment}>Remove</button>
                  </>
                )}
              </div>
              <small>Photos are resized to save space · PDF up to 1 MB. Stored with the budget and its backups.</small>
            </div>
          </div>
          <div className="toolbar" style={{ borderBottom: 0, padding: '12px 0 0' }}>
            <button className="btn primary" onClick={saveCostLine} disabled={attachmentBusy}>{editingCost ? 'Save changes' : 'Add cost line'}</button>
            <button className="btn" onClick={closeForm}>Cancel</button>
          </div>
        </div>
      )}

      {formOpen && (
        <div ref={trackForm} style={{ padding: 16, borderBottom: '1px solid var(--line)' }}>
          <div className="form-grid">
            <Field label="Holiday name"><input className="input" placeholder="e.g. Unity - Mum" value={draft.event} onChange={(e) => setDraft({ ...draft, event: e.target.value })} /></Field>
            <Field label="Start date"><input className="input" type="date" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} /></Field>
            <Field label="End date"><input className="input" type="date" value={draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })} /></Field>
            <Field
              label="Days and nights"
              hint={draftDays === null
                ? 'Choose the dates and this fills itself in'
                : `${draftDays} day${draftDays === 1 ? '' : 's'} away · ${draftNights} night${draftNights === 1 ? '' : 's'}`}
            >
              <input
                className="input"
                value={draftNights === null ? '' : `${draftDays} day${draftDays === 1 ? '' : 's'} · ${draftNights} night${draftNights === 1 ? '' : 's'}`}
                placeholder="Set the start and end dates"
                readOnly
                aria-readonly="true"
              />
            </Field>
            <Field label="Payment">
              <select className="select" value={draft.paid} onChange={(e) => setDraft({ ...draft, paid: e.target.value })}>
                <option value="✓ Paid">Paid</option>
                <option value="X Unpaid">Unpaid</option>
                <option value="">Not set</option>
              </select>
            </Field>
            <Field label="Total £" hint={editing?.holiday.totalText && !draft.total ? `Imported text: ${editing.holiday.totalText}` : undefined}>
              <input className="input" inputMode="decimal" placeholder="0.00" value={draft.total} onChange={(e) => setDraft({ ...draft, total: e.target.value })} />
            </Field>
            <Field label="Reference"><input className="input" placeholder="Booking reference" value={draft.ref} onChange={(e) => setDraft({ ...draft, ref: e.target.value })} /></Field>
            <Field label="Address"><input className="input" placeholder="Where you are staying" value={draft.address} onChange={(e) => setDraft({ ...draft, address: e.target.value })} /></Field>
            <Field label="Notes"><input className="input" placeholder="e.g. Mum paid half" value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} /></Field>
          </div>
          <div className="toolbar" style={{ borderBottom: 0, padding: '12px 0 0' }}>
            <button className="btn primary" onClick={save}>{editing ? 'Save changes' : 'Add holiday'}</button>
            <button className="btn" onClick={closeForm}>Cancel</button>
          </div>
        </div>
      )}

      <div className="toolbar">
        <input
          className="input"
          placeholder="Search holidays, places or references…"
          aria-label="Search holidays"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <span className="muted small">
          {visibleTrips.length} of {trips.length} trip{trips.length === 1 ? '' : 's'} in {year}
          {otherYears.length > 0 && ` · ${otherYears.join(', ')} available from the year bar`}
        </span>
      </div>
      <Table head={['Holiday', 'Dates', 'Nights', 'Payment', 'Total', 'Reference', '']} numHead={[2, 4]}>
        {visibleTrips.length === 0 && (
          <tr><td colSpan={7}><span className="muted">No holidays match that search.</span></td></tr>
        )}
        {visibleTrips.map((trip) => {
          const showCostLines = openTrips.has(trip.key);
          const tripDays = daysBetween(trip.start, trip.end);
          const visibleRows = showCostLines ? [trip.headline, ...trip.extras] : [trip.headline];
          return visibleRows.map((row, position) => {
            const extra = position > 0;
            const days = daysUntil(row.holiday.start, asOf);
            const end = row.holiday.end && row.holiday.end >= (row.holiday.start ?? '') ? row.holiday.end : row.holiday.start;
            const ongoing = days !== null && days <= 0 && !!end && end >= asOf;
            const passed = days !== null && days < 0 && !ongoing;
            const headlineTotal = trip.extras.length > 0 && trip.totalPence !== null
              ? <>{gbp(trip.totalPence)}<div className="muted small">trip total</div></>
              : totalLabel(row.holiday);
            const attachment = holidayAttachmentOf(row.holiday);
            const hasTransactionLink = typeof row.holiday.transactionRow === 'number';
            const linkedTransaction = hasTransactionLink
              ? ds.transactions.find((tx) => tx.row === row.holiday.transactionRow)
              : undefined;
            return (
              <tr
                key={`${row.year}-${row.index}-${row.holiday.event ?? 'holiday'}`}
                ref={extra ? undefined : (node) => {
                  // Keep the last live element for a trip; a detach can arrive
                  // after its replacement, so only ever overwrite.
                  if (node) rowRefs.current.set(trip.key, node);
                }}
                style={extra ? { background: 'rgba(148, 163, 184, 0.08)' } : undefined}
              >
                <td style={extra ? { paddingLeft: 30 } : undefined}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <strong>{row.holiday.event || 'Untitled holiday'}</strong>
                    {extra ? <Badge tone="neutral">Cost line</Badge> : trip.extras.length > 0 && (
                      <button className="btn ghost sm" aria-expanded={showCostLines} onClick={() => toggleTrip(trip.key)}>
                        {showCostLines ? 'Hide' : 'Show'} {trip.extras.length} cost line{trip.extras.length === 1 ? '' : 's'}
                      </button>
                    )}
                  </div>
                  <div className="muted small">{row.year}{row.holiday.address ? ` · ${row.holiday.address}` : ''}</div>
                  {row.holiday.notes && <div className="muted small">{row.holiday.notes}</div>}
                  {hasTransactionLink && (
                    <div className="muted small">
                      {linkedTransaction
                        ? `Linked transaction: ${txOptionLabel(linkedTransaction)}`
                        : 'Linked transaction is no longer in the log'}
                    </div>
                  )}
                  {attachment && (
                    <div style={{ marginTop: 4 }}>
                      <button
                        type="button"
                        className="btn ghost sm"
                        onClick={() => openAttachment(attachment, row.holiday.event || 'attachment')}
                        aria-label={`Open ${attachment.mime === 'application/pdf' ? 'PDF' : 'photo'} ${attachment.name}`}
                      >
                        {attachment.mime !== 'application/pdf' && (
                          <img
                            src={attachment.data}
                            alt=""
                            style={{ width: 28, height: 22, objectFit: 'cover', borderRadius: 3, border: '1px solid var(--line)' }}
                          />
                        )}
                        {attachment.mime === 'application/pdf' ? 'View PDF' : 'View photo'} · {attachment.name}
                      </button>
                    </div>
                  )}
                </td>
                <td className="nowrap">
                  {extra ? (
                    <span className="muted small">Same dates as trip</span>
                  ) : (
                    <>
                      {dateUk(row.holiday.start)} → {dateUk(row.holiday.end)}
                      <div className="sub" style={{ marginTop: 3 }}>{ongoing ? <Badge tone="amber">On holiday</Badge> : passed ? <Badge tone="neutral">Passed</Badge> : days !== null ? <Badge tone="blue">{days === 0 ? 'Today' : `${days} days`}</Badge> : <Badge>No date</Badge>}</div>
                    </>
                  )}
                </td>
                <td className="num">
                  {extra ? nightsLabel(row.holiday) : (
                    <>
                      {trip.nights === null ? <span className="muted">—</span> : `${trip.nights} night${trip.nights === 1 ? '' : 's'}`}
                      {tripDays !== null && <div className="muted small">{tripDays} day{tripDays === 1 ? '' : 's'}</div>}
                    </>
                  )}
                </td>
                <td>{paidBadge(row.holiday.paid)}</td>
                <td className="num">{extra ? totalLabel(row.holiday) : headlineTotal}</td>
                <td className="muted small">{row.holiday.ref || '—'}</td>
                <td className="nowrap">
                  {!extra && (
                    <button
                      className="btn ghost sm"
                      onClick={() => openCostLine({ key: trip.key, trip: row.holiday.event || 'this trip', year: Number(trip.start.slice(0, 4)) || row.year, start: trip.start, end: trip.end })}
                    >Add cost line</button>
                  )}
                  <button
                    className="btn ghost sm"
                    onClick={() => extra
                      ? openEditCostLine({ key: trip.key, trip: trip.headline.holiday.event || 'this trip', year: Number(trip.start.slice(0, 4)) || row.year, start: trip.start, end: trip.end }, row)
                      : openEdit(row)}
                  >Edit</button>
                  <button className="btn ghost sm" onClick={() => remove(row)}>Remove</button>
                </td>
              </tr>
            );
          });
        })}
      </Table>
      {rows.length === 0 && (
        <Empty>
          {allRows.length === 0
            ? 'No holidays recorded. Add a trip to populate the Dashboard tracker.'
            : `No holidays in ${year}. ${allRows.length} trip${allRows.length === 1 ? ' is' : 's are'} in ${otherYears.join(', ')} — choose that year in the top bar.`}
        </Empty>
      )}
    </Section>
  );
}
