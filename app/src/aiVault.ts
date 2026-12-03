import { AI_DEFAULT_MODEL, type AiSettings } from './ai.ts';
import type { UnlockedVault, VaultSecrets } from './vault.ts';

/**
 * The OpenRouter key kept in the credential vault. Storing it there is what ties
 * the AI section to the vault unlock: on the iPhone that unlock is Face ID (the
 * shell reads the vault passphrase from the Keychain after authentication), and
 * on every other target it is the vault passphrase.
 *
 * The vault's `ai` provider holds only `apiKey` and `model`; the rest of the
 * fields are for provider logins.
 */
export function aiSettingsFromVault(session: UnlockedVault | null | undefined): AiSettings | null {
  const secret = session?.secrets?.ai;
  const apiKey = typeof secret?.apiKey === 'string' ? secret.apiKey.trim() : '';
  if (!apiKey) return null;
  const model = typeof secret?.model === 'string' && secret.model.trim() ? secret.model.trim() : AI_DEFAULT_MODEL;
  return { apiKey, model };
}

/** A copy of the secrets with the AI key replaced, or removed for a blank key. */
export function withAiSettings(secrets: VaultSecrets, settings: AiSettings): VaultSecrets {
  const next: VaultSecrets = { ...secrets };
  const apiKey = settings.apiKey.trim();
  if (!apiKey) {
    delete next.ai;
    return next;
  }
  const model = settings.model.trim() || AI_DEFAULT_MODEL;
  next.ai = { ...(secrets.ai ?? {}), apiKey, model };
  return next;
}
