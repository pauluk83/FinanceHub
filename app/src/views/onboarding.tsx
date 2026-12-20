import { useState } from 'react';
import type { ViewProps } from '../types';
import { Badge, Empty, Field, Section, Table } from '../components';
import { dateUk, download, gbp, parseMoney, todayIso } from '../format';
import { blankDataset } from '../store';
import { billSheetsFor } from '../billSheets';
import { ProviderSetupSection } from './providerSetup';
import {
  BUDGET_TEMPLATES, applyTemplate, buildStarterBudget, isPristineBudget, starterBudgetOptions,
  starterBuildBlocked, starterTemplateId, templateProblem,
  type StarterAnswers, type StarterHousing,
} from '../../../core/templates';
import { addIncomePayment } from '../../../core/incomePlan';
import { buildMoneyBrief } from '../../../core/moneyBrief';
import { MoneyBriefList } from '../moneyBriefView';
import {
  clearStarterDraft, readStarterDraft, writeStarterDraft, type StarterDraft, type StarterStep,
} from '../starterSetup';

const METHODS = ['Direct Debit', 'Standing Order', 'Continuous Card Authority', 'Manual'];

function GuidedSetupView({ ds, engine, update, notify, go, setMonth, workspace, chooseWorkspace, onOpenDemo }: ViewProps) {
  const [basics, setBasics] = useState({
    year: ds.settings.targetYear,
    asOf: ds.settings.asOfDate,
    anchor: ds.settings.anchorDate,
    currency: ds.settings.currency,
    main: ds.accounts.find((a) => a.name === (ds.settings.primaryAccount || 'Current account'))?.name ?? ds.accounts[0]?.name ?? 'Current account',
    opening: '0',
  });
  const [acct, setAcct] = useState({ name: '', target: '', opening: '' });
  const [person, setPerson] = useState({ short: '', full: '', opening: '' });
  const [bill, setBill] = useState({ name: '', amount: '', due: '27', method: 'Direct Debit', sheet: '' });
  const rentProvider = ds.providers.rent;
  const [rentForm, setRentForm] = useState({
    providerName: typeof rentProvider?.providerName === 'string' && rentProvider.providerName
      ? rentProvider.providerName
      : typeof rentProvider?.displayName === 'string' ? rentProvider.displayName : '',
    monthlyRent: typeof rentProvider?.monthlyRentPence === 'number' && rentProvider.monthlyRentPence ? (rentProvider.monthlyRentPence / 100).toFixed(2) : '',
    monthlyPayment: typeof rentProvider?.monthlyPaymentPence === 'number' && rentProvider.monthlyPaymentPence ? (rentProvider.monthlyPaymentPence / 100).toFixed(2) : '',
    paymentDay: String(rentProvider?.paymentDay ?? 1),
    agreementType: typeof rentProvider?.agreementType === 'string' ? rentProvider.agreementType : 'Assured shorthold tenancy',
    tenancyStart: typeof rentProvider?.tenancyStart === 'string' ? rentProvider.tenancyStart : '',
    agreement: typeof rentProvider?.agreement === 'string' ? rentProvider.agreement : '',
    paymentPlan: typeof rentProvider?.paymentPlan === 'string' ? rentProvider.paymentPlan : '',
    weeklyRecurring: Boolean(rentProvider?.weeklyChargePence),
    weeklyCharge: typeof rentProvider?.weeklyChargePence === 'number' && rentProvider.weeklyChargePence ? (Math.abs(rentProvider.weeklyChargePence) / 100).toFixed(2) : '',
  });

  const primary = ds.settings.primaryAccount || ds.accounts[0]?.name || 'Current account';
  const sheets = billSheetsFor(ds);
  const balances = engine.accountBalances(ds.settings.asOfDate);
  const done = [ds.accounts.length > 0, ds.people.length > 0, ds.bills.length > 0, ds.transactions.length > 0].filter(Boolean).length;
  const firstRun = ds.accounts.length === 0 && ds.transactions.length === 0;

  const saveBasics = () => {
    if (!basics.asOf || !basics.anchor) return notify('Choose an As-Of date and a Balance Anchor date');
    update((d) => {
      d.settings.targetYear = Number(basics.year) || d.settings.targetYear;
      d.settings.asOfDate = basics.asOf;
      d.settings.anchorDate = basics.anchor;
      d.settings.lockCutoff = engine.lockCutoff(basics.asOf);
      d.settings.currency = basics.currency || '£';
    });
    setMonth(Number(basics.asOf.slice(5, 7)) || 1);
    notify('Budget basics saved');
  };

  const startFresh = () => {
    if (!confirm(
      `Start a blank ${basics.year} budget for “${basics.main}”?\n\nThis removes the imported accounts, people, cards, bills and transactions from this device. A JSON backup downloads first, and “Reset to imported workbook” can restore the workbook.`,
    )) return;
    download(`financehub-before-fresh-start-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(ds, null, 2), 'application/json');
    const fresh = blankDataset(ds, {
      year: Number(basics.year) || ds.settings.targetYear,
      asOf: basics.asOf,
      anchor: basics.anchor,
      mainAccount: basics.main,
      openingPence: parseMoney(basics.opening),
      currency: basics.currency,
    });
    update((d) => { Object.assign(d, fresh); });
    setMonth(Number(basics.asOf.slice(5, 7)) || 1);
    notify(`Blank budget ready for ${basics.main}`);
  };

  const templateBlock = templateProblem(ds);

  const applyBudgetTemplate = (id: string) => {
    const problem = templateProblem(ds);
    if (problem) return notify(problem);
    const template = BUDGET_TEMPLATES.find((entry) => entry.id === id);
    if (!template) return;
    const agreed = confirm([
      `Start the ${template.name} template?`,
      '',
      `${template.accounts.length} account${template.accounts.length === 1 ? '' : 's'}, ${template.bills.length} bills and ${template.savings.length} savings account${template.savings.length === 1 ? '' : 's'} with example amounts and zero balances.`,
      'No transactions are created. A JSON backup downloads first, and an existing budget is never overwritten.',
    ].join('\n'));
    if (!agreed) return;
    download(`financehub-before-template-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(ds, null, 2), 'application/json');
    const next = applyTemplate(ds, id, {
      year: Number(basics.year) || ds.settings.targetYear,
      asOf: basics.asOf,
      anchor: basics.anchor || basics.asOf,
      currency: basics.currency,
    });
    if (!next) return notify('That template could not be built');
    update((d) => { Object.assign(d, next); });
    setMonth(Number(basics.asOf.slice(5, 7)) || 1);
    notify(`${template.name} template ready — replace the example amounts with your own`);
  };

  const addAccount = () => {
    const name = acct.name.trim();
    if (!name) return notify('Give the account a name');
    if (ds.accounts.some((a) => a.name === name) || ds.people.some((p) => p.shortName === name) || ds.cards.some((c) => c.name === name)) {
      return notify('That name is already in use');
    }
    update((d) => {
      d.accounts.push({ name, targetPence: parseMoney(acct.target), openingPence: parseMoney(acct.opening), sortOrder: d.accounts.length + 1, active: true });
      if (d.accounts.length === 1) d.settings.primaryAccount = name;
    });
    setAcct({ name: '', target: '', opening: '' });
    notify(`${name} added`);
  };

  const addPerson = () => {
    const short = person.short.trim();
    if (!short) return notify('Give the person a short name');
    if (ds.people.some((p) => p.shortName === short) || ds.accounts.some((a) => a.name === short) || ds.cards.some((c) => c.name === short)) {
      return notify('That name is already in use');
    }
    update((d) => d.people.push({ shortName: short, fullName: person.full.trim() || short, openingPence: parseMoney(person.opening), sortOrder: d.people.length + 1, active: true }));
    setPerson({ short: '', full: '', opening: '' });
    notify(`${short} added`);
  };

  const addBill = () => {
    const name = bill.name.trim();
    if (!name) return notify('Give the bill a name');
    if (ds.bills.some((b) => b.name === name)) return notify('That bill already exists');
    update((d) => d.bills.push({
      name,
      amountPence: parseMoney(bill.amount),
      dueDay: Number(bill.due) || 1,
      linkedSheet: bill.sheet,
      frequency: 'Monthly',
      latestBalancePence: 0,
      latestPaymentPence: 0,
      sortOrder: d.bills.length + 1,
      active: true,
      effectiveFrom: '',
      paymentMethod: bill.method,
      baseAmountPence: parseMoney(bill.amount),
      baseDueDay: Number(bill.due) || 1,
    }));
    setBill({ name: '', amount: '', due: '27', method: 'Direct Debit', sheet: '' });
    notify(`${name} will appear in this month’s bill run`);
  };

  const saveRentAgreement = () => {
    const monthly = parseMoney(rentForm.monthlyRent);
    if (!monthly) return notify('Enter the monthly rent you are liable for');
    const payment = parseMoney(rentForm.monthlyPayment) || monthly;
    const day = Math.min(28, Math.max(1, Number(rentForm.paymentDay) || 1));
    const weekly = rentForm.weeklyRecurring ? (parseMoney(rentForm.weeklyCharge) || Math.round(monthly / 4)) : 0;
    const name = rentForm.providerName.trim() || 'Landlord';
    const start = /^\d{4}-\d{2}-\d{2}$/.test(rentForm.tenancyStart) ? rentForm.tenancyStart : '';
    update((d) => {
      const provider = d.providers.rent ?? (d.providers.rent = { enabled: true, year: d.settings.targetYear, entries: [] });
      provider.enabled = true;
      provider.providerName = name;
      provider.displayName = name;
      provider.monthlyRentPence = monthly;
      provider.monthlyPaymentPence = payment;
      provider.paymentDay = day;
      provider.agreementType = rentForm.agreementType;
      provider.agreement = rentForm.agreement.trim();
      provider.paymentPlan = rentForm.paymentPlan.trim();
      provider.tenancyStart = start;
      provider.weeklyChargePence = weekly ? -weekly : 0;
      if (weekly && (provider.entries ?? []).length === 0) {
        const first = start || `${d.settings.targetYear}-01-01`;
        const last = `${d.settings.targetYear}-12-31`;
        const entries: { date: string; description: string; amountPence: number; balancePence: number }[] = [];
        let running = 0;
        for (let time = Date.parse(first); Number.isFinite(time) && time <= Date.parse(last); time += 7 * 86_400_000) {
          running -= weekly;
          entries.push({ date: new Date(time).toISOString().slice(0, 10), description: 'Rent Charge', amountPence: -weekly, balancePence: running });
        }
        provider.entries = entries;
      }
      const existing = d.bills.find((entry) => entry.name === 'Rent');
      if (existing) {
        existing.amountPence = payment;
        existing.baseAmountPence = payment;
        existing.dueDay = day;
        existing.baseDueDay = day;
        existing.linkedSheet = 'Rent';
        existing.paymentMethod = 'Standing Order';
        existing.active = true;
      } else {
        d.bills.push({
          name: 'Rent', amountPence: payment, dueDay: day, linkedSheet: 'Rent', frequency: 'Monthly',
          latestBalancePence: 0, latestPaymentPence: 0, sortOrder: d.bills.length + 1, active: true,
          effectiveFrom: '', paymentMethod: 'Standing Order', baseAmountPence: payment, baseDueDay: day,
        });
      }
    });
    notify(`Rent set up — ${gbp(payment)} on day ${day} each month`);
  };

  return (
    <>
      {firstRun && (
        <Section
          title="Start your budget"
          sub="First run: choose a blank budget you will fill in, or explore the demo with sample data. Nothing is uploaded by either choice."
          actions={<Badge tone="blue">First run</Badge>}
        >
          <div className="workspace-choice">
            <button type="button" className="workspace-choice-card" onClick={startFresh}>
              <span className="workspace-choice-icon" aria-hidden="true">▣</span>
              <strong>Blank budget</strong>
              <span>Start with one main account and add your own people, bills and transactions.</span>
              <small>Opens the guided setup below</small>
            </button>
            <button type="button" className="workspace-choice-card" onClick={() => onOpenDemo?.()} disabled={!onOpenDemo}>
              <span className="workspace-choice-icon" aria-hidden="true">◇</span>
              <strong>Demo workspace</strong>
              <span>Explore every screen with sample data before entering your own.</span>
              <small>Nothing you change in the demo is saved</small>
            </button>
          </div>
        </Section>
      )}

      <Section
        title="Start from a template"
        sub="Structure only: example accounts, bills and categories with zero balances. No transactions, no provider ledgers, and an existing budget is never overwritten."
        actions={<Badge tone={templateBlock ? 'neutral' : 'blue'}>{BUDGET_TEMPLATES.length} templates</Badge>}
      >
        <div className="workspace-choice">
          {BUDGET_TEMPLATES.map((template) => (
            <button
              key={template.id}
              type="button"
              className="workspace-choice-card"
              onClick={() => applyBudgetTemplate(template.id)}
              disabled={Boolean(templateBlock)}
            >
              <span className="workspace-choice-icon" aria-hidden="true">▤</span>
              <strong>{template.name}</strong>
              <span>{template.description}</span>
              <small>{template.accounts.length} accounts · {template.bills.length} bills · {template.savings.length} savings</small>
            </button>
          ))}
        </div>
        <div style={{ padding: '0 16px 16px' }}>
          <div className={`notice ${templateBlock ? 'warn' : 'info'}`}>
            {templateBlock ?? 'Templates run only on an empty budget. A JSON backup downloads before anything changes.'}
          </div>
        </div>
      </Section>

      <Section
        title="Where should this budget live?"
        sub="Choose an account for browser sync, or keep this workspace local to this device."
        actions={<Badge tone={workspace === 'demo' ? 'blue' : workspace === 'account' ? 'green' : 'amber'}>{workspace === 'demo' ? 'Demo' : workspace === 'account' ? 'Account sync' : 'Local only'}</Badge>}
      >
        <div className="workspace-choice">
          <button
            type="button"
            className={`workspace-choice-card ${workspace === 'account' ? 'selected' : ''}`}
            onClick={() => chooseWorkspace('account')}
            disabled={workspace === 'account'}
          >
            <span className="workspace-choice-icon" aria-hidden="true">☁</span>
            <strong>Account · browser sync</strong>
            <span>Sign in to keep the budget in Supabase and open it on another device.</span>
            <small>{workspace === 'account' ? 'Current workspace' : 'Switch to account'}</small>
          </button>
          <button
            type="button"
            className={`workspace-choice-card ${workspace === 'local' ? 'selected' : ''}`}
            onClick={() => chooseWorkspace('local')}
            disabled={workspace === 'local'}
          >
            <span className="workspace-choice-icon" aria-hidden="true">▣</span>
            <strong>Local · this device</strong>
            <span>Keep this budget in this browser or device only. No account is required.</span>
            <small>{workspace === 'local' ? 'Current workspace' : 'Switch to local'}</small>
          </button>
        </div>
        <div className="workspace-choice-note">
          Switching to local signs you out of the cloud account. Switching to account may open the sign-in screen. Local data is not protected by a login.
        </div>
      </Section>

      <Section
        title="Guided setup"
        sub="Onboarding for a new budget. Ongoing changes live in Settings; bills and link sheets are managed under Bills."
        actions={<Badge tone={done === 4 ? 'green' : 'blue'}>{done}/4 essentials</Badge>}
      >
        <div className="metric-list" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
          <div className="metric"><span>Bank accounts</span><strong>{ds.accounts.length}</strong></div>
          <div className="metric"><span>People</span><strong>{ds.people.length}</strong></div>
          <div className="metric"><span>Bills</span><strong>{ds.bills.length}</strong></div>
          <div className="metric"><span>Transactions</span><strong>{ds.transactions.length}</strong></div>
        </div>
        <div style={{ padding: '0 16px 16px' }}>
          <div className="notice info">
            Already have data? Start with the basics below and add only what is missing.
            Want a clean slate? Use “Start blank budget” — it downloads a backup before clearing the imported workbook.
          </div>
        </div>
      </Section>

      <Section title="1. Budget basics" sub="These dates drive every month, the lock cutoff and the balance anchor">
        <div className="form-grid">
          <Field label="Budget year">
            <input type="number" value={basics.year} onChange={(e) => setBasics({ ...basics, year: Number(e.target.value) })} />
          </Field>
          <Field label="As-of date" hint="What date are your balances correct to?">
            <input type="date" value={basics.asOf} onChange={(e) => setBasics({ ...basics, asOf: e.target.value })} />
          </Field>
          <Field label="Balance anchor date" hint="Usually the date you entered your opening balances">
            <input type="date" value={basics.anchor} onChange={(e) => setBasics({ ...basics, anchor: e.target.value })} />
          </Field>
          <Field label="Currency symbol">
            <input value={basics.currency} onChange={(e) => setBasics({ ...basics, currency: e.target.value })} />
          </Field>
        </div>
        <div className="toolbar" style={{ borderBottom: 0 }}>
          <button className="btn primary" onClick={saveBasics}>Save budget basics</button>
          <span className="muted small">Lock cutoff will be {dateUk(engine.lockCutoff(basics.asOf))}</span>
        </div>
      </Section>

      <div className="two-col">
        <Section title="Start from a clean slate" sub="Use this when you are setting FinanceHub up for someone new">
          <div style={{ padding: 16, display: 'grid', gap: 12 }}>
            <Field label="Main bank account name" hint="Income, day-to-day spending and the balance formula use this account">
              <input className="input" value={basics.main} onChange={(e) => setBasics({ ...basics, main: e.target.value })} />
            </Field>
            <Field label="Opening balance £" hint="The cleared balance on the Balance Anchor date">
              <input className="input" inputMode="decimal" value={basics.opening} onChange={(e) => setBasics({ ...basics, opening: e.target.value })} />
            </Field>
            <div className="notice warn">
              Clears imported accounts, people, cards, bills, transactions, holidays and provider ledgers.
              A full JSON backup downloads first; “Reset to imported workbook” in Settings restores the original.
            </div>
            <button className="btn danger" onClick={startFresh}>Start blank budget</button>
            <button className="btn" onClick={() => go('settings')}>Open all settings</button>
          </div>
        </Section>

        <Section title="2. Bank accounts" sub="Add every account whose balance you want to track; set one as the main account">
          <Table head={['Account', 'Balance', 'Main', '']}>
            {balances.map((a) => (
              <tr key={a.name}>
                <td><strong>{a.name}</strong></td>
                <td className="num">{gbp(a.balancePence)}</td>
                <td>{a.name === primary ? <Badge tone="green">Main</Badge> : <button className="btn ghost sm" onClick={() => update((d) => { d.settings.primaryAccount = a.name; })}>Make main</button>}</td>
                <td className="muted small">{a.targetPence ? `Target ${gbp(a.targetPence)}` : 'No target'}</td>
              </tr>
            ))}
          </Table>
          {balances.length === 0 && <Empty>No accounts yet. Add your main account below.</Empty>}
          <div className="inline-form">
            <Field label="Account name"><input className="input" placeholder="e.g. Current account" value={acct.name} onChange={(e) => setAcct({ ...acct, name: e.target.value })} /></Field>
            <Field label="Target £"><input className="input" inputMode="decimal" value={acct.target} onChange={(e) => setAcct({ ...acct, target: e.target.value })} /></Field>
            <Field label="Opening £"><input className="input" inputMode="decimal" value={acct.opening} onChange={(e) => setAcct({ ...acct, opening: e.target.value })} /></Field>
            <button className="btn primary" onClick={addAccount}>Add account</button>
          </div>
        </Section>
      </div>

      <Section title="3. People you lend to" sub="Optional — owed is opening + lent − repaid">
        <Table head={['Person', 'Opening', 'Owed', '']}>
          {engine.owedByPerson(ds.settings.asOfDate).map((p) => (
            <tr key={p.shortName}>
              <td><strong>{p.shortName}</strong><div className="muted small">{p.fullName}</div></td>
              <td className="num">{gbp(p.openingPence)}</td>
              <td className="num">{gbp(p.balancePence)}</td>
              <td />
            </tr>
          ))}
        </Table>
        {ds.people.length === 0 && <Empty>No people yet. Add someone if you track money lent and repaid.</Empty>}
        <div className="inline-form">
          <Field label="Short name"><input className="input" value={person.short} onChange={(e) => setPerson({ ...person, short: e.target.value })} /></Field>
          <Field label="Full name"><input className="input" value={person.full} onChange={(e) => setPerson({ ...person, full: e.target.value })} /></Field>
          <Field label="Opening £"><input className="input" inputMode="decimal" value={person.opening} onChange={(e) => setPerson({ ...person, opening: e.target.value })} /></Field>
          <button className="btn primary" onClick={addPerson}>Add person</button>
        </div>
      </Section>

      <Section title="4. Recurring bills" sub="Monthly bills are projected into open months; manage link sheets and one-off changes from Bills and Settings">
        <Table head={['Bill', 'Base', 'Due day', 'Method', '']}>
          {ds.bills.map((b) => (
            <tr key={b.name}>
              <td><strong>{b.name}</strong><div className="muted small">{b.linkedSheet ? `Linked to ${b.linkedSheet}` : 'Standalone'}</div></td>
              <td className="num">{gbp(b.baseAmountPence || b.amountPence)}</td>
              <td className="num">{b.dueDay || '—'}</td>
              <td className="muted small">{b.paymentMethod || '—'}</td>
              <td>{b.active ? <Badge tone="green">Active</Badge> : <Badge tone="neutral">Paused</Badge>}</td>
            </tr>
          ))}
        </Table>
        {ds.bills.length === 0 && <Empty>No bills yet. Add rent, utilities or subscriptions below.</Empty>}
        <div className="inline-form">
          <Field label="Bill name"><input className="input" value={bill.name} onChange={(e) => setBill({ ...bill, name: e.target.value })} /></Field>
          <Field label="Amount £"><input className="input" inputMode="decimal" value={bill.amount} onChange={(e) => setBill({ ...bill, amount: e.target.value })} /></Field>
          <Field label="Due day"><input className="input" type="number" value={bill.due} onChange={(e) => setBill({ ...bill, due: e.target.value })} /></Field>
          <Field label="Method">
            <select className="select" value={bill.method} onChange={(e) => setBill({ ...bill, method: e.target.value })}>
              {METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </Field>
          <Field label="Linked sheet" hint="Add or edit link sheets under Bills">
            <select className="select" value={bill.sheet} onChange={(e) => setBill({ ...bill, sheet: e.target.value })}>
              <option value="">None</option>
              {sheets.map((sheet) => <option key={sheet.name} value={sheet.name}>{sheet.name}</option>)}
            </select>
          </Field>
          <button className="btn primary" onClick={addBill}>Add bill</button>
        </div>
      </Section>

      <Section title="5. Rent agreement" sub="What you are liable for, the agreement and when the payment leaves each month">
        <div className="form-grid" style={{ padding: 16 }}>
          <Field label="Landlord or agent" hint="Used as the provider name in the menu">
            <input className="input" placeholder="e.g. Landlord" value={rentForm.providerName} onChange={(e) => setRentForm({ ...rentForm, providerName: e.target.value })} />
          </Field>
          <Field label="Rent you are liable for each month £" hint="The contractual monthly rent">
            <input className="input" inputMode="decimal" value={rentForm.monthlyRent} onChange={(e) => setRentForm({ ...rentForm, monthlyRent: e.target.value })} />
          </Field>
          <Field label="Agreement type">
            <select className="select" value={rentForm.agreementType} onChange={(e) => setRentForm({ ...rentForm, agreementType: e.target.value })}>
              {['Assured shorthold tenancy', 'Licence agreement', 'Lodger agreement', 'Owner-occupier mortgage', 'Other'].map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          </Field>
          <Field label="Tenancy start"><input className="input" type="date" value={rentForm.tenancyStart} onChange={(e) => setRentForm({ ...rentForm, tenancyStart: e.target.value })} /></Field>
          <Field label="Payment each month £" hint="Defaults to the monthly rent">
            <input className="input" inputMode="decimal" value={rentForm.monthlyPayment} onChange={(e) => setRentForm({ ...rentForm, monthlyPayment: e.target.value })} />
          </Field>
          <Field label="Payment day" hint="The day the payment leaves each month (1–28)">
            <input className="input" type="number" min={1} max={28} value={rentForm.paymentDay} onChange={(e) => setRentForm({ ...rentForm, paymentDay: e.target.value })} />
          </Field>
          <Field label="Agreement details" hint="Deposit, term, break clause or anything you need to remember">
            <input className="input" value={rentForm.agreement} onChange={(e) => setRentForm({ ...rentForm, agreement: e.target.value })} />
          </Field>
          <Field label="Payment agreement" hint="Standing order, direct debit or arrangement">
            <input className="input" value={rentForm.paymentPlan} onChange={(e) => setRentForm({ ...rentForm, paymentPlan: e.target.value })} />
          </Field>
          <Field label="Weekly charge">
            <label className="muted small" style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 34 }}>
              <input type="checkbox" checked={rentForm.weeklyRecurring} onChange={(e) => setRentForm({ ...rentForm, weeklyRecurring: e.target.checked })} />
              Add weekly rent charges as recurring ledger rows
            </label>
          </Field>
          <Field label="Weekly charge £" hint="Optional — one quarter of the monthly rent by default">
            <input className="input" inputMode="decimal" disabled={!rentForm.weeklyRecurring} value={rentForm.weeklyCharge} onChange={(e) => setRentForm({ ...rentForm, weeklyCharge: e.target.value })} />
          </Field>
        </div>
        <div className="toolbar" style={{ borderBottom: 0 }}>
          <button className="btn primary" onClick={saveRentAgreement}>Save rent agreement</button>
          <span className="muted small">Creates the monthly Rent bill and, when enabled, the weekly Rent Charge rows.</span>
        </div>
      </Section>

      <ProviderSetupSection ds={ds} update={update} notify={notify} />

      <Section title="6. Add your first transactions" sub="Import a bank CSV or enter them directly — nothing is auto-posted">
        <div className="toolbar" style={{ borderBottom: 0 }}>
          <button className="btn" onClick={() => go('import')}>Import a CSV</button>
          <button className="btn" onClick={() => go('transactions')}>Add manually</button>
          <div className="toolbar-spacer" />
          <button className="btn primary" onClick={() => go('dashboard')}>Finish — open dashboard</button>
        </div>
        <div style={{ padding: '0 16px 16px' }}>
          <div className="notice info">            People, bills and transactions are optional at first — you can reopen this page from Settings → Onboarding & reset.</div>
        </div>
      </Section>
    </>
  );
}

