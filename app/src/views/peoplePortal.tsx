import { useEffect, useState, type FormEvent } from 'react';
import type { Dataset } from '../../../core/engine';
import { Badge, Empty, Field, Section, Table } from '../components';
import { BrandMark } from '../brandMark';
import { dateTimeUk, dateUk, gbp } from '../format';
import {
  addCloudPortalFeedback,
  addPortalFeedback,
  authenticateCloudPersonPortal,
  authenticatePersonPortal,
  clearPortalSession,
  cloudPortalsConfigured,
  createPersonPortal,
  deleteCloudFeedback,
  deleteCloudPortal,
  deletePersonPortal,
  deletePortalFeedback,
  isCloudPortalSession,
  listCloudFeedback,
  listCloudPortals,
  PORTAL_FEEDBACK_EVENT,
  PORTAL_FEEDBACK_MAX,
  portalCloudError,
  portalPasswordProblem,
  portalStatementFromDataset,
  portalUsernameProblem,
  portalUsernameTaken,
  publishCloudPortal,
  readAllPortals,
  readFeedbackForOwner,
  readPortalsForOwner,
  refreshCloudPortalSession,
  restorePortalSession,
  savePortalSession,
  savePortalsForOwner,
  syncCloudPortalsForOwner,
  type CloudPortalRecord,
  type PersonPortal,
  type PortalFeedback,
  type PortalSession,
  type PortalStatement,
} from '../portal';
import { FINANCEHUB_URL, LEGAL_OWNER } from '../legal';
import type { WorkspaceMode } from '../types';
import { AuthFrame } from './login';

function portalLink(): string {
  if (typeof window === 'undefined' || !window.location?.href) return '#people';
  return `${window.location.href.split('#')[0]}#people`;
}

/* ------------------------------------------------------------------ settings */

