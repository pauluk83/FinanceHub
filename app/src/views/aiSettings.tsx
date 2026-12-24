import { useEffect, useState } from 'react';
import type { ViewProps } from '../types';
import { Badge, Section } from '../components';
import {
  aiStatus,
  aiWorkspace,
  clearFinanceHubAgent,
  type AiServiceStatus,
} from '../aiClient';

/**
 * Settings → AI. FinanceHub has its own agent hosted on camelRun; there is no
 * key to paste here. The tenant key lives in the Cloudflare Pages secret and the
 * app only calls its own /api/ai routes.
 */
export function AiSettings({ userId, workspace, go, notify }: Pick<ViewProps, 'userId' | 'workspace' | 'go' | 'notify'>) {
  const [status, setStatus] = useState<AiServiceStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    setLoading(true);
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
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, [userId, workspace]);

  const check = async () => {
    setChecking(true);
    setError('');
    try {
      const next = await aiStatus(true, await aiWorkspace(userId, workspace));
      setStatus(next);
      if (next.signInRequired) {
        notify('Sign in to check the FinanceHub agent');
        return;
      }
      notify('FinanceHub agent is reachable on camelRun');
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : 'The FinanceHub agent could not be reached.';
      setError(message);
      notify('FinanceHub agent check failed');
    } finally {
      setChecking(false);
    }
  };

  const clear = async () => {
    if (!confirm('Clear this workspace’s conversation? The agent history kept on camelRun is deleted.')) return;
    setClearing(true);
    setError('');
    try {
      await clearFinanceHubAgent(await aiWorkspace(userId, workspace));
      notify('Conversation cleared');
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : 'The conversation could not be cleared.';
      setError(message);
      notify('The conversation could not be cleared');
    } finally {
      setClearing(false);
    }
  };

  const ready = status?.ready === true;
  const badge = loading ? 'Checking…' : ready ? (status?.live ? 'Connected' : 'Ready') : 'Not set up';

  return (
    <Section
      title="AI"
      sub="The FinanceHub assistant is hosted on camelRun. There is no API key to paste here."
      actions={<Badge tone={ready ? 'green' : loading ? 'neutral' : 'amber'}>{badge}</Badge>}
    >
      <div style={{ padding: 16, display: 'grid', gap: 12 }}>
        <div className="notice info">
          The agent runs on <strong>camelRun</strong>, not in this app. Each question sends your budget snapshot — the
          whole budget (accounts, bills, transactions, holidays, income, savings, debts, assets, settings and the rest) —
          and your message through this site’s own secure function to camelRun. The conversation is kept in a private
          agent per workspace on camelRun and is never written to the budget, a backup or sync. Opening the assistant also
          sends the budget snapshot and local money brief once for a short written summary; that call is stateless and is
          not kept as a conversation. <strong>Clear conversation</strong>{' '}
          deletes that workspace’s chat history on camelRun.
        </div>

        <div className="form-grid">
          <div>
            <div className="muted small">Hosted agent</div>
            <strong>{status?.agent ?? 'FinanceHub budget assistant'}</strong>
            <div className="muted small">{status?.definition ?? 'financehub-budget-assistant'}</div>
          </div>
          <div>
            <div className="muted small">Service</div>
            <strong>{status?.provider ?? 'camelRun'}</strong>
            <div className="muted small">Model: {status?.model ?? 'camelrun/default'}</div>
          </div>
        </div>

        {!loading && !ready && (
          <div className="notice warn">
            {status?.signInRequired ? (
              'Sign in with your FinanceHub account to use the hosted assistant.'
            ) : (
              <>
                The hosted agent is not set up on this site yet. Add the camelRun tenant key as the Cloudflare Pages secret{' '}
                <code>CAMELRUN_API_KEY</code>, then run <code>npm run ai:setup</code> once and check again.
              </>
            )}
          </div>
        )}

        <div className="toolbar" style={{ borderBottom: 0, padding: 0 }}>
          <button className="btn primary" onClick={() => go('assistant')} disabled={!ready}>
            Open AI assistant
          </button>
          <button className="btn" onClick={() => void check()} disabled={checking || loading || !ready}>
            {checking ? 'Checking…' : 'Check connection'}
          </button>
          <button className="btn ghost" onClick={() => void clear()} disabled={clearing || loading || !ready}>
            {clearing ? 'Clearing…' : 'Clear conversation'}
          </button>
        </div>

        {error && <div className="notice danger">{error}</div>}

        <p className="muted small" style={{ margin: 0 }}>
          Import also uses this agent for <strong>Guess with AI</strong>: merchant names, amounts and the account list go
          to camelRun for a one-off answer and are not kept as a conversation.
        </p>
      </div>
    </Section>
  );
}
