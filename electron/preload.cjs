'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// The renderer may only reach the budget's own keys and the sign-in library's
// session keys. Anything else is refused here as well as in the main process.
const APP_STORAGE_KEY = /^(financehub\.|sb-)/;

function storageKey(key) {
  if (typeof key !== 'string' || !key || key.length > 200 || !APP_STORAGE_KEY.test(key)) {
    throw new Error('This storage key is not available to the app.');
  }
  return key;
}

async function call(channel, key, value) {
  const reply = await ipcRenderer.invoke(channel, key, value);
  if (!reply || reply.ok !== true) {
    throw new Error(reply?.error || 'Secure storage is unavailable');
  }
  return reply.value;
}

contextBridge.exposeInMainWorld('financeHubDesktop', {
  secureStorage: {
    getItem: (key) => call('secure-storage:get', storageKey(key)),
    setItem: (key, value) => call('secure-storage:set', storageKey(key), value),
    removeItem: (key) => call('secure-storage:remove', storageKey(key)),
    compact: () => call('secure-storage:compact'),
  },
  onBeforeClose: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('app:before-close', listener);
    return () => ipcRenderer.removeListener('app:before-close', listener);
  },
  closeReady: () => ipcRenderer.send('app:close-ready'),
  oauth: {
    redirectUrl: 'http://127.0.0.1:53682/auth/callback',
    openExternal: (url) => ipcRenderer.send('oauth:open-external', url),
    onCallback: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('oauth:callback', listener);
      return () => ipcRenderer.removeListener('oauth:callback', listener);
    },
  },
  bank: {
    starling: {
      status: () => ipcRenderer.invoke('bank:starling:status'),
      saveToken: (token) => ipcRenderer.invoke('bank:starling:save-token', token),
      forget: () => ipcRenderer.invoke('bank:starling:forget'),
      accounts: () => ipcRenderer.invoke('bank:starling:accounts'),
      balance: (params) => ipcRenderer.invoke('bank:starling:balance', params),
      transactions: (params) => ipcRenderer.invoke('bank:starling:transactions', params),
    },
  },
  ai: {
    status: (live, token) => ipcRenderer.invoke('ai:status', Boolean(live), token ?? ''),
    chat: (payload, token) => ipcRenderer.invoke('ai:chat', payload, token ?? ''),
    guess: (payload, token) => ipcRenderer.invoke('ai:guess', payload, token ?? ''),
    brief: (payload, token) => ipcRenderer.invoke('ai:brief', payload, token ?? ''),
    reset: (payload, token) => ipcRenderer.invoke('ai:reset', payload, token ?? ''),
  },
  // Open Banking through Enable Banking. The application ID and private key
  // stay in the main process; the page only hears whether one is saved.
  print: {
    pdf: (html, filename) => ipcRenderer.invoke('print:pdf', { html, filename }),
  },
  windowsHello: {
    status: () => ipcRenderer.invoke('windows-hello:status'),
    verify: (message) => ipcRenderer.invoke('windows-hello:verify', message),
    relock: () => ipcRenderer.invoke('windows-hello:relock'),
  },
  vaultPassphrase: {
    read: () => ipcRenderer.invoke('vault-passphrase:read'),
    save: (passphrase) => ipcRenderer.invoke('vault-passphrase:save', passphrase),
    forget: () => ipcRenderer.invoke('vault-passphrase:forget'),
  },
  updater: {
    check: (current) => ipcRenderer.invoke('updater:check', current),
    download: () => ipcRenderer.invoke('updater:download'),
    cancel: () => ipcRenderer.invoke('updater:cancel'),
    install: () => ipcRenderer.invoke('updater:install'),
    onState: (callback) => {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on('updater:state', listener);
      return () => ipcRenderer.removeListener('updater:state', listener);
    },
  },
  notifications: {
    status: () => ipcRenderer.invoke('notifications:status'),
    schedule: (items) => ipcRenderer.invoke('notifications:schedule', items),
    onOpen: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('notifications:open', listener);
      return () => ipcRenderer.removeListener('notifications:open', listener);
    },
  },
});