export function PeopleAccessSection({
  ds,
  userId,
  notify,
  workspace,
}: {
  ds: Dataset;
  userId: string;
  notify: (message: string) => void;
  workspace: WorkspaceMode;
}) {
  const demo = workspace === 'demo';
  const cloud = workspace === 'account';
  const [portals, setPortals] = useState<PersonPortal[]>(() => readPortalsForOwner(userId));
  const [cloudPortals, setCloudPortals] = useState<CloudPortalRecord[]>([]);
  const [person, setPerson] = useState(ds.people[0]?.shortName ?? '');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [cloudError, setCloudError] = useState('');
  const [localFeedback, setLocalFeedback] = useState<PortalFeedback[]>(() => readFeedbackForOwner(userId));
  const [cloudFeedback, setCloudFeedback] = useState<PortalFeedback[]>([]);

  useEffect(() => {
    setPortals(readPortalsForOwner(userId));
    setLocalFeedback(readFeedbackForOwner(userId));
  }, [userId, ds.people]);

  // Cloud workspaces publish sign-ins so the person can open their statement on
  // their own device. Local workspaces keep the original device-only behaviour.
  useEffect(() => {
    if (!cloud) {
      setCloudPortals([]);
      setCloudFeedback([]);
      setCloudError('');
      return;
    }
    let live = true;
    void (async () => {
      try {
        const nextPortals = await syncCloudPortalsForOwner(userId, ds);
        const nextFeedback = await listCloudFeedback(userId);
        if (!live) return;
        setCloudPortals(nextPortals);
        setCloudFeedback(nextFeedback);
        setCloudError('');
      } catch (reason) {
        if (live) setCloudError(portalCloudError(reason));
      }
    })();
    return () => { live = false; };
  }, [cloud, userId, ds]);

  useEffect(() => {
    const refresh = () => setLocalFeedback(readFeedbackForOwner(userId));
    window.addEventListener(PORTAL_FEEDBACK_EVENT, refresh);
    return () => window.removeEventListener(PORTAL_FEEDBACK_EVENT, refresh);
  }, [userId]);

  useEffect(() => {
    if (!ds.people.some((entry) => entry.shortName === person)) {
      setPerson(ds.people[0]?.shortName ?? '');
    }
  }, [ds.people, person]);

  const existingLocal = portals.find((portal) => portal.person === person);
  const existingCloud = cloudPortals.find((portal) => portal.person === person);
  const existingUsername = cloud ? existingCloud?.username : existingLocal?.username;
  const shownPortals: Array<Pick<PersonPortal, 'id' | 'person' | 'username' | 'statement'>> = cloud ? cloudPortals : portals;
  type PeopleRow = {
    person: string;
    fullName: string;
    portal?: Pick<PersonPortal, 'id' | 'person' | 'username' | 'statement'>;
    owed: number;
    updatedAt: string;
  };
  const peopleRows: PeopleRow[] = ds.people
    .map((entry) => {
      const portal = shownPortals.find((item) => item.person === entry.shortName);
      const statement = portal?.statement ?? portalStatementFromDataset(ds, entry.shortName);
      return {
        person: entry.shortName,
        fullName: entry.fullName || entry.shortName,
        portal,
        owed: statement?.closingPence ?? 0,
        updatedAt: portal?.statement.updatedAt ?? '',
      };
    })
    .filter((row) => row.portal || row.owed > 0);
  for (const portal of shownPortals) {
    if (ds.people.some((entry) => entry.shortName === portal.person)) continue;
    peopleRows.push({
      person: portal.person,
      fullName: portal.statement.fullName,
      portal,
      owed: portal.statement.closingPence,
      updatedAt: portal.statement.updatedAt,
    });
  }
  const feedbackItems = cloud
    ? [...cloudFeedback, ...localFeedback.filter((item) => !cloudFeedback.some((entry) => entry.id === item.id))]
    : localFeedback;

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (demo) {
      setError('People sign-ins are not available in the demo workspace.');
      return;
    }
    if (!person) {
      setError('Add a person in the People section first.');
      return;
    }
    const usernameProblem = portalUsernameProblem(username);
    if (usernameProblem) {
      setError(usernameProblem);
      return;
    }
    const passwordProblem = portalPasswordProblem(password, username);
    if (passwordProblem) {
      setError(passwordProblem);
      return;
    }
    if (password !== confirmation) {
      setError('The two passwords do not match.');
      return;
    }
    if (!cloud && portalUsernameTaken(username, existingLocal?.id)) {
      setError('That username is already used by another people sign-in on this device.');
      return;
    }
    const statement = portalStatementFromDataset(ds, person);
    if (!statement) {
      setError('That person is not in this budget yet.');
      return;
    }

    setBusy(true);
    try {
      const portal = await createPersonPortal({ ownerId: userId, person, username, password, statement });
      if (cloud) {
        // Publish first: if the cloud rejects the username or is not set up,
        // the existing sign-in stays unchanged.
        await publishCloudPortal(portal, statement);
      }
      const next = [...readPortalsForOwner(userId).filter((entry) => entry.person !== person), portal];
      savePortalsForOwner(userId, next);
      setPortals(next);
      if (cloud) {
        const nextPortals = await listCloudPortals(userId);
        setCloudPortals(nextPortals);
        setCloudError('');
      }
      setUsername('');
      setPassword('');
      setConfirmation('');
      setReveal(false);
      notify(existingUsername ? `Sign-in replaced for ${person}` : `People sign-in created for ${person}`);
    } catch (reason) {
      const message = cloud ? portalCloudError(reason) : (reason instanceof Error ? reason.message : 'The people sign-in could not be created.');
      if (cloud) setCloudError(message);
      else setError(message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (portal: { id: string; person: string; username: string }) => {
    if (!confirm(`Remove the sign-in for ${portal.person}? @${portal.username} will no longer open their statement.`)) return;
    try {
      if (cloud) {
        await deleteCloudPortal(userId, portal.id);
        setCloudPortals(await listCloudPortals(userId));
      }
      deletePersonPortal(userId, portal.id);
      setPortals(readPortalsForOwner(userId));
      notify(`Sign-in removed for ${portal.person}`);
    } catch (reason) {
      setCloudError(portalCloudError(reason));
    }
  };

  const copyLink = async () => {
    const link = portalLink();
    try {
      await navigator.clipboard.writeText(link);
      notify('People sign-in link copied');
    } catch {
      notify(`Copy this link: ${link}`);
    }
  };

  const refreshFeedback = () => {
    setLocalFeedback(readFeedbackForOwner(userId));
    if (!cloud) return;
    void listCloudFeedback(userId)
      .then((items) => {
        setCloudFeedback(items);
        setCloudError('');
      })
      .catch((reason) => setCloudError(portalCloudError(reason)));
  };

  const dismissFeedback = async (id: string) => {
    try {
      if (cloud && cloudFeedback.some((item) => item.id === id)) {
        await deleteCloudFeedback(userId, id);
        setCloudFeedback((items) => items.filter((item) => item.id !== id));
      }
      deletePortalFeedback(userId, id);
      setLocalFeedback(readFeedbackForOwner(userId));
      notify('Feedback dismissed');
    } catch (reason) {
      setCloudError(portalCloudError(reason));
    }
  };

  const open = () => {
    window.location.hash = '#people';
  };

  const choose = (name: string) => {
    setPerson(name);
    setError('');
    const existing = shownPortals.find((portal) => portal.person === name);
    setUsername(existing?.username ?? '');
    setPassword('');
    setConfirmation('');
    setReveal(false);
    document.getElementById('people-portal-username')?.focus();
  };

  return (
    <Section
      title="People sign-ins"
      sub="Manage the people who owe you: give each person a username and password for a read-only view of their own People account and statement"
      actions={<Badge tone={shownPortals.length ? 'green' : 'neutral'}>{shownPortals.length ? `${shownPortals.length} set up` : 'None set up'}</Badge>}
    >
      <div style={{ padding: 16, display: 'grid', gap: 14 }}>
        {cloud ? (
          <div className="notice info">
            <strong>Works on the person’s own device.</strong>{' '}
            The person signs in at <code className="portal-link">{portalLink()}</code> with the username and
            password you create here. They see only their own statement. The password itself is never stored.
          </div>
        ) : (
          <div className="notice warn">
            <strong>This is a local, read-only view — not a cloud account.</strong>{' '}
            The sign-in and the person’s statement snapshot are stored only in this browser/device for this
            workspace. It is a convenience view, not a security boundary: anyone who can open this browser can
            still open FinanceHub itself. Use a separate browser profile or device for someone else’s access.
          </div>
        )}
        {cloudError && <div className="notice danger" role="alert">{cloudError}</div>}

        {demo ? (
          <div className="notice info">
            The demo workspace has no people sign-ins. Open your own workspace to create one.
          </div>
        ) : ds.people.length === 0 ? (
          <Empty>Add a person above, then create their sign-in here.</Empty>
        ) : (
          <form onSubmit={(event) => void create(event)} style={{ display: 'grid', gap: 12 }}>
            <div className="form-grid">
              <Field label="Person account" hint="They can only ever see this person’s statement">
                <select className="select" value={person} onChange={(event) => setPerson(event.target.value)}>
                  {ds.people.map((entry) => (
                    <option key={entry.shortName} value={entry.shortName}>
                      {entry.fullName || entry.shortName} ({entry.shortName})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Username" hint="An email address or a user ID — no spaces">
                <input
                  id="people-portal-username"
                  className="input"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="alex@example.com"
                  maxLength={80}
                />
              </Field>
              <Field label="Password" hint={cloud ? 'At least 8 characters; the password is never stored' : 'At least 8 characters; stored only as a salted hash'}>
                <div className="portal-secret">
                  <input
                    className="input"
                    type={reveal ? 'text' : 'password'}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="new-password"
                    maxLength={200}
                  />
                  <button type="button" className="btn ghost sm" onClick={() => setReveal((value) => !value)}>
                    {reveal ? 'Hide' : 'Show'}
                  </button>
                </div>
              </Field>
              <Field label="Confirm password">
                <input
                  className="input"
                  type={reveal ? 'text' : 'password'}
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                  autoComplete="new-password"
                  maxLength={200}
                />
              </Field>
            </div>

            {existingUsername && (
              <div className="muted small">
                {person} already has a sign-in as <strong>{existingUsername}</strong>. Creating again replaces
                that username and password, and blocks the old ones.
              </div>
            )}
            {error && <div className="notice danger" role="alert">{error}</div>}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button className="btn primary" type="submit" disabled={busy}>
                {busy ? 'Creating…' : existingUsername ? 'Replace sign-in' : 'Create sign-in'}
              </button>
              <button className="btn ghost" type="button" onClick={open}>Open people sign-in</button>
              <button className="btn ghost" type="button" onClick={() => void copyLink()}>Copy link</button>
            </div>
          </form>
        )}

        {peopleRows.length > 0 && (
          <div>
            <Table head={['Person', 'Owed now', 'Username', 'Statement updated', '']} numHead={[1]}>
              {peopleRows.map((row) => {
                const portal = row.portal;
                return (
                  <tr key={row.person}>
                    <td>
                      <strong>{row.person}</strong>
                      <div className="muted small">{row.fullName}</div>
                    </td>
                    <td className="num">{gbp(row.owed)}</td>
                    <td className="muted">{portal ? portal.username : 'No sign-in yet'}</td>
                    <td className="muted nowrap">{portal && row.updatedAt ? dateTimeUk(row.updatedAt) : '—'}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                        {portal ? (
                          <>
                            <button className="btn ghost sm" onClick={() => choose(row.person)}>Reset password</button>
                            <button className="btn ghost sm" onClick={() => void remove(portal)}>Remove</button>
                          </>
                        ) : (
                          <button className="btn ghost sm" onClick={() => choose(row.person)}>Create sign-in</button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </Table>
            <div className="muted small" style={{ padding: '10px 16px 0' }}>
              Passwords are never stored and cannot be shown here. Choose the person above to reset their
              password; the old password stops working.
            </div>
            <div className="muted small" style={{ padding: '10px 16px 0' }}>
              {cloud
                ? 'Send this link to the person — it works on their phone or computer, signed in or not: '
                : 'Share this link on the device where you created the sign-in: '}
              <code className="portal-link">{portalLink()}</code>
            </div>
          </div>
        )}

        <div className="portal-inbox">
          <div className="portal-inbox-head">
            <div>
              <h3>Feedback &amp; suggestions</h3>
              <p>{cloud ? 'Notes sent from a person’s statement page.' : 'Notes left from a person’s statement page. Stored only on this device.'}</p>
            </div>
            <div className="portal-inbox-actions">
              <Badge tone={feedbackItems.length ? 'blue' : 'neutral'}>
                {feedbackItems.length ? `${feedbackItems.length} new` : 'None'}
              </Badge>
              <button className="btn ghost sm" type="button" onClick={refreshFeedback}>Refresh</button>
            </div>
          </div>
          {feedbackItems.length === 0 ? (
            <Empty>No feedback yet. People can leave a note from their statement page.</Empty>
          ) : (
            <div className="portal-inbox-list">
              {feedbackItems.map((item) => (
                <article key={item.id} className="portal-inbox-item">
                  <div className="portal-inbox-meta">
                    <strong>{item.person}</strong>
                    <span>{dateTimeUk(item.createdAt)}</span>
                  </div>
                  <p>{item.message}</p>
                  <button className="btn ghost sm" type="button" onClick={() => void dismissFeedback(item.id)}>
                    Dismiss
                  </button>
                </article>
              ))}
            </div>
          )}
        </div>

        <div className="muted small">
          {cloud
            ? 'Statements refresh automatically each time this workspace saves. The password is never stored or sent: the browser derives a proof, and only a salted hash of that proof is kept in the cloud database.'
            : 'Statements refresh automatically each time this workspace saves. Passwords are hashed with PBKDF2 (SHA-256, 600,000 iterations) and never stored in plain text, backups or the budget.'}
        </div>
      </div>
    </Section>
  );
}

/* -------------------------------------------------------------------- portal */

export function PeoplePortalPage({ onExit }: { onExit: () => void }) {
  const [portal, setPortal] = useState<PortalSession | null>(restorePortalSession);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [feedbackMessage, setFeedbackMessage] = useState('');
  const [feedbackNotice, setFeedbackNotice] = useState('');
  const [feedbackError, setFeedbackError] = useState('');
  const [feedbackBusy, setFeedbackBusy] = useState(false);

  const signIn = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      let cloudFailure = '';
      if (await cloudPortalsConfigured()) {
        try {
          const foundCloud = await authenticateCloudPersonPortal(username, password);
          if (foundCloud) {
            setPortal(foundCloud);
            savePortalSession(foundCloud);
            setPassword('');
            return;
          }
        } catch (reason) {
          cloudFailure = portalCloudError(reason);
        }
      }
      const found = await authenticatePersonPortal(username, password);
      if (!found) {
        setError(cloudFailure || 'That username and password do not match a people sign-in on this device.');
        return;
      }
      setPortal(found);
      savePortalSession(found);
      setPassword('');
    } catch {
      setError('This browser could not check the password.');
    } finally {
      setBusy(false);
    }
  };

  const signOut = () => {
    clearPortalSession();
    setPortal(null);
    setUsername('');
    setPassword('');
    setError('');
    setNotice('');
    setFeedbackMessage('');
    setFeedbackNotice('');
    setFeedbackError('');
  };

  const refresh = async () => {
    if (!portal) return;
    setNotice('');
    if (isCloudPortalSession(portal)) {
      try {
        const latest = await refreshCloudPortalSession(portal);
        setPortal(latest);
        savePortalSession(latest);
        setNotice('Statement refreshed.');
      } catch (reason) {
        setNotice(portalCloudError(reason));
      }
      return;
    }
    const latest = readAllPortals().find((entry) => entry.id === portal.id);
    if (latest) setPortal(latest);
  };

  if (!portal) {
    return (
      <AuthFrame
        kicker="People access"
        title="Your statement"
        subtitle="Sign in with the username and password your budget owner created for you."
      >
        <form className="auth-form" onSubmit={(event) => void signIn(event)} noValidate>
          <label className="auth-field">
            <span>Username or email</span>
            <input
              className="auth-input"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={80}
              autoFocus
              disabled={busy}
              required
            />
          </label>
          <div className="auth-field">
            <label htmlFor="portal-password">Password</label>
            <div className="auth-password">
              <input
                id="portal-password"
                className="auth-input"
                type={reveal ? 'text' : 'password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                maxLength={200}
                disabled={busy}
                required
              />
              <button
                type="button"
                className="auth-reveal"
                onClick={() => setReveal((value) => !value)}
                aria-label={reveal ? 'Hide password' : 'Show password'}
                disabled={busy}
              >
                {reveal ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>

          {error && <div className="auth-alert auth-error" role="alert">{error}</div>}

          <button className="btn primary auth-submit" type="submit" disabled={busy}>
            {busy ? 'Checking…' : 'Open my statement'}
          </button>
        </form>

        <p className="auth-security">
          <span>
            Read-only. Only your own People statement is opened. Your password is never stored; sign-in uses
            a derived proof checked by FinanceHub’s server, or on this device for a local sign-in.
          </span>
        </p>

        <div className="portal-signin-info">
          <span>FinanceHub™ is owned by <strong>{LEGAL_OWNER}</strong>.</span>
          <a href={FINANCEHUB_URL} target="_blank" rel="noreferrer">Visit the FinanceHub website ↗</a>
        </div>

        <div className="auth-switch">
          <button type="button" className="auth-link" onClick={onExit}>Back to FinanceHub</button>
        </div>
      </AuthFrame>
    );
  }

  const statement: PortalStatement = portal.statement;
  const cloudSession = isCloudPortalSession(portal);

  const sendFeedback = async (event: FormEvent) => {
    event.preventDefault();
    setFeedbackNotice('');
    setFeedbackError('');
    setFeedbackBusy(true);
    try {
      if (isCloudPortalSession(portal)) {
        await addCloudPortalFeedback(portal, feedbackMessage);
      } else {
        addPortalFeedback({ ownerId: portal.ownerId, person: portal.person, message: feedbackMessage });
      }
      setFeedbackMessage('');
      setFeedbackNotice('Thanks — your feedback is saved for the budget owner.');
    } catch (reason) {
      setFeedbackError(reason instanceof Error ? reason.message : 'Your feedback could not be saved.');
    } finally {
      setFeedbackBusy(false);
    }
  };

  return (
    <div className="portal-page">
      <header className="portal-top">
        <div className="brand">
          <BrandMark />
          <div className="brand-text">
            <div className="brand-title">FinanceHub</div>
            <div className="brand-sub">People statement</div>
          </div>
        </div>
        <div className="portal-top-actions">
          <Badge tone="blue">Read-only</Badge>
          <button className="btn ghost sm" onClick={() => void refresh()}>Refresh</button>
          <button className="btn ghost sm" onClick={signOut}>Sign out</button>
        </div>
      </header>

      <main className="portal-body">
        {notice && <div className="notice info" role="status">{notice}</div>}
        <div className="portal-intro">
          <span className="eyebrow">Your account</span>
          <h1>{statement.fullName}</h1>
          <p>
            {statement.year} statement · as of {dateUk(statement.asOfDate)} · usernames cannot see any other
            part of the budget
          </p>
        </div>

        <div className="portal-owner-card">
          <div>
            <span className="eyebrow">Budget owner</span>
            <strong>{LEGAL_OWNER}</strong>
            <p>This statement belongs to the FinanceHub budget owned by {LEGAL_OWNER}.</p>
          </div>
          <a className="btn ghost sm" href={FINANCEHUB_URL} target="_blank" rel="noreferrer">
            Visit FinanceHub ↗
          </a>
        </div>

        <div className="metric-list portal-metrics">
          <div className="metric"><span>Opening balance</span><strong>{gbp(statement.openingPence)}</strong></div>
          <div className="metric"><span>Borrowed</span><strong>{gbp(statement.totalLentPence)}</strong></div>
          <div className="metric"><span>Repaid</span><strong>{gbp(statement.totalRepaidPence)}</strong></div>
          <div className="metric"><span>Owed now</span><strong>{gbp(statement.closingPence)}</strong></div>
        </div>

        <Section
          title="Statement"
          sub={`Every movement on ${statement.fullName}’s account for ${statement.year}, oldest first`}
          actions={<Badge tone="neutral">{statement.lines.length} row{statement.lines.length === 1 ? '' : 's'}</Badge>}
        >
          {statement.lines.length === 0 ? (
            <Empty>No movements on this account yet.</Empty>
          ) : (
            <Table head={['Date', 'Detail', 'Type', 'Amount', 'Balance']} numHead={[3, 4]}>
              {statement.lines.map((line) => (
                <tr key={`${line.row}-${line.date}`}>
                  <td className="muted nowrap">{dateUk(line.date)}</td>
                  <td>{line.comments || '—'}</td>
                  <td>{line.type === 'Income' ? 'Repaid' : 'Borrowed'}</td>
                  <td className="num">{gbp(line.amountPence)}</td>
                  <td className="num"><strong>{gbp(line.runningPence)}</strong></td>
                </tr>
              ))}
            </Table>
          )}
        </Section>

        <Section
          title="Feedback & suggestions"
          sub="Send a correction, question or suggestion to the budget owner"
        >
          <form className="portal-feedback" onSubmit={(event) => void sendFeedback(event)}>
            <Field label="Your message" hint="Do not include passwords or bank details.">
              <textarea
                className="input portal-textarea"
                rows={4}
                maxLength={PORTAL_FEEDBACK_MAX}
                value={feedbackMessage}
                onChange={(event) => {
                  setFeedbackMessage(event.target.value);
                  setFeedbackNotice('');
                  setFeedbackError('');
                }}
                placeholder="Share a correction, question or suggestion…"
              />
            </Field>
            <div className="portal-feedback-actions">
              <button className="btn primary" type="submit" disabled={feedbackBusy || feedbackMessage.trim().length < 3}>
                {feedbackBusy ? 'Sending…' : 'Send feedback'}
              </button>
              <span className="muted small">
                {cloudSession ? 'Sent to the budget owner.' : 'Stored on this device for the budget owner to review.'}
              </span>
            </div>
            {feedbackError && <div className="notice danger" role="alert">{feedbackError}</div>}
            {feedbackNotice && <div className="notice info" role="status">{feedbackNotice}</div>}
          </form>
        </Section>

        <div className="portal-note">
          <strong>Snapshot taken {dateTimeUk(statement.updatedAt)}.</strong>{' '}
          This page shows only the statement your budget owner shared. Nothing here can be edited, and changes
          to the budget appear after a refresh.
        </div>

        <div className="portal-foot">
          <span>
            Owed now = opening balance + borrowed − repaid. · Budget owner: {LEGAL_OWNER} ·{' '}
            <a className="portal-site-link" href={FINANCEHUB_URL} target="_blank" rel="noreferrer">
              Visit FinanceHub
            </a>
          </span>
          <button type="button" className="auth-link" onClick={onExit}>FinanceHub home</button>
        </div>
      </main>
    </div>
  );
}
