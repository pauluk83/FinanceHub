import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Badge, Section } from '../components';
import type { WorkspaceMode } from '../types';
import {
  APP_LOCK_IDLE_OPTIONS,
  APP_LOCK_MAX_PIN,
  APP_LOCK_MIN_PIN,
  createAppLock,
  lockoutMs,
  normalizeIdleMinutes,
  pinProblem,
  verifyAppLock,
  withIdleMinutes,
  type AppLockConfig,
} from '../appLock';
import { readLockAttempts, saveLockAttempts, type LockAttempts } from '../appLockStore';
import { unlockVault, type EncryptedVault } from '../vault';
import { APP_VERSION } from '../version';
import { WINDOWS_HELLO_IDLE_MINUTES, verifyWindowsHello } from '../windowsHello';

function idleLabel(minutes: number): string {
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}

function LockIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 2a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5Zm0 2.5A2.5 2.5 0 0 1 14.5 7v3h-5V7A2.5 2.5 0 0 1 12 4.5Zm0 9a2 2 0 0 1 1 3.73V19h-2v-1.77A2 2 0 0 1 12 13.5Z"
      />
    </svg>
  );
}

export function AppLockScreen({
  config,
  helloAvailable,
  helloEnabled,
  vault,
  onHelloUnlock,
  onUnlocked,
  onRemoved,
}: {
  config: AppLockConfig | null;
  /** The encrypted vault, used as proof when Windows Hello cannot be used. */
  vault: EncryptedVault | null;
  /** null while the first availability check is still running. */
  helloAvailable: boolean | null;
  helloEnabled: boolean;
  onHelloUnlock: () => Promise<boolean>;
  onUnlocked: () => void;
  onRemoved: () => void;
}) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [attempts, setAttempts] = useState<LockAttempts>(() => ({ failures: 0, blockedUntil: 0 }));

  useEffect(() => {
    let live = true;
    void readLockAttempts().then((saved) => { if (live) setAttempts(saved); });
    return () => { live = false; };
  }, []);
  const [now, setNow] = useState(() => Date.now());
  const [helloBusy, setHelloBusy] = useState(false);
  const [helloError, setHelloError] = useState('');
  const [escapeOpen, setEscapeOpen] = useState(false);
  const [escapePassphrase, setEscapePassphrase] = useState('');
  const [escapeError, setEscapeError] = useState('');
  const [escapeBusy, setEscapeBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const waiting = attempts.blockedUntil - now;
  const counting = waiting > 0;

  useEffect(() => {
    if (!counting) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [counting]);

  useEffect(() => {
    if (!counting) inputRef.current?.focus();
  }, [counting]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    if (Date.now() < attempts.blockedUntil) return;
    const problem = pinProblem(pin);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    const ok = await verifyAppLock(config, pin);
    setBusy(false);
    if (ok) {
      void saveLockAttempts({ failures: 0, blockedUntil: 0 });
      setPin('');
      onUnlocked();
      return;
    }
    const failures = attempts.failures + 1;
    const next = { failures, blockedUntil: Date.now() + lockoutMs(failures) };
    void saveLockAttempts(next);
    setAttempts(next);
    setNow(Date.now());
    setPin('');
    setError(
      next.blockedUntil > Date.now()
        ? `That PIN is not correct. Wait ${Math.ceil(lockoutMs(failures) / 1000)} seconds before trying again.`
        : 'That PIN is not correct.',
    );
  };

  const unlockWithHello = async () => {
    setHelloError('');
    setHelloBusy(true);
    const result = await onHelloUnlock();
    setHelloBusy(false);
    if (result) onUnlocked();
    else setHelloError(config
      ? 'Windows Hello did not confirm it was you. Use your PIN, or try again.'
      : 'Windows Hello did not confirm it was you. Try again, or turn the lock off below.');
  };

  const removeLock = async () => {
    if (!window.confirm(
      'Remove the app lock and open FinanceHub?\n\n'
      + 'The budget and its data are not deleted. The lock is only a screen barrier, '
      + 'so removing it does not change or expose anything that was not already on this device.',
    )) return;
    // With Windows Hello on, removing the lock is itself a way past it, so it
    // needs the same check. When Hello is unavailable the lock can still be
    // removed, or a removed Hello device would strand the workspace.
    if (helloEnabled && helloAvailable === true) {
      setHelloError('');
      setHelloBusy(true);
      const confirmed = await onHelloUnlock();
      setHelloBusy(false);
      if (!confirmed) {
        setHelloError('Windows Hello did not confirm it was you, so the lock stayed on.');
        return;
      }
    }
    void saveLockAttempts({ failures: 0, blockedUntil: 0 });
    onRemoved();
  };

  /**
   * The way out when Hello cannot confirm it is you (a broken camera, a Hello
   * PIN that no longer works). It is not a one-tap bypass: a vault passphrase
   * has to open the vault first, and without a vault it asks for a confirmation.
   */
  const unlockWithoutHello = async () => {
    setEscapeError('');
    if (vault) {
      if (!escapePassphrase) {
        setEscapeError('Enter the credential vault passphrase.');
        return;
      }
      setEscapeBusy(true);
      try {
        await unlockVault(vault, escapePassphrase);
      } catch {
        setEscapeBusy(false);
        setEscapeError('That passphrase did not unlock the vault.');
        return;
      }
      setEscapeBusy(false);
    } else if (!window.confirm('Open FinanceHub and turn the Windows Hello lock off?')) {
      return;
    }
    void saveLockAttempts({ failures: 0, blockedUntil: 0 });
    onRemoved();
  };

  // Windows Hello without a PIN: the Hello check is the whole lock.
  if (!config) {
    return (
      <div className="lock-screen" role="dialog" aria-modal="true" aria-label="FinanceHub is locked">
        <div className="lock-card">
          <div className="lock-mark"><LockIcon /></div>
          <span className="auth-kicker">Windows Hello</span>
          <h1>FinanceHub is locked</h1>
          <p className="lock-sub">Confirm it is you with Windows Hello to open this workspace.</p>
          <div className="lock-form">
            <button
              className="btn primary auth-submit"
              type="button"
              onClick={() => void unlockWithHello()}
              disabled={helloBusy || helloAvailable !== true}
            >
              {helloBusy
                ? 'Waiting for Windows Hello…'
                : helloAvailable === null ? 'Checking Windows Hello…' : 'Unlock with Windows Hello'}
            </button>
            {helloError && <div className="auth-alert auth-error" role="alert">{helloError}</div>}
            {helloAvailable === true && !escapeOpen && (
              <button type="button" className="auth-link lock-link" onClick={() => setEscapeOpen(true)}>
                Can't use Windows Hello?
              </button>
            )}
            {helloAvailable === true && escapeOpen && (
              <>
                {vault && (
                  <label className="auth-field">
                    <span>Vault passphrase</span>
                    <input
                      className="auth-input"
                      type="password"
                      autoComplete="off"
                      value={escapePassphrase}
                      onChange={(event) => setEscapePassphrase(event.target.value)}
                      onKeyDown={(event) => { if (event.key === 'Enter') void unlockWithoutHello(); }}
                      disabled={escapeBusy}
                    />
                  </label>
                )}
                <button className="btn" type="button" onClick={() => void unlockWithoutHello()} disabled={escapeBusy}>
                  {escapeBusy ? 'Checking…' : 'Open and turn the lock off'}
                </button>
                {escapeError && <div className="auth-alert auth-error" role="alert">{escapeError}</div>}
                <button
                  type="button"
                  className="auth-link lock-link"
                  onClick={() => { setEscapeOpen(false); setEscapeError(''); }}
                >
                  Back to Windows Hello
                </button>
              </>
            )}
            {helloAvailable === false && (
              <>
                <div className="auth-alert auth-notice" role="status">
                  Windows Hello is not available on this device. Turn the lock off to open the workspace.
                </div>
                <button type="button" className="auth-link lock-link" onClick={() => void removeLock()}>
                  Turn off the Windows Hello lock
                </button>
              </>
            )}
          </div>
          <p className="lock-foot">
            Locks after {idleLabel(WINDOWS_HELLO_IDLE_MINUTES)} idle · v{APP_VERSION}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="lock-screen" role="dialog" aria-modal="true" aria-label="FinanceHub is locked">
      <div className="lock-card">
        <div className="lock-mark"><LockIcon /></div>
        <span className="auth-kicker">Device lock</span>
        <h1>FinanceHub is locked</h1>
        <p className="lock-sub">
          {forgot
            ? 'A PIN cannot be recovered or reset from here.'
            : 'Enter the PIN set for this device to open the local workspace.'}
        </p>

        {helloEnabled && helloAvailable === true && !forgot && (
          <div className="lock-form lock-hello">
            <button
              className="btn primary auth-submit"
              type="button"
              onClick={() => void unlockWithHello()}
              disabled={helloBusy || busy || counting}
            >
              {helloBusy ? 'Waiting for Windows Hello…' : 'Unlock with Windows Hello'}
            </button>
            {helloError && <div className="auth-alert auth-error" role="alert">{helloError}</div>}
            <div className="lock-divider"><span>or use your PIN</span></div>
          </div>
        )}

        {!forgot ? (
          <form className="lock-form" onSubmit={(event) => void submit(event)} noValidate>
            <label className="auth-field">
              <span>PIN</span>
              <input
                ref={inputRef}
                className="auth-input lock-pin"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                pattern="[0-9]*"
                maxLength={APP_LOCK_MAX_PIN}
                value={pin}
                onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, APP_LOCK_MAX_PIN))}
                disabled={busy || counting}
                autoFocus
                aria-describedby="lock-status"
              />
            </label>
            {error && <div className="auth-alert auth-error" role="alert" id="lock-status">{error}</div>}
            {counting && (
              <div className="auth-alert auth-notice" role="status" id="lock-status">
                Too many attempts. Try again in {Math.ceil(waiting / 1000)} seconds.
              </div>
            )}
            <button className="btn primary auth-submit" type="submit" disabled={busy || counting}>
              {busy ? 'Checking…' : 'Unlock'}
            </button>
            <button type="button" className="auth-link lock-link" onClick={() => { setForgot(true); setError(''); }}>
              Forgotten PIN?
            </button>
          </form>
        ) : (
          <div className="lock-forgot">
            <div className="auth-alert auth-notice" role="status">
              <strong>There is no PIN reset or recovery key.</strong>
              <span>
                {' '}The PIN is stored only as a slow hash on this device, so nobody — including FinanceHub —
                can recover it. The budget itself is not encrypted by this lock, so removing the lock opens
                the workspace without changing or deleting any data.
              </span>
            </div>
            <button className="btn primary auth-submit" type="button" onClick={() => void removeLock()}>
              {helloBusy ? 'Checking Windows Hello…' : 'Remove the app lock and open'}
            </button>
            <button className="btn ghost auth-submit" type="button" onClick={() => setForgot(false)}>
              Back to PIN entry
            </button>
          </div>
        )}

        <p className="lock-foot">
          Auto-locks after {idleLabel(normalizeIdleMinutes(config.idleMinutes))} idle · v{APP_VERSION}
        </p>
      </div>
    </div>
  );
}

