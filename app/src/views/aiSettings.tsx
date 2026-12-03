import { useEffect, useState } from 'react';
import type { ViewProps } from '../types';
import { Badge, Field, Section } from '../components';
import { AI_DEFAULT_MODEL, type AiSettings as AiSettingsValue } from '../ai';
import { useAiSettings } from '../aiKeyStore';
import { aiSettingsFromVault, withAiSettings } from '../aiVault';
import { sealVault } from '../vault';

/**
 * Settings → AI. Once a credential vault exists, the key is held in the vault and
 * is only readable while it is unlocked — on the iPhone that means after Face ID.
 * A workspace with no vault keeps the older device-only record.
 */
export function AiSettings({ userId, vault, vaultSession, setVault, setVaultSession, notify }: Pick<ViewProps, 'userId' | 'vault' | 'vaultSession' | 'setVault' | 'setVaultSession' | 'notify'>) {
  const device = useAiSettings(userId);
  const inVault = aiSettingsFromVault(vaultSession);
  // The vault is the only home for the key once it exists: a device copy would
  // let the AI section run without the unlock that protects it.
  const gated = Boolean(vault);
  const stored: AiSettingsValue = gated
    ? inVault ?? { apiKey: '', model: AI_DEFAULT_MODEL }
    : device.settings;
  const locked = gated && !vaultSession;
  const loading = gated ? false : device.loading;
  const [apiKey, setApiKey] = useState(stored.apiKey);
  const [model, setModel] = useState(stored.model);
  const [saved, setSaved] = useState(Boolean(stored.apiKey));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setApiKey(stored.apiKey);
    setModel(stored.model);
    setSaved(Boolean(stored.apiKey));
  }, [stored.apiKey, stored.model, vaultSession]);

  const commit = async (next: AiSettingsValue): Promise<boolean> => {
    if (vaultSession) {
      const secrets = withAiSettings(vaultSession.secrets, next);
      const sealed = await sealVault(vaultSession, secrets);
      setVault(sealed);
      setVaultSession({ ...vaultSession, secrets });
      // A leftover device copy would bypass the vault unlock.
      if (device.settings.apiKey) await device.save({ apiKey: '', model: next.model });
      return true;
    }
    if (gated) return false;
    return device.save(next);
  };

  const saveKey = async () => {
    setBusy(true);
    setError('');
    const ok = await commit({ apiKey, model });
    setBusy(false);
    if (!ok) {
      setError('This browser could not save the key. Allow site data for FinanceHub and try again.');
      return;
    }
    setSaved(Boolean(apiKey.trim()));
    notify(apiKey.trim() ? (gated ? 'AI key saved in the encrypted vault' : 'AI key saved on this device') : 'AI key removed');
  };

  const remove = async () => {
    setBusy(true);
    setError('');
    const ok = await commit({ apiKey: '', model });
    setBusy(false);
    if (!ok) {
      setError('This browser could not remove the key. Allow site data for FinanceHub and try again.');
      return;
    }
    setApiKey('');
    setSaved(false);
    notify('AI key removed');
  };

  return (
    <Section
      title="AI"
      sub="Ask questions about this budget or ask for a change. Requests go from this app to OpenRouter with your own key; nothing is sent anywhere else."
      actions={<Badge tone={saved ? 'green' : 'neutral'}>{saved ? 'Key saved' : 'No key saved'}</Badge>}
    >
      <div style={{ padding: 16 }}>
        <div className="notice info">
          {gated ? (
            <>
              This workspace has a credential vault, so the OpenRouter key is stored <strong>in the vault</strong>: it is
              encrypted with the provider logins and only readable while the vault is unlocked. On the iPhone the vault
              opens with Face ID, so the AI section has a key after that unlock and nothing to send with before it.
              {locked && ' Unlock the vault in Tools → Credential vault to add or change the key.'}
            </>
          ) : (
            <>
              With no credential vault, the key is kept in this device's FinanceHub settings. On Windows the OS encrypts
              it (DPAPI); in the hosted web build it is sealed with a key the browser holds. Create a vault to move it
              behind the vault unlock instead.
            </>
          )}{' '}
          The free default model <code>{AI_DEFAULT_MODEL}</code> lets OpenRouter pick a free model; free models are rate
          limited, and a specific model ID can be entered instead.
        </div>

        <div className="form-grid" style={{ marginTop: 12 }}>
          <Field label="OpenRouter API key" hint="Created at openrouter.ai/keys">
            <input
              className="input"
              type="password"
              autoComplete="off"
              placeholder="sk-or-v1-…"
              value={apiKey}
              disabled={locked}
              onChange={(event) => setApiKey(event.target.value)}
            />
          </Field>
          <Field label="Model" hint="Free by default">
            <input
              className="input"
              placeholder={AI_DEFAULT_MODEL}
              value={model}
              disabled={locked}
              onChange={(event) => setModel(event.target.value)}
            />
          </Field>
        </div>

        <div className="toolbar" style={{ borderBottom: 0, padding: '12px 0 0' }}>
          <button className="btn primary" onClick={() => void saveKey()} disabled={busy || loading || locked}>
            {busy ? 'Saving…' : 'Save AI settings'}
          </button>
          {saved && <button className="btn ghost" onClick={() => void remove()} disabled={busy || loading}>Remove key</button>}
        </div>

        <p className="muted small" style={{ marginTop: 10 }}>
          Open <a href="https://openrouter.ai/keys" target="_blank" rel="noreferrer">openrouter.ai/keys</a> to create a
          key, then open <strong>AI assistant</strong> in Tools to chat about the budget.
        </p>

        {error && <div className="notice danger">{error}</div>}
      </div>
    </Section>
  );
}
