import { useEffect, useState } from 'react';
import { Badge, Field, Section } from '../components';
import {
  forgetNativeVaultPassphrase,
  lockLabel,
  lockNativeShell,
  readNativeLockStatus,
  setNativeIdleMinutes,
  setNativeLockEnabled,
  type NativeShellStatus,
} from '../nativeShell';

const IDLE_OPTIONS = [1, 5, 15, 30] as const;

/**
 * Settings → App lock on the iPhone. This is the shell's own lock, not the
 * web PIN: it covers the whole app — the budget, the credential vault and the
 * AI section — and it works in an account workspace, where the PIN is not
 * offered.
 */
export function NativeLockSection({ notify }: { notify: (message: string) => void }) {
  const [status, setStatus] = useState<NativeShellStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    void readNativeLockStatus().then((next) => {
      if (live) setStatus(next);
    });
    return () => { live = false; };
  }, []);

  if (!status) return null;

  const name = lockLabel(status.biometry);

  const toggle = async () => {
    setBusy(true);
    setError('');
    const next = await setNativeLockEnabled(!status.enabled);
    setBusy(false);
    if (!next) {
      setError('The app lock could not be changed. Give this iPhone a passcode first.');
      return;
    }
    setStatus(next);
    notify(next.enabled ? `App lock on — ${name} opens FinanceHub` : 'App lock off');
  };

  const changeIdle = async (minutes: number) => {
    const applied = await setNativeIdleMinutes(minutes);
    if (applied === null) {
      setError('The auto-lock time could not be saved.');
      return;
    }
    setStatus({ ...status, idleMinutes: applied });
    notify(`App lock now waits ${applied} minute${applied === 1 ? '' : 's'} of inactivity`);
  };

  const forget = async () => {
    await forgetNativeVaultPassphrase();
    const next = await readNativeLockStatus();
    if (next) setStatus(next);
    notify('Saved vault passphrase removed from the iPhone Keychain');
  };

  return (
    <Section
      title={`${name} lock`}
      sub="The iPhone app opens only after Face ID, Touch ID or the device passcode."
      actions={status.enabled ? <Badge tone="green">On</Badge> : <Badge tone="amber">Off</Badge>}
    >
      <div style={{ padding: 16, display: 'grid', gap: 14 }}>
        <p className="muted small" style={{ margin: 0 }}>
          This lock covers the whole app on this iPhone, including the AI section. It locks when the app
          goes to the background and after the idle time below. The device passcode is the fallback when
          Face ID is unavailable or does not recognise you.
        </p>

        {status.biometry === 'none' && (
          <div className="notice warn">
            This iPhone has no passcode set, so it cannot lock FinanceHub. Set an iPhone passcode, then
            turn the lock on here.
          </div>
        )}

        <div className="inline-form">
          <button className="btn primary" type="button" onClick={() => void toggle()} disabled={busy || status.biometry === 'none'}>
            {busy ? 'Saving…' : status.enabled ? 'Turn off app lock' : 'Turn on app lock'}
          </button>
          <Field label="Auto-lock after">
            <select
              className="select"
              value={status.idleMinutes}
              disabled={!status.enabled}
              onChange={(event) => void changeIdle(Number(event.target.value))}
            >
              {IDLE_OPTIONS.map((minutes) => (
                <option value={minutes} key={minutes}>
                  {minutes} minute{minutes === 1 ? '' : 's'} idle
                </option>
              ))}
            </select>
          </Field>
          <button className="btn ghost" type="button" onClick={() => void lockNativeShell()} disabled={!status.enabled}>
            Lock now
          </button>
        </div>

        <div style={{ borderTop: '1px solid rgba(127,127,127,0.25)', paddingTop: 14, display: 'grid', gap: 8 }}>
          <div>
            <strong>Credential vault</strong>
            <div className="muted small">
              Once opened, the vault stays unlocked while the app is running: this Face ID lock covers
              the screen, so returning to the app does not ask for the vault passphrase again.
            </div>
            <div className="muted small" style={{ marginTop: 6 }}>
              {status.passphraseStored
                ? `The vault passphrase is stored in this iPhone's Keychain behind ${name}, so opening the app also opens the vault. It never reaches the budget, a backup or cloud sync.`
                : `The vault passphrase is not stored yet. Unlock the vault once on this iPhone and it will be kept in the Keychain behind ${name}, so the next unlock opens the vault too.`}
            </div>
          </div>
          {status.passphraseStored && (
            <div>
              <button className="btn ghost" type="button" onClick={() => void forget()}>
                Forget the saved vault passphrase
              </button>
            </div>
          )}
        </div>

        {error && <div className="auth-alert auth-error" role="alert">{error}</div>}
      </div>
    </Section>
  );
}
