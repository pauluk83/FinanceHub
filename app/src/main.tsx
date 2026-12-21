import React, { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { hydrateBrowserStore } from './store';
import { hydrateIdbCache } from './idbStore';
import { BUNDLED_APP, HOSTED_WEB, STORE_BUILD } from './runtime';
import { isDesktopShell } from './desktopNotifications';
import { recordCrash } from './crashJournal';
import './theme.css';
import './bridge/bridge.css';

const AppUpdatePrompt = lazy(() => import('./views/appUpdate').then((m) => ({ default: m.AppUpdatePrompt })));

type BoundaryProps = { children: React.ReactNode };

class OptionalChunkBoundary extends React.Component<BoundaryProps, { failed: boolean }> {
  state: { failed: boolean } = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    const children = (this as unknown as { props: BoundaryProps }).props.children;
    return this.state.failed ? null : children;
  }
}

class AppErrorBoundary extends React.Component<BoundaryProps, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('FinanceHub render failed:', error, info.componentStack);
    recordCrash('render', error);
  }

  render() {
    const children = (this as unknown as { props: BoundaryProps }).props.children;
    if (!this.state.error) return children;
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 32 }}>
        <div className="card" style={{ maxWidth: 560, padding: 28 }}>
          <span className="brand-mark" style={{ marginBottom: 16 }}>
            <img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" />
          </span>
          <h1 style={{ margin: '0 0 8px', fontSize: 22 }}>FinanceHub could not open this view</h1>
          <p className="muted" style={{ margin: '0 0 18px' }}>
            Your saved budget has not been reset. Reload the app to try again. If the problem continues, restore a known-good backup rather than starting a blank budget.
          </p>
          <button className="btn primary" onClick={() => window.location.reload()}>Reload FinanceHub</button>
        </div>
      </div>
    );
  }
}

const rootElement = document.getElementById('root')!;

// A local, redacted journal answers "it closed once" without sending anything.
window.addEventListener('error', (event) => recordCrash('error', event.message));
window.addEventListener('unhandledrejection', (event) => recordCrash('promise', event.reason));

async function start() {
  if (HOSTED_WEB) {
    // IndexedDB holds the hosted cache; localStorage is the fallback.
    try { await hydrateIdbCache(); } catch { /* fall back to localStorage */ }
  }
  try {
    await hydrateBrowserStore();
  } catch (error) {
    console.error('FinanceHub could not connect to the desktop data store:', error);
    rootElement.innerHTML = `
      <div style="min-height:100vh;display:grid;place-items:center;padding:32px">
        <div class="card" style="max-width:600px;padding:28px">
          <span class="brand-mark" style="margin-bottom:16px"><img src="${import.meta.env.BASE_URL}icon.svg" alt=""></span>
          <h1 style="margin:0 0 8px;font-size:22px">FinanceHub cannot reach its data store</h1>
          <p class="muted" style="margin:0 0 18px">
            Open FinanceHub from the <strong>FinanceHub Browser</strong> shortcut. It starts the local
            store host and then reloads this page. Do not continue with browser-only storage, because
            that would create a separate budget.
          </p>
          <button id="financehub-retry" class="btn primary">Retry connection</button>
        </div>
      </div>`;
    document.getElementById('financehub-retry')?.addEventListener('click', () => window.location.reload());
    return;
  }

  createRoot(rootElement).render(
    <React.StrictMode>
      <AppErrorBoundary>
        <App />
        {STORE_BUILD || !isDesktopShell() ? null : (
          <OptionalChunkBoundary>
            <Suspense fallback={null}><AppUpdatePrompt /></Suspense>
          </OptionalChunkBoundary>
        )}
      </AppErrorBoundary>
    </React.StrictMode>,
  );
}

// The iPhone app serves its own copy of this build from 127.0.0.1. A service
// worker or an HTTP cache left behind by an earlier build could answer with the
// old bundle, so the bundled app registers nothing and clears both on boot.
if (BUNDLED_APP) {
  if ('serviceWorker' in navigator) {
    void navigator.serviceWorker.getRegistrations()
      .then((registrations) => Promise.all(registrations.map((registration) => registration.unregister())))
      .catch(() => {});
  }
  if ('caches' in window) {
    void caches.keys()
      .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
      .catch(() => {});
  }
}

// The service worker is for the hosted PWA only. Electron and the local
// Wrangler preview (http://localhost) keep the normal network path.
const pwaOrigin = !BUNDLED_APP && (window.location.protocol === 'https:'
  || window.location.hostname === 'localhost'
  || window.location.hostname === '127.0.0.1');
if (import.meta.env.PROD && pwaOrigin && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {
      /* offline support is optional; the app still runs online */
    });
  });
}

void start();
