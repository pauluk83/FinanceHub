import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { entriesToMigrate } from '../app/src/idbStore.ts';
import { createTapGuard } from '../app/src/mutationGuard.ts';

// store.ts resolves the private workbook through a Vite alias, so the guards it
// adds are checked against its source instead of imported here.
const storeSource = readFileSync(new URL('../app/src/store.ts', import.meta.url), 'utf8');

test('only financehub keys missing from IndexedDB are migrated', () => {
  const local = {
    'financehub.state.v1': '{"a":1}',
    'financehub.sync.outbox.v1:u1': '[]',
    'financehub.state.v1.last-good.v1': '{"a":2}',
    'other.key': 'keep',
    'financehub.owner.v1': 'u1',
    'financehub.theme.v1': 'glass',
  };
  const pending = entriesToMigrate(local, new Set(['financehub.state.v1']));
  assert.deepEqual(pending.map(([key]) => key).sort(), [
    'financehub.owner.v1',
    'financehub.state.v1.last-good.v1',
    'financehub.sync.outbox.v1:u1',
  ]);
  assert.equal(pending.some(([key]) => key === 'other.key'), false);
  // The boot script reads this synchronously from localStorage before the
  // IndexedDB cache hydrates, so it must not be moved out of reach.
  assert.equal(pending.some(([key]) => key === 'financehub.theme.v1'), false);
});

test('a migrated document is not copied twice', () => {
  const pending = entriesToMigrate({ 'financehub.state.v1': 'x' }, new Set(['financehub.state.v1']));
  assert.deepEqual(pending, []);
});

test('a web save waits for IndexedDB, not for a queued write', () => {
  assert.match(storeSource, /await idbSet\(key, value\)/);
  assert.match(storeSource, /The budget could not be saved on this device/);
});

test('a second window cannot overwrite a newer document', () => {
  assert.match(storeSource, /staleDocumentWrite\(savedAtOf\(await readRaw\(key\)\), lastWrittenSavedAt\)/);
  assert.match(storeSource, /saved in another window or tab/);
});

test('a hosted sign-out keeps the encrypted restore points', () => {
  assert.match(storeSource, /'financehub\.restore-points\.v1:'/);
  assert.match(storeSource, /'financehub\.auto-backup-key\.v1:'/);
  assert.match(storeSource, /hostedClearBlocked/);
});

test('a double tap is refused inside the window and allowed after it', () => {
  const guard = createTapGuard(800);
  assert.equal(guard(1_000), true);
  assert.equal(guard(1_050), false);
  assert.equal(guard(1_700), false);
  assert.equal(guard(1_801), true);
});
