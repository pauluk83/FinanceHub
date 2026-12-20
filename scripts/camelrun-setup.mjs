/**
 * Create or update the FinanceHub agent definition on camelRun.
 *
 * Reads CAMELRUN_API_KEY from the environment or the gitignored .env file and
 * never prints it. Create a tenant key at https://run.camelai.com/console/.
 * The hosted app reaches the agent through the Cloudflare Pages Function, so the
 * same key must also be stored as the Pages secret CAMELRUN_API_KEY:
 *
 *   npx wrangler pages secret put CAMELRUN_API_KEY --project-name financehub-uk
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGENT_DEFINITION_SLUG,
  AGENT_NAME,
  CAMELRUN_DEFAULT_BASE_URL,
  agentDefinitionConfig,
  agentModel,
} from '../functions/_lib/camelrun.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function readDotEnv() {
  const file = join(ROOT, '.env');
  if (!existsSync(file)) return {};
  const values = {};
  for (const rawLine of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Z0-9_]+$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

function baseUrl(env) {
  const raw = env.CAMELRUN_BASE_URL?.trim() || CAMELRUN_DEFAULT_BASE_URL;
  const url = new URL(raw);
  const local = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  if (url.protocol !== 'https:' && !local) throw new Error('CAMELRUN_BASE_URL must use HTTPS.');
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

async function main() {
  const env = { ...readDotEnv(), ...process.env };
  const apiKey = env.CAMELRUN_API_KEY?.trim();
  if (!apiKey) {
    console.error(
      'CAMELRUN_API_KEY is not set.\n'
      + 'Create a tenant API key at https://run.camelai.com/console/ and add it to .env\n'
      + '(gitignored, never commit it) or set it in the environment for this command.',
    );
    process.exit(1);
  }
  const base = baseUrl(env);
  const call = async (path, init = {}) => {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
      signal: AbortSignal.timeout(45_000),
    });
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const detail = payload && typeof payload === 'object' && payload.error
        ? (typeof payload.error === 'string' ? payload.error : payload.error.message || payload.error.code || '')
        : '';
      throw new Error(`camelRun answered ${response.status}${detail ? `: ${String(detail).slice(0, 160)}` : ''}`);
    }
    return payload;
  };

  const me = await call('/v2/me');
  console.log(`camelRun tenant: ${me?.name || me?.tenantId || 'connected'}`);
  const config = agentDefinitionConfig({ CAMELRUN_AGENT_MODEL: env.CAMELRUN_AGENT_MODEL });
  const definition = await call(`/v2/definitions/${encodeURIComponent(AGENT_DEFINITION_SLUG)}`, {
    method: 'PUT',
    body: JSON.stringify(config),
  });
  console.log(`Agent definition saved: ${definition?.slug || AGENT_DEFINITION_SLUG} (${AGENT_NAME})`);
  console.log(`Model: ${agentModel({ CAMELRUN_AGENT_MODEL: env.CAMELRUN_AGENT_MODEL }) || 'account default'}`);
  console.log('Each FinanceHub workspace gets its own keyed agent from this definition on first use.');
  console.log('Next, store the same key as a Cloudflare Pages secret (wrangler reads it from stdin):');
  console.log('  npx wrangler pages secret put CAMELRUN_API_KEY --project-name financehub-uk');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'camelRun setup failed');
  process.exit(1);
});
