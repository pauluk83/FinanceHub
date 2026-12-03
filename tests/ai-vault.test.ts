import test from 'node:test';
import assert from 'node:assert/strict';
import { AI_DEFAULT_MODEL } from '../app/src/ai.ts';
import { aiSettingsFromVault, withAiSettings } from '../app/src/aiVault.ts';
import type { UnlockedVault, VaultSecrets } from '../app/src/vault.ts';

function session(secrets: VaultSecrets): UnlockedVault {
  return { secrets, key: {} as CryptoKey, salt: 'c2FsdA==', iterations: 600_000 };
}

test('no vault session means no vault-held AI key', () => {
  assert.equal(aiSettingsFromVault(null), null);
  assert.equal(aiSettingsFromVault(undefined), null);
  assert.equal(aiSettingsFromVault(session({})), null);
  assert.equal(aiSettingsFromVault(session({ rent: { username: 'me' } })), null);
});

test('the vault key is read with its saved model, defaulting when it is blank', () => {
  assert.deepEqual(
    aiSettingsFromVault(session({ ai: { apiKey: 'sk-or-v1-abc', model: 'vendor/model' } })),
    { apiKey: 'sk-or-v1-abc', model: 'vendor/model' },
  );
  assert.deepEqual(
    aiSettingsFromVault(session({ ai: { apiKey: '  sk-or-v1-abc  ', model: '   ' } })),
    { apiKey: 'sk-or-v1-abc', model: AI_DEFAULT_MODEL },
  );
  assert.equal(aiSettingsFromVault(session({ ai: { apiKey: '   ' } })), null);
});

test('saving the key keeps the other vault secrets untouched', () => {
  const before: VaultSecrets = { rent: { username: 'me', password: 'secret' } };
  const next = withAiSettings(before, { apiKey: 'sk-or-v1-new', model: '' });
  assert.deepEqual(next.rent, { username: 'me', password: 'secret' });
  assert.deepEqual(next.ai, { apiKey: 'sk-or-v1-new', model: AI_DEFAULT_MODEL });
  // The input is not mutated: React state relies on that.
  assert.equal(before.ai, undefined);
});

test('a blank key removes the vault-held AI key instead of storing an empty one', () => {
  const next = withAiSettings({ ai: { apiKey: 'sk-or-v1-old', model: 'x' }, rent: { username: 'me' } }, { apiKey: '  ', model: 'x' });
  assert.equal(next.ai, undefined);
  assert.deepEqual(next.rent, { username: 'me' });
});