const STARTER_STEPS: { id: StarterStep; label: string }[] = [
  { id: 'questions', label: 'Rent or own' },
  { id: 'account', label: 'Account' },
  { id: 'bills', label: 'Top bills' },
  { id: 'result', label: 'Safe to spend' },
];

const HOUSING_OPTIONS: { id: StarterHousing; label: string; hint: string }[] = [
  { id: 'rent', label: 'Rent', hint: 'I pay rent each month' },
  { id: 'mortgage', label: 'Mortgage', hint: 'I own my home with a mortgage' },
  { id: 'own', label: 'Own outright', hint: 'I own my home with no mortgage or rent' },
];

const DEFAULT_STARTER_DRAFT: StarterDraft = { step: 'questions', housing: 'rent', benefits: false };

function starterPreview(answers: StarterAnswers): string {
  const template = BUDGET_TEMPLATES.find((entry) => entry.id === starterTemplateId(answers));
  const name = template?.name ?? 'starter';
  const parts = [`We will start from the ${name} template with example bills you can edit.`];
  if (answers.housing === 'own') {
    parts.push('There is no rent or mortgage bill; council tax, utilities and an emergency fund example are included.');
  } else if (!answers.benefits) {
    parts.push(answers.housing === 'mortgage'
      ? 'Mortgage, council tax, utilities and an emergency fund example are included.'
      : 'Rent, council tax, utilities and an emergency fund example are included.');
  }
  if (answers.benefits) parts.push('Bill examples are lower, and no cards, debts or savings are assumed.');
  return parts.join(' ');
}