export function AppLockSection({
  config,
  onChange,
  workspace,
  notify,
}: {
  config: AppLockConfig | null;
  onChange: (config: AppLockConfig | null) => void;
  workspace: WorkspaceMode;
  notify: (message: string) => void;
}) {
  const [pin, setPin] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [newConfirmation, setNewConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [changing, setChanging] = useState(false);

  if (workspace !== 'local') {
    return (
      <Section
        title="App lock"
        sub="The PIN lock is for device-only workspaces."
      >
        <div style={{ padding: 16 }} className="muted small">
          {workspace === 'demo'
            ? 'The sample workspace holds no personal data, so it cannot be locked.'
            : 'This workspace is protected by your FinanceHub sign-in. The device PIN lock is available when you switch to the local-only workspace.'}
        </div>
      </Section>
    );
  }

  const enable = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    const problem = pinProblem(pin);
    if (problem) { setError(problem); return; }
    if (pin !== confirmation) { setError('The two PINs do not match.'); return; }
    setBusy(true);
    try {
      const created = await createAppLock(pin);
      onChange(created);
      setPin('');
      setConfirmation('');
      notify(`App lock on — FinanceHub locks after ${created.idleMinutes} minutes idle`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The app lock could not be created.');
    } finally {
      setBusy(false);
    }
  };

  const changePin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!config) return;
    setError('');
    const problem = pinProblem(newPin);
    if (problem) { setError(problem); return; }
    if (newPin !== newConfirmation) { setError('The two new PINs do not match.'); return; }
    if (pinProblem(currentPin)) { setError('Enter your current PIN.'); return; }
    setBusy(true);
    try {
      if (!(await verifyAppLock(config, currentPin))) {
        setError('That current PIN is not correct.');
        return;
      }
      const rotated = await createAppLock(newPin, config.idleMinutes);
      onChange(rotated);
      setCurrentPin('');
      setNewPin('');
      setNewConfirmation('');
      setChanging(false);
      notify('PIN changed — the old PIN no longer unlocks this device');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The PIN could not be changed.');
    } finally {
      setBusy(false);
    }
  };

  const remove = () => {
    if (!config) return;
    if (!window.confirm('Turn off the app lock? The budget and every record stay untouched.')) return;
    onChange(null);
    notify('App lock off');
  };

  return (
    <Section
      title="App lock"
      sub="A device-only PIN that hides this workspace when you step away. It is not encryption."
      actions={config ? <Badge tone="green">On</Badge> : <Badge tone="amber">Off</Badge>}
    >
      <div style={{ padding: 16, display: 'grid', gap: 14 }}>
        <p className="muted small" style={{ margin: 0 }}>
          The PIN is stored on this device as a PBKDF2-SHA-256 hash and is never sent to the cloud.
          It stops someone using your unlocked Windows session from reading the budget, but it does not
          encrypt the stored data, and it cannot be recovered if forgotten. Your credential-vault
          passphrase is separate and is not affected.
        </p>

        {!config ? (
          <form className="inline-form" onSubmit={(event) => void enable(event)}>
            <label className="field">
              <span>PIN ({APP_LOCK_MIN_PIN}–{APP_LOCK_MAX_PIN} digits)</span>
              <input
                className="input"
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                maxLength={APP_LOCK_MAX_PIN}
                value={pin}
                onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, APP_LOCK_MAX_PIN))}
              />
            </label>
            <label className="field">
              <span>Confirm PIN</span>
              <input
                className="input"
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                maxLength={APP_LOCK_MAX_PIN}
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value.replace(/\D/g, '').slice(0, APP_LOCK_MAX_PIN))}
              />
            </label>
            <button className="btn primary" type="submit" disabled={busy}>
              {busy ? 'Setting up…' : 'Turn on app lock'}
            </button>
          </form>
        ) : (
          <>
            <div className="inline-form">
              <label className="field">
                <span>Auto-lock after</span>
                <select
                  className="select"
                  value={normalizeIdleMinutes(config.idleMinutes)}
                  onChange={(event) => {
                    const minutes = Number(event.target.value);
                    onChange(withIdleMinutes(config, minutes));
                    notify(`App lock now waits ${minutes} minute${minutes === 1 ? '' : 's'} of inactivity`);
                  }}
                >
                  {APP_LOCK_IDLE_OPTIONS.map((minutes) => (
                    <option value={minutes} key={minutes}>{idleLabel(minutes)} idle</option>
                  ))}
                </select>
              </label>
              <button className="btn ghost" type="button" onClick={() => setChanging((open) => !open)}>
                {changing ? 'Cancel PIN change' : 'Change PIN'}
              </button>
              <button className="btn ghost" type="button" onClick={remove}>Turn off app lock</button>
            </div>

            {changing && (
              <form className="inline-form" onSubmit={(event) => void changePin(event)}>
                <label className="field">
                  <span>Current PIN</span>
                  <input
                    className="input"
                    type="password"
                    inputMode="numeric"
                    maxLength={APP_LOCK_MAX_PIN}
                    value={currentPin}
                    onChange={(event) => setCurrentPin(event.target.value.replace(/\D/g, '').slice(0, APP_LOCK_MAX_PIN))}
                  />
                </label>
                <label className="field">
                  <span>New PIN</span>
                  <input
                    className="input"
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    maxLength={APP_LOCK_MAX_PIN}
                    value={newPin}
                    onChange={(event) => setNewPin(event.target.value.replace(/\D/g, '').slice(0, APP_LOCK_MAX_PIN))}
                  />
                </label>
                <label className="field">
                  <span>Confirm new PIN</span>
                  <input
                    className="input"
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    maxLength={APP_LOCK_MAX_PIN}
                    value={newConfirmation}
                    onChange={(event) => setNewConfirmation(event.target.value.replace(/\D/g, '').slice(0, APP_LOCK_MAX_PIN))}
                  />
                </label>
                <button className="btn primary" type="submit" disabled={busy}>
                  {busy ? 'Saving…' : 'Save new PIN'}
                </button>
              </form>
            )}
          </>
        )}

        {error && <div className="auth-alert auth-error" role="alert">{error}</div>}
        {config && (
          <p className="muted small" style={{ margin: 0 }}>
            The lock is on for this workspace. It starts locked whenever FinanceHub opens, and the
            top bar has a <strong>Lock</strong> button. Provider credentials unlocked in the vault are
            sealed again when the app locks; on the iPhone the Face ID lock covers the whole
            app instead and leaves the vault open.
          </p>
        )}
      </div>
    </Section>
  );
}

