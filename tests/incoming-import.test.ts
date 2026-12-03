import test from 'node:test';
import assert from 'node:assert/strict';
import { onIncomingImport, queueIncomingImport, takeIncomingImport } from '../app/src/incomingImport.ts';

test('a shared CSV is queued once and then handed to the open Import view', () => {
  const seen: string[] = [];
  const off = onIncomingImport((file) => seen.push(file.name));

  queueIncomingImport({ name: 'bank.csv', text: 'Date,Amount\n2026-11-01,10.00' });
  assert.deepEqual(seen, ['bank.csv'], 'a listener already open gets it immediately');

  const first = takeIncomingImport();
  assert.equal(first?.name, 'bank.csv');
  assert.equal(takeIncomingImport(), null, 'the queue empties so a remount cannot import twice');

  off();
  queueIncomingImport({ name: 'later.csv', text: 'Date,Amount\n2026-11-02,4.00' });
  assert.deepEqual(seen, ['bank.csv'], 'a removed listener is not called again');
});

test('a file parked on the window by the shell is collected once', async () => {
  const handlers = new Map<string, (event: Event) => void>();
  const fakeWindow = {
    addEventListener: (name: string, handler: (event: Event) => void) => { handlers.set(name, handler); },
    removeEventListener: (name: string) => { handlers.delete(name); },
    __financehubPendingImport: { name: 'nationwide.csv', text: 'Date,Amount\n2026-11-03,12.00' } as unknown,
  };
  const globals = globalThis as unknown as { window?: unknown };
  globals.window = fakeWindow;
  try {
    const shell = await import('../app/src/nativeShell.ts');
    assert.deepEqual(shell.readPendingNativeFile(), {
      name: 'nationwide.csv',
      text: 'Date,Amount\n2026-11-03,12.00',
    });
    assert.equal(shell.readPendingNativeFile(), null, 'the parked copy is cleared after collection');

    let received: { name: string; text: string } | null = null;
    const off = shell.onNativeFile((file: { name: string; text: string }) => { received = file; });
    handlers.get('financehub:native-file')!({ detail: { name: 'live.csv', text: 'Date,Amount\n2026-11-04,1.00' } } as unknown as Event);
    assert.ok(received);
    assert.equal((received as unknown as { name: string }).name, 'live.csv');

    let target = '';
    const offNavigate = shell.onNativeNavigate((view: string) => { target = view; });
    handlers.get('financehub:native-navigate')!({ detail: { view: 'import' } } as unknown as Event);
    assert.equal(target, 'import');

    off();
    offNavigate();
    assert.equal(handlers.has('financehub:native-file'), false, 'listeners are removed when the app unsubscribes');
  } finally {
    delete globals.window;
  }
});