function StarterWizard({
  ds, engine, update, notify, go, setMonth, userId, year, month, draft, onDraft, onFinish, onUseFullSetup, onOpenDemo,
}: ViewProps & {
  draft: StarterDraft;
  onDraft: (next: StarterDraft) => void;
  onFinish: () => void;
  onUseFullSetup: () => void;
}) {
  const [answers, setAnswers] = useState<StarterAnswers>({ housing: draft.housing, benefits: draft.benefits });
  const initialAccount = ds.accounts.find((account) => account.name === (ds.settings.primaryAccount || '')) ?? ds.accounts[0];
  const [accountForm, setAccountForm] = useState({
    name: initialAccount?.name ?? ds.settings.primaryAccount ?? 'Current account',
    opening: initialAccount ? (initialAccount.openingPence / 100).toFixed(2) : '0',
  });
  const [billDraft, setBillDraft] = useState({ name: '', amount: '', due: '15' });
  const [incomeDraft, setIncomeDraft] = useState<{ scheme: 'pip' | 'uc'; date: string; amount: string }>({
    scheme: 'pip', date: '', amount: '',
  });
  const [incomeAdded, setIncomeAdded] = useState(false);

  const step = draft.step;
  void userId;
  void year;
  const today = todayIso();
  const hasAccount = ds.accounts.some((account) => account.active !== false);
  const template = BUDGET_TEMPLATES.find((entry) => entry.id === starterTemplateId(answers));
  const templateName = template?.name ?? 'starter';
  const totalBills = ds.bills.reduce((sum, entry) => sum + (Number(entry.amountPence) || 0), 0);
  const brief = buildMoneyBrief(ds, engine, today);
  const currentIndex = STARTER_STEPS.findIndex((entry) => entry.id === step);

  const buildBudget = () => {
    if (starterBuildBlocked(ds)) {
      notify('This budget already has an account or records. Finish setup or use the full guided setup to change these answers.');
      return;
    }
    const options = starterBudgetOptions(ds, today);
    const built = buildStarterBudget(ds, answers, { ...options, account: null });
    if (!built) {
      notify('The starter budget could not be built from those answers.');
      return;
    }
    update((dataset) => { Object.assign(dataset, built); });
    setMonth(Number(built.settings.asOfDate.slice(5, 7)) || month);
    onDraft({ step: 'account', housing: answers.housing, benefits: answers.benefits });
    notify('Starter budget ready — add or import one account.');
  };

  const saveStarterAccount = () => {
    const name = accountForm.name.trim();
    if (!name) {
      notify('Give the account a name.');
      return;
    }
    const existing = ds.accounts.find((account) => account.name === (ds.settings.primaryAccount || '')) ?? ds.accounts[0];
    if (ds.accounts.some((account) => account.name !== existing?.name && account.name === name)
      || ds.people.some((person) => person.shortName === name)
      || ds.cards.some((card) => card.name === name)) {
      notify('That name is already in use.');
      return;
    }
    const openingPence = parseMoney(accountForm.opening);
    if (!Number.isFinite(openingPence)) {
      notify('Enter a valid opening balance.');
      return;
    }
    if (!existing) {
      update((dataset) => {
        dataset.accounts.push({ name, targetPence: 0, openingPence, sortOrder: dataset.accounts.length + 1, active: true });
        dataset.settings.primaryAccount = name;
      });
      setAccountForm({ name, opening: (openingPence / 100).toFixed(2) });
      notify(`${name} added.`);
      return;
    }
    update((dataset) => {
      const account = dataset.accounts.find((entry) => entry.name === existing.name) ?? dataset.accounts[0];
      if (!account) return;
      const oldName = account.name;
      account.name = name;
      account.openingPence = openingPence;
      dataset.settings.primaryAccount = name;
      if (oldName !== name) {
        dataset.transactions.forEach((transaction) => { if (transaction.account === oldName) transaction.account = name; });
        dataset.bills.forEach((bill) => { if (bill.account === oldName) bill.account = name; });
      }
    });
    setAccountForm({ name, opening: (openingPence / 100).toFixed(2) });
    notify(`${name} saved.`);
  };

  const removeStarterAccount = () => {
    const existing = ds.accounts.find((account) => account.name === (ds.settings.primaryAccount || '')) ?? ds.accounts[0];
    if (!existing) return;
    if (ds.transactions.length > 0) {
      notify('Imported transactions use this account. Keep it, or edit accounts later on the Accounts page.');
      return;
    }
    if (!confirm(`Remove “${existing.name}” from this starter budget?`)) return;
    update((dataset) => {
      dataset.accounts = dataset.accounts.filter((account) => account.name !== existing.name);
      dataset.settings.primaryAccount = dataset.accounts[0]?.name ?? '';
    });
    setAccountForm({ name: 'Current account', opening: '0' });
    notify(`${existing.name} removed.`);
  };

  const startStarterImport = () => {
    const existing = ds.accounts.find((account) => account.name === (ds.settings.primaryAccount || '')) ?? ds.accounts[0];
    const target = existing?.name || accountForm.name.trim() || ds.settings.primaryAccount || 'Current account';
    update((dataset) => {
      if (dataset.accounts.length === 0) {
        dataset.accounts.push({ name: target, targetPence: 0, openingPence: 0, sortOrder: 1, active: true });
        dataset.settings.primaryAccount = target;
      }
    });
    onDraft({ step: 'account', housing: draft.housing, benefits: draft.benefits, importing: true });
    go('import');
  };

  const updateStarterBill = (index: number, patch: { name?: string; amountPence?: number; dueDay?: number }) => {
    update((dataset) => {
      const entry = dataset.bills[index];
      if (!entry) return;
      if (patch.name !== undefined) entry.name = patch.name;
      if (patch.amountPence !== undefined) {
        const amount = Math.max(0, Math.round(patch.amountPence));
        entry.amountPence = amount;
        entry.baseAmountPence = amount;
      }
      if (patch.dueDay !== undefined) {
        const day = Math.min(31, Math.max(1, Math.round(patch.dueDay) || 1));
        entry.dueDay = day;
        entry.baseDueDay = day;
      }
    });
  };

  const renameStarterBill = (index: number, value: string) => {
    const name = value.trim();
    const current = ds.bills[index];
    if (!current || !name || name === current.name) return;
    if (ds.bills.some((entry, position) => position !== index && entry.name.toLowerCase() === name.toLowerCase())) {
      notify('A bill with that name already exists.');
      return;
    }
    updateStarterBill(index, { name });
  };

  const editStarterBillAmount = (index: number, value: string) => {
    const current = ds.bills[index];
    const amountPence = parseMoney(value);
    if (!current) return;
    if (!Number.isFinite(amountPence) || amountPence <= 0) {
      notify('Enter a monthly bill amount above £0.');
      return;
    }
    if (amountPence === current.amountPence) return;
    updateStarterBill(index, { amountPence });
  };

  const removeStarterBill = (index: number) => {
    const name = ds.bills[index]?.name ?? 'Bill';
    update((dataset) => {
      dataset.bills.splice(index, 1);
      dataset.bills.forEach((entry, position) => { entry.sortOrder = position + 1; });
    });
    notify(`${name} removed.`);
  };

  const addStarterBill = () => {
    const name = billDraft.name.trim();
    if (!name) {
      notify('Give the bill a name.');
      return;
    }
    if (ds.bills.some((entry) => entry.name.toLowerCase() === name.toLowerCase())) {
      notify('That bill already exists.');
      return;
    }
    const amountPence = parseMoney(billDraft.amount);
    if (!Number.isFinite(amountPence) || amountPence <= 0) {
      notify('Enter a monthly bill amount above £0.');
      return;
    }
    const dueDay = Math.min(31, Math.max(1, Math.round(Number(billDraft.due) || 15)));
    update((dataset) => {
      dataset.bills.push({
        name, amountPence, dueDay, linkedSheet: '', frequency: 'Monthly',
        latestBalancePence: 0, latestPaymentPence: 0, sortOrder: dataset.bills.length + 1, active: true,
        effectiveFrom: '', paymentMethod: 'Direct Debit', baseAmountPence: amountPence, baseDueDay: dueDay,
      });
    });
    setBillDraft({ name: '', amount: '', due: '15' });
    notify(`${name} added.`);
  };

  const addStarterIncome = () => {
    const pence = parseMoney(incomeDraft.amount);
    if (!Number.isFinite(pence) || pence <= 0) {
      notify('Enter a benefit payment amount above £0.');
      return;
    }
    const probe = {
      ...ds,
      incomeSchedules: { pip: [...(ds.incomeSchedules?.pip ?? [])], uc: [...(ds.incomeSchedules?.uc ?? [])] },
    };
    if (!addIncomePayment(probe, incomeDraft.scheme, incomeDraft.date, pence)) {
      notify('Choose a date in 2026, 2027 or 2028 for the payment.');
      return;
    }
    update((dataset) => { addIncomePayment(dataset, incomeDraft.scheme, incomeDraft.date, pence); });
    setIncomeDraft({ scheme: incomeDraft.scheme, date: '', amount: '' });
    setIncomeAdded(true);
    notify('Benefit payment added — the forecast and safe to spend now use it.');
  };

  const available = brief.safe.availablePence;
  const horizon = brief.safe.nextIncomeDate
    ? `before ${brief.safe.nextIncomeKind ?? 'income'} on ${dateUk(brief.safe.horizonDate)}`
    : `before month end on ${dateUk(brief.safe.horizonDate)}`;

  return (
    <Section
      title="Set up your budget"
      sub="Four quick steps: your home and benefits, one account, top bills, then safe to spend."
      actions={(
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <Badge tone="blue">About 5 minutes</Badge>
          <button className="btn ghost sm" type="button" onClick={onUseFullSetup}>Use full guided setup</button>
        </div>
      )}
    >
      <div className="starter-steps" aria-label="Setup progress">
        {STARTER_STEPS.map((entry, index) => (
          <span
            key={entry.id}
            className={`starter-step ${index < currentIndex ? 'done' : index === currentIndex ? 'current' : ''}`}
            aria-current={index === currentIndex ? 'step' : undefined}
          >
            <b>{index < currentIndex ? '✓' : index + 1}</b>
            {entry.label}
          </span>
        ))}
      </div>

      {step === 'questions' && (
        <div className="starter-body">
          <div className="starter-question">
            <h3>Do you rent or own your home?</h3>
            <div className="starter-choice-grid" role="group" aria-label="Housing">
              {HOUSING_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className={`starter-choice ${answers.housing === option.id ? 'selected' : ''}`}
                  aria-pressed={answers.housing === option.id}
                  onClick={() => setAnswers({ ...answers, housing: option.id })}
                >
                  <strong>{option.label}</strong>
                  <span>{option.hint}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="starter-question">
            <h3>Do you get benefits such as PIP or Universal Credit?</h3>
            <div className="starter-choice-grid two" role="group" aria-label="Benefits">
              <button
                type="button"
                className={`starter-choice ${answers.benefits ? 'selected' : ''}`}
                aria-pressed={answers.benefits}
                onClick={() => setAnswers({ ...answers, benefits: true })}
              >
                <strong>Yes</strong>
                <span>PIP, Universal Credit or both</span>
              </button>
              <button
                type="button"
                className={`starter-choice ${!answers.benefits ? 'selected' : ''}`}
                aria-pressed={!answers.benefits}
                onClick={() => setAnswers({ ...answers, benefits: false })}
              >
                <strong>No</strong>
                <span>No benefit income</span>
              </button>
            </div>
          </div>
          <div className="notice info">{starterPreview(answers)}</div>
          <div className="starter-actions">
            <button className="btn primary" type="button" onClick={buildBudget}>Create my starter budget</button>
            {onOpenDemo && (
              <button className="btn" type="button" onClick={() => onOpenDemo()}>Try the demo first</button>
            )}
            <span className="muted small">Next: add or import one account, check your top bills, then see safe to spend.</span>
          </div>
        </div>
      )}

      {step === 'account' && (
        <div className="starter-body">
          <div className="starter-question">
            <h3>{hasAccount ? 'Your main account' : 'Add or import one account'}</h3>
            <p className="muted small">One main current account is enough for safe to spend. Use the cleared balance on {dateUk(today)}. You can add more accounts later.</p>
          </div>
          {ds.accounts.length > 0 && (
            <Table head={['Account', 'Opening balance', '']}>
              {ds.accounts.map((account) => (
                <tr key={account.name}>
                  <td><strong>{account.name}</strong>{account.name === ds.settings.primaryAccount && <> <Badge tone="green">Main</Badge></>}</td>
                  <td className="num">{gbp(account.openingPence)}</td>
                  <td className="muted small">{account.name === ds.settings.primaryAccount ? 'Used for safe to spend' : ''}</td>
                </tr>
              ))}
            </Table>
          )}
          <div className="inline-form" style={{ borderTop: ds.accounts.length > 0 ? undefined : 0, background: ds.accounts.length > 0 ? undefined : 'transparent' }}>
            <Field label="Account name">
              <input className="input" placeholder="e.g. Current account" value={accountForm.name} onChange={(event) => setAccountForm({ ...accountForm, name: event.target.value })} />
            </Field>
            <Field label="Opening balance £" hint={`Cleared balance on ${dateUk(today)}`}>
              <input className="input" inputMode="decimal" value={accountForm.opening} onChange={(event) => setAccountForm({ ...accountForm, opening: event.target.value })} />
            </Field>
            {hasAccount ? (
              <>
                <button className="btn primary" type="button" onClick={saveStarterAccount}>Save account</button>
                <button className="btn ghost" type="button" onClick={removeStarterAccount} disabled={ds.transactions.length > 0}>Remove account</button>
              </>
            ) : (
              <button className="btn primary" type="button" onClick={saveStarterAccount}>Add account</button>
            )}
          </div>
          {ds.transactions.length > 0 && (
            <div className="notice info">
              {ds.transactions.length} imported transaction{ds.transactions.length === 1 ? '' : 's'} will be included in your budget.
            </div>
          )}
          <div className="starter-actions">
            {!hasAccount && ds.transactions.length === 0 && !starterBuildBlocked(ds) && (
              <button className="btn ghost" type="button" onClick={() => onDraft({ step: 'questions', housing: answers.housing, benefits: answers.benefits })}>Back</button>
            )}
            <button className="btn" type="button" onClick={startStarterImport}>{hasAccount ? 'Import more transactions' : 'Import a bank statement instead'}</button>
            <button className="btn primary" type="button" disabled={!hasAccount} onClick={() => onDraft({ step: 'bills', housing: draft.housing, benefits: draft.benefits })}>Next: top bills</button>
            {!hasAccount && <span className="muted small">Add or import one account to continue.</span>}
            {hasAccount && <span className="muted small">Starter answers are fixed once an account is added. Use the full guided setup to change them.</span>}
          </div>
        </div>
      )}

      {step === 'bills' && (
        <div className="starter-body">
          <div className="starter-question">
            <h3>Check your top bills</h3>
            <p className="muted small">These are example amounts from the {templateName}. Change them to match your bills, remove any you do not pay, or add one.</p>
          </div>
          {ds.bills.length > 0 ? (
            <div className="starter-bill-list">
              <div className="starter-bill-row starter-bill-head" aria-hidden="true">
                <span>Bill</span><span>Monthly £</span><span>Due day</span><span />
              </div>
              {ds.bills.map((entry, index) => (
                <div className="starter-bill-row" key={`${index}-${entry.name}`}>
                  <input
                    key={`name-${index}-${entry.name}`}
                    className="input"
                    defaultValue={entry.name}
                    aria-label={`Bill name for ${entry.name}`}
                    onBlur={(event) => renameStarterBill(index, event.target.value)}
                  />
                  <input
                    key={`amount-${index}-${entry.amountPence}`}
                    className="input"
                    inputMode="decimal"
                    defaultValue={(entry.amountPence / 100).toFixed(2)}
                    aria-label={`Monthly amount for ${entry.name}`}
                    onBlur={(event) => editStarterBillAmount(index, event.target.value)}
                  />
                  <input
                    key={`due-${index}-${entry.dueDay}`}
                    className="input"
                    type="number"
                    min={1}
                    max={31}
                    defaultValue={entry.dueDay}
                    aria-label={`Due day for ${entry.name}`}
                    onBlur={(event) => updateStarterBill(index, { dueDay: Number(event.target.value) })}
                  />
                  <button className="btn ghost sm" type="button" onClick={() => removeStarterBill(index)} aria-label={`Remove ${entry.name}`}>Remove</button>
                </div>
              ))}
            </div>
          ) : (
            <Empty>No bills yet. Add your rent or mortgage, council tax, energy and other regular bills below.</Empty>
          )}
          <div className="inline-form starter-add-bill">
            <Field label="Add another bill"><input className="input" placeholder="e.g. Insurance" value={billDraft.name} onChange={(event) => setBillDraft({ ...billDraft, name: event.target.value })} /></Field>
            <Field label="Monthly £"><input className="input" inputMode="decimal" value={billDraft.amount} onChange={(event) => setBillDraft({ ...billDraft, amount: event.target.value })} /></Field>
            <Field label="Due day"><input className="input" type="number" min={1} max={31} value={billDraft.due} onChange={(event) => setBillDraft({ ...billDraft, due: event.target.value })} /></Field>
            <button className="btn" type="button" onClick={addStarterBill}>Add bill</button>
          </div>
          <div className="muted small starter-hint">These amounts are examples to edit — nothing is paid or posted. Total bills: <strong>{gbp(totalBills)}</strong> a month.</div>
          <div className="starter-actions">
            <button className="btn ghost" type="button" onClick={() => onDraft({ step: 'account', housing: draft.housing, benefits: draft.benefits })}>Back</button>
            <button className="btn primary" type="button" onClick={() => onDraft({ step: 'result', housing: draft.housing, benefits: draft.benefits })}>Next: safe to spend</button>
          </div>
        </div>
      )}

      {step === 'result' && (
        <div className="starter-body">
          <div className="starter-result">
            <div className="starter-result-main">
              <span className="eyebrow">Safe to spend</span>
              {hasAccount ? (
                <>
                  <strong className={`starter-figure ${available < 0 ? 'neg' : 'pos'}`}>{gbp(available)}</strong>
                  <p className="muted" style={{ margin: 0 }}>{horizon}.</p>
                  <p className="small" style={{ margin: '4px 0 0' }}>
                    Cash {gbp(brief.safe.cashPence)} − bills {gbp(brief.safe.billsPence)}{brief.safe.savingsPence > 0 ? ` − savings ${gbp(brief.safe.savingsPence)}` : ''}.
                  </p>
                </>
              ) : (
                <div className="notice warn">Add an account in the previous step to see your safe-to-spend figure.</div>
              )}
            </div>
            <div className="starter-result-side muted small">
              <div><strong>{ds.bills.length}</strong> top bill{ds.bills.length === 1 ? '' : 's'}</div>
              <div><strong>{gbp(totalBills)}</strong> a month</div>
              <div><strong>{ds.accounts.length}</strong> account{ds.accounts.length === 1 ? '' : 's'}</div>
            </div>
          </div>

          <div className="starter-question">
            <h3>What matters now</h3>
            <MoneyBriefList items={brief.items} onOpen={(nextView) => go(nextView)} />
          </div>

          {draft.benefits && (
            <div className="starter-income">
              <h3>Next benefit payment (optional)</h3>
              <p className="muted small">Add one PIP or Universal Credit date so the forecast and safe to spend know when money arrives.</p>
              <div className="inline-form" style={{ borderTop: 0, background: 'transparent', padding: 0 }}>
                <Field label="Payment">
                  <select className="select" value={incomeDraft.scheme} onChange={(event) => setIncomeDraft({ ...incomeDraft, scheme: event.target.value === 'uc' ? 'uc' : 'pip' })}>
                    <option value="pip">PIP</option>
                    <option value="uc">Universal Credit</option>
                  </select>
                </Field>
                <Field label="Date">
                  <input className="input" type="date" min="2026-01-01" max="2028-12-31" value={incomeDraft.date} onChange={(event) => setIncomeDraft({ ...incomeDraft, date: event.target.value })} />
                </Field>
                <Field label="Amount £">
                  <input className="input" inputMode="decimal" value={incomeDraft.amount} onChange={(event) => setIncomeDraft({ ...incomeDraft, amount: event.target.value })} />
                </Field>
                <button className="btn" type="button" onClick={addStarterIncome}>Add payment</button>
              </div>
              {incomeAdded && <div className="notice info" style={{ marginTop: 10 }}>Payment added — the safe-to-spend window and forecast now use it.</div>}
              <p className="muted small" style={{ margin: '8px 0 0' }}>Benefit payment dates can be changed later on the Income page.</p>
            </div>
          )}

          <div className="starter-actions">
            <button className="btn" type="button" onClick={() => onDraft({ step: 'bills', housing: draft.housing, benefits: draft.benefits })}>Back to bills</button>
            <button
              className="btn primary"
              type="button"
              disabled={!hasAccount}
              onClick={() => { onFinish(); go('dashboard'); notify('Setup complete — your budget is ready'); }}
            >
              Open dashboard
            </button>
            <button className="btn ghost" type="button" onClick={() => go('assistant')}>Ask about my money</button>
          </div>
        </div>
      )}
    </Section>
  );
}

/**
 * First-run setup opens the starter wizard. Existing budgets, the demo and the
 * full guided setup choice keep the original onboarding screen.
 */
export function OnboardingView(props: ViewProps) {
  const { ds, userId, workspace } = props;
  const [draft, setDraft] = useState<StarterDraft | null>(() => readStarterDraft(userId));
  const [skipStarter, setSkipStarter] = useState(false);
  const emptyFirstRun = isPristineBudget(ds);
  const wizardActive = !skipStarter && workspace !== 'demo' && (draft !== null || emptyFirstRun);

  if (!wizardActive) return <GuidedSetupView {...props} />;

  const saveDraft = (next: StarterDraft) => {
    writeStarterDraft(userId, next);
    setDraft(next);
  };
  const finishStarter = () => {
    clearStarterDraft(userId);
    setDraft(null);
  };
  const useFullSetup = () => {
    clearStarterDraft(userId);
    setDraft(null);
    setSkipStarter(true);
  };

  return (
    <StarterWizard
      {...props}
      draft={draft ?? DEFAULT_STARTER_DRAFT}
      onDraft={saveDraft}
      onFinish={finishStarter}
      onUseFullSetup={useFullSetup}
    />
  );
}