export function WindowsHelloSection({
  hello,
  vaultUnlocked,
  notify,
}: {
  hello?: { available: boolean; enabled: boolean; setEnabled: (enabled: boolean) => void };
  vaultUnlocked: boolean;
  notify: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!hello) return null;

  const toggle = async () => {
    setError('');
    if (hello.enabled) {
      hello.setEnabled(false);
      notify('Windows Hello off — the saved vault passphrase was forgotten');
      return;
    }
    setBusy(true);
    const result = await verifyWindowsHello('Turn on Windows Hello unlock for FinanceHub');
    setBusy(false);
    if (!result.verified) {
      setError(result.message ?? 'Windows Hello did not verify you, so nothing changed.');
      return;
    }
    hello.setEnabled(true);
    notify('Windows Hello on — it unlocks this app and the saved vault passphrase');
  };

  return (
    <Section
      title="Windows Hello"
      sub="Unlock FinanceHub, and the credential vault, with your face, fingerprint or Hello PIN"
      actions={(
        <Badge tone={hello.enabled ? 'green' : hello.available ? 'amber' : 'neutral'}>
          {hello.enabled ? 'On' : hello.available ? 'Off' : 'Not available'}
        </Badge>
      )}
    >
      <div style={{ padding: 16, display: 'grid', gap: 12 }}>
        <p className="muted small" style={{ margin: 0 }}>
          {hello.available
            ? 'Windows Hello can open this app and the credential vault. While it is on, the vault passphrase is kept in the Windows-protected store and released only for two minutes after a successful Hello check. Turning it off forgets that copy.'
            : 'Windows Hello is not set up for this Windows account. Set it up in Windows Settings, then reopen FinanceHub.'}
        </p>
        {hello.enabled && (
          <p className="muted small" style={{ margin: 0 }}>
            {vaultUnlocked
              ? 'Lock and unlock the vault with its passphrase once more so Windows Hello can reopen it next time.'
              : 'The vault opens with Windows Hello after it has been unlocked once with its passphrase while this is on.'}
          </p>
        )}
        {error && <div className="auth-alert auth-error" role="alert">{error}</div>}
        <div>
          <button className="btn" type="button" disabled={!hello.available || busy} onClick={() => void toggle()}>
            {busy ? 'Checking…' : hello.enabled ? 'Turn off Windows Hello' : 'Turn on Windows Hello'}
          </button>
        </div>
      </div>
    </Section>
  );
}

