import { useMemo, useState } from 'react';
import type { ViewProps } from '../types';
import type { SavingsAccount } from '../../../core/engine';
import { Badge, Bar, Empty, Field, Section, Table } from '../components';
import { gbp, parseMoney } from '../format';
import { randomId } from '../../../core/ids.ts';
import { planQuestion, savingsPlan } from '../../../core/savingsPlan';
import { setPlanQuestion } from '../planQuestion';

const TYPES = ['Cash ISA', 'Stocks and shares ISA', 'Easy access savings', 'Fixed-rate savings', 'Regular saver', 'Premium bonds', 'Other'];
const BLANK = { name: '', provider: '', type: TYPES[2], sortCode: '', accountNumber: '', balance: '', target: '', targetDate: '', monthly: '', contributionDay: '1', interest: '', notes: '' };

const HABIT_BADGE: Record<string, { tone: string; label: string }> = {
  done: { tone: 'green', label: 'Done' },
  on: { tone: 'green', label: 'On track' },
  close: { tone: 'amber', label: 'Close' },
  over: { tone: 'red', label: 'Over' },
};

/** Savings and ISA accounts with balances, account details, targets and regular contributions. */
export function Savings({ ds, engine, year, month, update, notify, go }: ViewProps) {
  const accounts = ds.savings ?? [];
  const [form, setForm] = useState({ ...BLANK });
  const [editing, setEditing] = useState<string | null>(null);

  const totalSaved = accounts.reduce((sum, account) => sum + (account.balancePence || 0), 0);
  const monthly = accounts.reduce((sum, account) => sum + (account.monthlyContributionPence || 0), 0);
  const plan = useMemo(() => savingsPlan(ds, engine, year, month), [ds, engine, year, month]);
  const behind = plan.totalHabits - plan.doneHabits;

  const reset = () => {
    setForm({ ...BLANK });
    setEditing(null);
  };

  const save = () => {
    const name = form.name.trim();
    if (!name) return notify('Give the savings account a name');
    if (form.balance.trim() === '') return notify('Enter the balance; a blank field would save £0');
    const balance = parseMoney(form.balance);
    const account: SavingsAccount = {
      id: editing ?? randomId('savings'),
      name,
      provider: form.provider.trim(),
      type: form.type,
      sortCode: form.sortCode.trim(),
      accountNumber: form.accountNumber.trim(),
      balancePence: balance,
      targetPence: parseMoney(form.target),
      targetDate: /^\d{4}-\d{2}-\d{2}$/.test(form.targetDate) ? form.targetDate : undefined,
      monthlyContributionPence: parseMoney(form.monthly),
      contributionDay: Math.min(31, Math.max(1, Number(form.contributionDay) || 1)),
      interestRatePct: Number(form.interest) || 0,
      notes: form.notes.trim(),
      // An edit keeps the record's own switch, as Debts does.
      active: ds.savings?.find((entry) => entry.id === account.id)?.active ?? true,
    };
    update((dataset) => {
      dataset.savings = dataset.savings ?? [];
      const index = dataset.savings.findIndex((entry) => entry.id === account.id);
      if (index >= 0) dataset.savings[index] = account;
      else dataset.savings.push(account);
    });
    notify(editing ? `${name} updated` : `${name} added`);
    reset();
  };

  const edit = (account: SavingsAccount) => {
    setEditing(account.id);
    setForm({
      name: account.name,
      provider: account.provider ?? '',
      type: account.type ?? TYPES[2],
      sortCode: account.sortCode ?? '',
      accountNumber: account.accountNumber ?? '',
      balance: (account.balancePence / 100).toFixed(2),
      target: account.targetPence ? (account.targetPence / 100).toFixed(2) : '',
      targetDate: account.targetDate ?? '',
      monthly: account.monthlyContributionPence ? (account.monthlyContributionPence / 100).toFixed(2) : '',
      contributionDay: String(account.contributionDay ?? 1),
      interest: account.interestRatePct ? String(account.interestRatePct) : '',
      notes: account.notes ?? '',
    });
  };

  const remove = (account: SavingsAccount) => {
    if (!confirm(`Remove ${account.name}? Its balance and account details will be deleted from this budget.`)) return;
    update((dataset) => {
      dataset.savings = (dataset.savings ?? []).filter((entry) => entry.id !== account.id);
    });
    if (editing === account.id) reset();
    notify(`${account.name} removed`);
  };

  const askAi = () => {
    setPlanQuestion(planQuestion(plan));
    go('assistant');
    notify('Your plan is in the assistant — press Send');
  };

  return (
    <>
      <Section
        title="Savings plan"
        sub={`How ${month === 0 ? 'this month' : 'the month'} is going: pots, caps and the next action. It marks itself off and never moves money.`}
        actions={
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Badge tone={behind === 0 ? 'green' : behind < 3 ? 'amber' : 'red'}>{plan.doneHabits}/{plan.totalHabits} habits met</Badge>
            <button className="btn ghost sm" type="button" onClick={askAi}>Ask the AI what to do</button>
          </div>
        }
      >
        <div className="metric-list" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
          <div className="metric"><span>Habits met</span><strong>{plan.doneHabits}/{plan.totalHabits}</strong></div>
          <div className="metric"><span>Set aside this month</span><strong>{gbp(plan.setAsidePence)}</strong></div>
          <div className="metric"><span>Still over</span><strong>{plan.habits.filter((entry) => entry.state === 'over').length}</strong></div>
          <div className="metric"><span>Actions</span><strong>{plan.actions.length}</strong></div>
        </div>

        <Table head={['Pot', 'Now', 'Target', 'Left', 'Progress', 'This month']} numHead={[1, 2, 3]}>
          {plan.pots.map((entry) => (
            <tr key={entry.id}>
              <td>
                <strong>{entry.name}</strong>
                <div className="muted small">{entry.why}</div>
              </td>
              <td className="num">{gbp(entry.balancePence)}</td>
              <td className="num">{entry.targetPence > 0 ? gbp(entry.targetPence) : '—'}</td>
              <td className="num">{entry.targetPence > 0 ? gbp(entry.remainingPence) : '—'}</td>
              <td style={{ minWidth: 120 }}>
                {entry.targetPence > 0 ? (
                  <>
                    <Bar value={entry.progress} tone={entry.done ? 'green' : entry.progress >= 0.5 ? 'accent' : 'amber'} />
                    <div className="muted small">{Math.round(entry.progress * 100)}% held</div>
                  </>
                ) : <span className="muted small">No target</span>}
              </td>
              <td className="num">{entry.monthlyPence > 0 ? gbp(entry.monthlyPence) : '—'}</td>
            </tr>
          ))}
        </Table>
        {plan.pots.length === 0 && <Empty>Add an account with a target and the plan shows a pot here.</Empty>}

        <Table head={['Habit', 'Spent', 'Cap', 'Left', 'State', 'What to do']} numHead={[1, 2, 3]}>
          {plan.habits.map((entry) => {
            const badge = HABIT_BADGE[entry.state];
            return (
              <tr key={entry.id}>
                <td>
                  <strong>{entry.label}</strong>
                  <div className="muted small">{entry.rule}</div>
                </td>
                <td className="num"><span className={entry.state === 'over' ? 'amount neg' : ''}>{gbp(entry.spentPence)}</span></td>
                <td className="num">{entry.id === 'savings' ? '£0.00' : gbp(entry.limitPence)}</td>
                <td className="num">
                  {entry.id === 'savings' ? '—' : <span className={entry.remainingPence < 0 ? 'amount neg' : ''}>{gbp(entry.remainingPence)}</span>}
                </td>
                <td><Badge tone={badge.tone}>{badge.label}</Badge></td>
                <td className="muted small">{entry.advice}</td>
              </tr>
            );
          })}
        </Table>
        <div className="notice info" style={{ margin: 16 }}>
          A habit reads the same cap the Reports page shows. Change a figure in Reports → Monthly caps and this table follows.
        </div>

        {plan.actions.length > 0 && (
          <ol className="plan-actions" style={{ margin: '0 16px 16px', paddingLeft: 20, lineHeight: 1.7 }}>
            {plan.actions.map((entry) => (
              <li key={entry.id}>
                <strong>{entry.title}</strong> — {entry.detail}{' '}
                <button className="btn ghost sm" type="button" onClick={() => go(entry.view)}>Open</button>
              </li>
            ))}
          </ol>
        )}
      </Section>

      <Section
        title="Savings"
        sub="Savings and ISA accounts: balances, account details, targets and regular contributions"
        actions={<Badge tone="green">{gbp(totalSaved)} saved</Badge>}
      >
        <div className="metric-list" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
          <div className="metric"><span>Total saved</span><strong>{gbp(totalSaved)}</strong></div>
          <div className="metric"><span>Regular saving</span><strong>{gbp(monthly)}/mo</strong></div>
          <div className="metric"><span>Accounts</span><strong>{accounts.length}</strong></div>
        </div>

        <Table className="ledger-table-start" head={['Account', 'Details', 'Balance', 'Target', 'Monthly', '']}>
          {accounts.map((account) => {
            const progress = account.targetPence ? Math.min(1, account.balancePence / account.targetPence) : null;
            return (
              <tr key={account.id}>
                <td>
                  <strong>{account.name}</strong>
                  <div className="muted small">{account.provider || '—'} · {account.type || 'Savings'}{account.interestRatePct ? ` · ${account.interestRatePct}%` : ''}</div>
                </td>
                <td className="muted small">
                  {account.sortCode ? `Sort code ${account.sortCode}` : 'No sort code'}
                  {account.accountNumber ? ` · Account ${account.accountNumber}` : ''}
                </td>
                <td className="num">{gbp(account.balancePence)}</td>
                <td>
                  {account.targetPence ? (
                    <>
                      <div className="num">{gbp(account.targetPence)}</div>
                      <progress value={progress ?? 0} max={1} style={{ width: 90 }} />
                    </>
                  ) : <span className="muted small">No target</span>}
                </td>
                <td className="num">{account.monthlyContributionPence ? `${gbp(account.monthlyContributionPence)} · day ${account.contributionDay ?? 1}` : '—'}</td>
                <td>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button className="btn ghost sm" type="button" onClick={() => edit(account)}>Edit</button>
                    <button className="btn ghost sm" type="button" onClick={() => remove(account)}>Remove</button>
                  </div>
                </td>
              </tr>
            );
          })}
        </Table>
        {accounts.length === 0 && <Empty>No savings accounts yet. Add an ISA or savings account below, with its balance and target.</Empty>}

        <div className="form-grid" style={{ padding: 16 }}>
          <Field label="Account name"><input className="input" placeholder="e.g. Rainy day savings" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field>
          <Field label="Provider / bank"><input className="input" value={form.provider} onChange={(event) => setForm({ ...form, provider: event.target.value })} /></Field>
          <Field label="Type">
            <select className="select" value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value })}>
              {TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          </Field>
          <Field label="Sort code"><input className="input" placeholder="00-00-00" value={form.sortCode} onChange={(event) => setForm({ ...form, sortCode: event.target.value })} /></Field>
          <Field label="Account number"><input className="input" value={form.accountNumber} onChange={(event) => setForm({ ...form, accountNumber: event.target.value })} /></Field>
          <Field label="Balance £"><input className="input" inputMode="decimal" value={form.balance} onChange={(event) => setForm({ ...form, balance: event.target.value })} /></Field>
          <Field label="Target £"><input className="input" inputMode="decimal" value={form.target} onChange={(event) => setForm({ ...form, target: event.target.value })} /></Field>
          <Field label="Target date" hint="Optional — used by Progress to work out the required monthly amount.">
            <input className="input" type="date" value={form.targetDate} onChange={(event) => setForm({ ...form, targetDate: event.target.value })} />
          </Field>
          <Field label="Monthly contribution £"><input className="input" inputMode="decimal" value={form.monthly} onChange={(event) => setForm({ ...form, monthly: event.target.value })} /></Field>
          <Field label="Contribution day"><input className="input" type="number" min={1} max={31} value={form.contributionDay} onChange={(event) => setForm({ ...form, contributionDay: event.target.value })} /></Field>
          <Field label="Interest rate %"><input className="input" inputMode="decimal" value={form.interest} onChange={(event) => setForm({ ...form, interest: event.target.value })} /></Field>
          <Field label="Notes"><input className="input" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} /></Field>
        </div>
        <div className="toolbar" style={{ borderBottom: 0 }}>
          <button className="btn primary" type="button" onClick={save}>{editing ? 'Save changes' : 'Add savings account'}</button>
          {editing && <button className="btn" type="button" onClick={reset}>Cancel</button>}
          <span className="muted small">Balances are recorded here; they do not move money or post transactions.</span>
        </div>
      </Section>
    </>
  );
}
