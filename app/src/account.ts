import { getAuthClient } from './auth';
import { clearFinanceHubAgent } from './aiClient';

export interface StoredPasskey {
  id: string;
  friendlyName: string;
  createdAt: string;
  lastUsedAt?: string;
}

function passkeyFrom(value: any): StoredPasskey | null {
  if (typeof value?.id !== 'string' || typeof value?.created_at !== 'string') return null;
  return {
    id: value.id,
    friendlyName: typeof value.friendly_name === 'string' && value.friendly_name.trim()
      ? value.friendly_name
      : 'Passkey',
    createdAt: value.created_at,
    ...(typeof value.last_used_at === 'string' ? { lastUsedAt: value.last_used_at } : {}),
  };
}

export async function listPasskeys(): Promise<StoredPasskey[]> {
  const client = await getAuthClient();
  if (!client) throw new Error('Authentication is not configured.');
  const { data, error } = await client.auth.passkey.list();
  if (error) throw error;
  return (data ?? []).map(passkeyFrom).filter((passkey): passkey is StoredPasskey => Boolean(passkey));
}

export async function registerPasskey(): Promise<StoredPasskey> {
  const client = await getAuthClient();
  if (!client) throw new Error('Authentication is not configured.');
  const { data, error } = await client.auth.registerPasskey();
  if (error) throw error;
  const passkey = passkeyFrom(data);
  if (!passkey) throw new Error('The passkey service did not return the new passkey.');
  return passkey;
}

export async function removePasskey(passkeyId: string): Promise<void> {
  const client = await getAuthClient();
  if (!client) throw new Error('Authentication is not configured.');
  const { error } = await client.auth.passkey.delete({ passkeyId });
  if (error) throw error;
}

/** Deletes the signed-in user's cloud data and auth account through the SQL function. */
export async function deleteCloudAccount(): Promise<void> {
  const client = await getAuthClient();
  if (!client) throw new Error('Authentication is not configured.');
  // Best effort: remove the account workspace's camelRun agent and chat history
  // while the session is still valid. Account deletion proceeds if AI is off.
  try {
    const { data } = await client.auth.getUser();
    const userId = data.user?.id;
    if (userId) await clearFinanceHubAgent(`user:${userId}`);
  } catch {
    /* the AI service may not be configured; the account deletion still runs */
  }
  const { error } = await client.rpc('delete_my_account');
  if (error) throw new Error(error.message);
}
