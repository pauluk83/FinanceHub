import { useEffect, useMemo, useState } from 'react';
import type { ViewProps } from '../types';
import { Badge, Empty, Section } from '../components';
import { gbp, todayIso } from '../format';
import {
  applyAiAction,
  budgetSnapshot,
  describeAiAction,
  type AiAction,
} from '../ai';
import {
  aiStatus,
  aiWorkspace,
  askFinanceHubAgent,
  askFinanceHubBrief,
  clearFinanceHubAgent,
  type AiServiceStatus,
} from '../aiClient';
import { takePlanQuestion } from '../planQuestion';
import { buildMoneyBrief, type MoneyBrief } from '../../../core/moneyBrief';
import type { Dataset } from '../../../core/engine';
import { MoneyBriefList } from '../moneyBriefView';
import { readPersistedValue, writePersistedValue } from '../store';

type ChatEntry = {
  role: 'user' | 'assistant';
  content: string;
  actions?: AiAction[];
  applied?: boolean[];
};

const BRIEF_CACHE_PREFIX = 'financehub.ai.brief.v1:';
const BRIEF_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

interface CachedBrief {
  signature: string;
  text: string;
  at: number;
}

async function readCachedBrief(workspace: string): Promise<CachedBrief | null> {
  try {
    const raw = await readPersistedValue(`${BRIEF_CACHE_PREFIX}${workspace}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedBrief>;
    if (typeof parsed.signature !== 'string' || typeof parsed.text !== 'string' || typeof parsed.at !== 'number') return null;
    return { signature: parsed.signature, text: parsed.text, at: parsed.at };
  } catch {
    return null;
  }
}

async function writeCachedBrief(workspace: string, entry: CachedBrief): Promise<void> {
  try {
    await writePersistedValue(`${BRIEF_CACHE_PREFIX}${workspace}`, JSON.stringify(entry));
  } catch {
    /* a blocked store still shows the brief on this screen */
  }
}

function moneyBriefSignature(ds: Dataset, brief: MoneyBrief): string {
  return JSON.stringify({
    today: todayIso(),
    asOf: ds.settings.asOfDate,
    accounts: ds.accounts.length,
    bills: ds.bills.length,
    transactions: ds.transactions.length,
    income: [(ds.incomeSchedules?.pip ?? []).length, (ds.incomeSchedules?.uc ?? []).length],
    caps: ds.spendingCaps ?? null,
    items: brief.items.map((item) => [item.id, item.title, item.detail]),
  });
}

function actionSummary(action: AiAction): string {
  if (action.type === 'add_bill') {
    return `Add bill “${action.name}” — ${gbp(action.amountPence)}, due day ${action.dueDay}${action.account ? `, paid from ${action.account}` : ''}`;
  }
  if (action.type === 'update_bill') {
    const parts = [
      action.amountPence !== undefined ? `amount ${gbp(action.amountPence)}` : '',
      action.dueDay !== undefined ? `due day ${action.dueDay}` : '',
      action.account ? `paid from ${action.account}` : '',
      action.active !== undefined ? (action.active ? 'active' : 'inactive') : '',
    ].filter(Boolean);
    return `Update bill “${action.name}” — ${parts.join(', ')}`;
  }
  return `Add ${action.kind.toLowerCase()} “${action.description}” — ${gbp(action.amountPence)} on ${action.date} from ${action.account}`;
}

function MoneyBriefPanel({
  brief, aiBrief, loading, note, onOpen, canAsk, busy, onAsk,
}: {
  brief: MoneyBrief;
  aiBrief: string;
  loading: boolean;
  note: string;
  onOpen: (view: string) => void;
  canAsk: boolean;
  busy: boolean;
  onAsk: (text: string) => void;
}) {
  const status = aiBrief
    ? 'The FinanceHub agent wrote the summary below from your budget.'
    : loading
      ? 'The FinanceHub agent is writing a short summary…'
      : 'Built from your budget before you ask.';
  return (
    <div className="assistant-brief" aria-label="Money brief">
      <div className="assistant-brief-head">
        <div>
          <span className="eyebrow">Proactive money brief</span>
          <h3>Your money at a glance</h3>
          <p className="muted small">{status}</p>
        </div>
        {aiBrief && <Badge tone="blue">Written by the agent</Badge>}
      </div>
      {aiBrief
        ? <div className="brief-ai" role="status">{aiBrief}</div>
        : loading
          ? <div className="brief-ai muted" role="status">Checking your figures and writing a short summary…</div>
          : null}
      {note && <div className="muted small">{note}</div>}
      <MoneyBriefList items={brief.items} limit={4} onOpen={onOpen} />
      {canAsk && brief.questions.length > 0 && (
        <div className="brief-questions" role="group" aria-label="Suggested questions">
          <span className="muted small">Suggested questions</span>
          <div className="brief-chips">
            {brief.questions.map((text) => (
              <button key={text} type="button" className="brief-chip" disabled={busy} onClick={() => onAsk(text)}>
                {text}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function AssistantView({ ds, engine, year, month, update, notify, userId, workspace, go }: ViewProps) {
  const [messages, setMessages] = useState<ChatEntry[]>([]);
  // The Savings plan hands one question over on open; reading it clears it.
  const [question, setQuestion] = useState(() => takePlanQuestion());
  const [busy, setBusy] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<AiServiceStatus | null>(null);
  const [checking, setChecking] = useState(true);
  const [aiBrief, setAiBrief] = useState('');
  const [briefLoading, setBriefLoading] = useState(false);
  const [briefNote, setBriefNote] = useState('');

  const brief = useMemo(() => {
    try {
      return buildMoneyBrief(ds, engine, todayIso());
    } catch {
      // A minimal render without an engine still reaches the status check.
      return null;
    }
  }, [ds, engine]);
  const signature = useMemo(() => (brief ? moneyBriefSignature(ds, brief) : ''), [ds, brief]);

  useEffect(() => {
    let live = true;
    setChecking(true);
    void (async () => {
      try {
        const next = await aiStatus(false, await aiWorkspace(userId, workspace));
        if (!live) return;
        setStatus(next);
        setError('');
      } catch (failure) {
        if (!live) return;
        setStatus({ ready: false });
        setError(failure instanceof Error ? failure.message : 'The FinanceHub agent could not be reached.');
      } finally {
        if (live) setChecking(false);
      }
    })();
    return () => { live = false; };
  }, [userId, workspace]);

  const ready = status?.ready === true;

  // Once the hosted agent is ready, ask it for a short written brief. The local
  // brief is already on screen; a failure leaves it there with a quiet note.
  useEffect(() => {
    if (!ready || !brief) {
      setBriefLoading(false);
      setAiBrief('');
      setBriefNote('');
      return;
    }
    let live = true;
    setAiBrief('');
    setBriefLoading(false);
    setBriefNote('');
    void (async () => {
      try {
        const workspaceId = await aiWorkspace(userId, workspace);
        if (!live) return;
        const cached = await readCachedBrief(workspaceId);
        if (!live) return;
        if (cached && cached.signature === signature && Date.now() - cached.at < BRIEF_CACHE_TTL_MS) {
          setAiBrief(cached.text);
          return;
        }
        setBriefLoading(true);
        try {
          const text = await askFinanceHubBrief({
            workspace: workspaceId,
            snapshot: budgetSnapshot(ds, engine, year, month),
            localBrief: brief,
          });
          if (!live) return;
          setAiBrief(text);
          void writeCachedBrief(workspaceId, { signature, text, at: Date.now() });
        } catch {
          if (live) setBriefNote('The live agent summary is not available right now. These points still come from your budget.');
        } finally {
          if (live) setBriefLoading(false);
        }
      } catch {
        if (live) setBriefLoading(false);
      }
    })();
    return () => { live = false; };
  }, [ready, userId, workspace, signature, ds, engine, year, month, brief]);

  const send = async (override?: string) => {
    const text = (override ?? question).trim();
    if (!text || busy) return;
    setBusy(true);
    setError('');
    if (override === undefined) setQuestion('');
    setMessages((current) => [...current, { role: 'user', content: text }]);
    try {
      const reply = await askFinanceHubAgent({
        workspace: await aiWorkspace(userId, workspace),
        question: text,
        snapshot: budgetSnapshot(ds, engine, year, month),
      });
      setMessages((current) => [...current, {
        role: 'assistant',
        content: reply.reply,
        actions: reply.actions,
        applied: reply.actions.map(() => false),
      }]);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The assistant could not answer.');
    } finally {
      setBusy(false);
    }
  };

  const apply = (messageIndex: number, actionIndex: number) => {
    const action = messages[messageIndex]?.actions?.[actionIndex];
    if (!action || messages[messageIndex].applied?.[actionIndex]) return;
    if (action.type === 'add_bill' && ds.bills.some((bill) => bill.name.toLowerCase() === action.name.toLowerCase())) {
      notify('A bill with that name already exists');
      return;
    }
    if (action.type === 'update_bill' && !ds.bills.some((bill) => bill.name.toLowerCase() === action.name.toLowerCase())) {
      notify(`No bill called “${action.name}”`);
      return;
    }
    update((dataset) => { applyAiAction(dataset, action, ds.settings.asOfDate); });
    setMessages((current) => current.map((entry, index) => index === messageIndex
      ? { ...entry, applied: (entry.applied ?? []).map((done, position) => position === actionIndex ? true : done) }
      : entry));
    notify(`${describeAiAction(action)} applied — review it in ${action.type === 'add_transaction' ? 'Transactions' : 'Bills'}`);
  };

  const clearChat = async () => {
    if (busy || clearing) return;
    if (!confirm('Clear this conversation? The FinanceHub agent will forget it on camelRun.')) return;
    setClearing(true);
    setError('');
    try {
      await clearFinanceHubAgent(await aiWorkspace(userId, workspace));
      setMessages([]);
      notify('Conversation cleared — the agent history on camelRun was deleted');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The conversation could not be cleared.');
    } finally {
      setClearing(false);
    }
  };

  const actions = (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {ready && (
        <button className="btn ghost sm" onClick={() => void clearChat()} disabled={busy || clearing}>
          {clearing ? 'Clearing…' : 'Clear chat'}
        </button>
      )}
      {!checking && !ready && <button className="btn sm" onClick={() => go('settings')}>Open Settings</button>}
    </div>
  );

  if (checking) {
    return (
      <Section title="AI assistant" sub="The FinanceHub agent is hosted on camelRun." actions={actions}>
        <Empty>Checking the FinanceHub agent…</Empty>
      </Section>
    );
  }

  if (!ready) {
    return (
      <Section title="AI assistant" sub="The FinanceHub agent is hosted on camelRun." actions={actions}>
        <div style={{ padding: 16, borderBottom: '1px solid var(--line)' }}>
          <div className="muted small">
            {status?.signInRequired
              ? 'Sign in with your FinanceHub account to use the hosted assistant.'
              : 'The hosted FinanceHub agent is not switched on for this site yet.'}
          </div>
          {error && <div className="notice danger" style={{ marginTop: 10 }}>{error}</div>}
          {question && <div className="notice info" style={{ marginTop: 10 }}>Your plan question is ready: “{question}”</div>}
        </div>
        {brief && (
          <MoneyBriefPanel
            brief={brief}
            aiBrief=""
            loading={false}
            note="Your local money brief still works without the hosted agent."
            onOpen={go}
            canAsk={false}
            busy={busy}
            onAsk={() => {}}
          />
        )}
      </Section>
    );
  }

  return (
    <Section
      title="AI assistant"
      sub={`Answers use the budget as it stands at ${ds.settings.asOfDate}. The agent runs on camelRun; a proposed bill or transaction is only saved when you press Apply.`}
      actions={<div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}><Badge tone="green">Hosted on camelRun</Badge>{actions}</div>}
    >
      {brief && (
        <MoneyBriefPanel
          brief={brief}
          aiBrief={aiBrief}
          loading={briefLoading}
          note={briefNote}
          onOpen={go}
          canAsk
          busy={busy}
          onAsk={(text) => void send(text)}
        />
      )}

      <div style={{ padding: 16, borderBottom: '1px solid var(--line)' }}>
        {messages.length === 0 && (
          <div className="muted small">
            The money brief above comes from your budget. Ask your own question, or choose a suggestion to go deeper,
            for example “How much is left in Current?” or “Add a water bill of £34.50 due on the 12th”. The FinanceHub
            agent remembers earlier questions in this workspace on camelRun; use Clear chat to delete that history and
            start a new thread.
          </div>
        )}
        {messages.map((entry, messageIndex) => (
          <div key={messageIndex} style={{ margin: '12px 0' }}>
            <div className="muted small" style={{ marginBottom: 4 }}>{entry.role === 'user' ? 'You' : 'Assistant'}</div>
            <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>{entry.content}</div>
            {entry.actions && entry.actions.length > 0 && (
              <div style={{ marginTop: 8 }}>
                {entry.actions.map((action, actionIndex) => {
                  const done = entry.applied?.[actionIndex];
                  return (
                    <div key={actionIndex} className="notice info" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span style={{ flex: 1, minWidth: 200 }}>{actionSummary(action)}</span>
                      <button className="btn primary sm" disabled={done} onClick={() => apply(messageIndex, actionIndex)}>
                        {done ? 'Applied' : 'Apply'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ))}
        {busy && <div className="muted small">Thinking…</div>}
        {error && <div className="notice danger" style={{ marginTop: 10 }}>{error}</div>}
      </div>

      <form
        className="inline-form"
        onSubmit={(event) => { event.preventDefault(); void send(); }}
      >
        <label style={{ flex: 1, minWidth: 220 }}>
          <span className="muted small">Question or change</span>
          <input
            className="input"
            placeholder="Ask about the budget…"
            aria-label="Ask the assistant"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
          />
        </label>
        <button className="btn primary" type="submit" disabled={busy || !question.trim()}>{busy ? 'Sending…' : 'Send'}</button>
      </form>
    </Section>
  );
}
