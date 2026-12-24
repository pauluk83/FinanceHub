import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { onRequestPost as chatHandler } from '../functions/api/ai/chat.ts';
import { onRequestPost as guessHandler } from '../functions/api/ai/guess.ts';
import { onRequestPost as briefHandler } from '../functions/api/ai/brief.ts';
import { onRequestPost as resetHandler } from '../functions/api/ai/reset.ts';
import { onRequestGet as statusHandler } from '../functions/api/ai/status.ts';
import {
  AGENT_DEFINITION_SLUG,
  AGENT_INSTRUCTIONS,
  BRIEF_INSTRUCTIONS,
  AGENT_SPEND_LIMIT_USD,
  RUN_SPEND_LIMIT_USD,
  agentKeyFor,
  type CamelRunEnv,
} from '../functions/_lib/camelrun.ts';
import { parseAssistantReply } from '../app/src/ai.ts';
import { parseGuessReply } from '../app/src/aiImport.ts';

interface Seen {
  method: string;
  path: string;
  auth: string;
  body: Record<string, unknown> | null;
}

const SUPABASE_TOKEN = 'sb-test-access-token';
const LOCAL_WORKSPACE = 'local:11111111-2222-3333-4444-555555555555';
const seen: Seen[] = [];
let mockMode: 'ok' | 'unauthorized' | 'failed' | 'deleting' = 'ok';
let baseUrl = '';
let server: http.Server;

before(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: Record<string, unknown> | null = null;
      try {
        body = raw ? JSON.parse(raw) as Record<string, unknown> : null;
      } catch {
        body = null;
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      // Supabase Auth token check (the tests point SUPABASE_URL at this mock).
      if (url.pathname === '/auth/v1/user') {
        if (req.headers.authorization === `Bearer ${SUPABASE_TOKEN}`) send(200, { id: 'test-user', email: 'test@example.com' });
        else send(401, { error: 'invalid_jwt' });
        return;
      }
      if (!url.pathname.startsWith('/v2/')) {
        send(404, { error: { code: 'not_found', message: 'no route' } });
        return;
      }
      seen.push({
        method: req.method ?? '',
        path: url.pathname + url.search,
        auth: String(req.headers.authorization ?? ''),
        body,
      });
      if (mockMode === 'unauthorized') {
        send(401, { error: { code: 'invalid_api_key', message: 'bad key' } });
        return;
      }
      if (url.pathname === '/v2/me') {
        send(200, { tenantId: 'tnt_test', name: 'FinanceHub test', balanceUsd: 1 });
        return;
      }
      if (url.pathname.startsWith('/v2/definitions/')) {
        send(200, { slug: url.pathname.split('/').pop(), config: body });
        return;
      }
      if (url.pathname === '/v2/runs') {
        if (body?.instructions === BRIEF_INSTRUCTIONS) {
          send(200, {
            id: 'run_brief',
            status: 'completed',
            text: 'You have £750.00 safe to spend before PIP on 20/11/2026. The £200.00 rent bill is due on 15/11/2026.',
          });
          return;
        }
        send(200, {
          id: 'run_guess',
          status: 'completed',
          text: JSON.stringify({
            merchants: [{ key: 'TESCO STORES', category: 'Food', tags: ['groceries'], account: '' }],
            note: 'Labelled.',
          }),
        });
        return;
      }
      if (req.method === 'PUT' && /^\/v2\/agents\/[^/]+$/.test(url.pathname)) {
        if (mockMode === 'deleting') {
          send(409, { error: { code: 'agent_deleting', message: 'Agent is being deleted' } });
          return;
        }
        send(200, {
          id: 'agent_test',
          key: decodeURIComponent(url.pathname.split('/').pop() ?? ''),
          agentToken: 'agt_tok_test',
        });
        return;
      }
      if (req.method === 'POST' && /^\/v2\/agents\/[^/]+\/runs$/.test(url.pathname)) {
        if (mockMode === 'failed') {
          send(200, { id: 'run_failed', status: 'failed', error: { code: 'spend_limit_exceeded', message: 'limit' } });
          return;
        }
        send(200, {
          id: 'run_chat',
          status: 'completed',
          text: JSON.stringify({
            reply: 'Current holds £61.16.',
            actions: [{ type: 'add', entity: 'bill', fields: { name: 'Water', amountPence: 3450, dueDay: 12 } }],
          }),
        });
        return;
      }
      if (req.method === 'DELETE' && /^\/v2\/agents\/[^/]+$/.test(url.pathname)) {
        send(202, {
          object: 'agent_deletion',
          agentId: 'agent_test',
          status: 'deleting',
        });
        return;
      }
      // After an accepted deletion the agent key is gone; the function polls GET for this 404.
      send(404, { error: { code: 'not_found', message: 'no route' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('mock server has no port');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const env = (extra: Partial<CamelRunEnv> = {}): CamelRunEnv => ({
  CAMELRUN_API_KEY: 'cr_live_test.secret',
  CAMELRUN_BASE_URL: baseUrl,
  SUPABASE_URL: baseUrl,
  SUPABASE_ANON_KEY: 'sb_publishable_test',
  ...extra,
});

const AUTH = { Authorization: `Bearer ${SUPABASE_TOKEN}` };

function post(path: string, body: unknown, headers: Record<string, string> = AUTH): Request {
  return new Request(`https://financehub-uk.pages.dev${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://financehub-uk.pages.dev',
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

test('the workspace agent key is deterministic and carries no personal data', async () => {
  const first = await agentKeyFor('user:8f0c0b4e-85d9-4f8a-a6b5-1e4f8b2e9c11');
  const again = await agentKeyFor('user:8f0c0b4e-85d9-4f8a-a6b5-1e4f8b2e9c11');
  const other = await agentKeyFor(LOCAL_WORKSPACE);
  assert.equal(first, again);
  assert.notEqual(first, other);
  assert.match(first, /^financehub-[0-9a-f]{24}$/);
  assert.doesNotMatch(first, /8f0c0b4e/);
});

test('a signed-in chat call verifies the session, upserts the definition and workspace agent, then runs it', async () => {
  seen.length = 0;
  const request = post('/api/ai/chat', {
    workspace: 'user:test-user',
    question: 'How much is left in Current?',
    snapshot: { accounts: [{ name: 'Current', openingPence: 6116 }], asOfDate: '2026-12-20' },
  });
  const response = await chatHandler({ request, env: env() });
  assert.equal(response.status, 200);
  const payload = await response.json() as { text: string; agent: string };
  assert.equal(payload.agent, 'FinanceHub budget assistant');

  const parsed = parseAssistantReply(payload.text);
  assert.equal(parsed.reply, 'Current holds £61.16.');
  assert.equal(parsed.actions.length, 1);
  assert.equal(parsed.actions[0].type, 'add');
  assert.equal(parsed.actions[0].entity, 'bill');
  assert.match(AGENT_INSTRUCTIONS, /holidays/);
  assert.match(AGENT_INSTRUCTIONS, /Never say you cannot access part of the budget/);

  const key = await agentKeyFor('user:test-user');
  assert.deepEqual(seen.map((entry) => `${entry.method} ${entry.path}`), [
    `PUT /v2/definitions/${AGENT_DEFINITION_SLUG}`,
    `PUT /v2/agents/${key}`,
    `POST /v2/agents/${key}/runs`,
  ]);
  for (const entry of seen) assert.equal(entry.auth, 'Bearer cr_live_test.secret');

  const definition = seen[0].body as Record<string, unknown>;
  assert.equal(definition.instructions, AGENT_INSTRUCTIONS);
  assert.equal(definition.spendLimitUsd, AGENT_SPEND_LIMIT_USD);
  assert.equal('model' in definition, false, 'the account default model is used unless one is set');

  assert.deepEqual(seen[1].body, { definition: AGENT_DEFINITION_SLUG });

  const run = seen[2].body as Record<string, unknown>;
  assert.equal(run.wait, true);
  assert.equal(run.whileRunning, 'queue');
  assert.equal(run.spendLimitUsd, RUN_SPEND_LIMIT_USD);
  assert.equal(typeof run.idempotencyKey, 'string');
  assert.equal('actor' in run, false);
  const prompt = String(run.prompt);
  assert.match(prompt, /How much is left in Current\?/);
  assert.match(prompt, /Current/);
  assert.match(prompt, /6116/);
});

test('an account workspace must prove its sign-in and cannot be spoofed', async () => {
  seen.length = 0;
  const body = { workspace: 'user:test-user', question: 'Hello?', snapshot: { accounts: [] } };

  const anonymous = await chatHandler({
    request: post('/api/ai/chat', body, {}),
    env: env(),
  });
  assert.equal(anonymous.status, 401);
  assert.match((await anonymous.json() as { error: string }).error, /sign in/i);

  const badToken = await chatHandler({
    request: post('/api/ai/chat', body, { Authorization: 'Bearer wrong-token' }),
    env: env(),
  });
  assert.equal(badToken.status, 401);
  assert.match((await badToken.json() as { error: string }).error, /expired/i);

  const spoofed = await chatHandler({
    request: post('/api/ai/chat', { ...body, workspace: 'user:someone-else' }),
    env: env(),
  });
  assert.equal(spoofed.status, 403);
  assert.match((await spoofed.json() as { error: string }).error, /does not match/i);
  assert.equal(seen.length, 0, 'rejected calls never reach camelRun');
});

test('a local workspace chats with its random device key and no account sign-in', async () => {
  seen.length = 0;
  const response = await chatHandler({
    request: post('/api/ai/chat', { workspace: LOCAL_WORKSPACE, question: 'Local check?', snapshot: { accounts: [] } }, {}),
    env: env(),
  });
  assert.equal(response.status, 200);
  const key = await agentKeyFor(LOCAL_WORKSPACE);
  assert.deepEqual(seen.map((entry) => `${entry.method} ${entry.path}`), [
    `PUT /v2/definitions/${AGENT_DEFINITION_SLUG}`,
    `PUT /v2/agents/${key}`,
    `POST /v2/agents/${key}/runs`,
  ]);
});

test('a configured model overrides the stateless guess run and the shared definition', async () => {
  seen.length = 0;
  const response = await guessHandler({
    request: post('/api/ai/guess', {
      workspace: 'user:test-user',
      system: 'Label merchants. Reply with JSON only.',
      user: JSON.stringify({ merchants: [{ key: 'TESCO STORES', example: 'TESCO STORES 3932', rows: 2 }] }),
    }),
    env: env({ CAMELRUN_AGENT_MODEL: 'azure/gpt-6-luna' }),
  });
  assert.equal(response.status, 200);
  const payload = await response.json() as { text: string };
  const guess = parseGuessReply(payload.text, { categories: ['Food'], accounts: ['Current'] });
  assert.ok(guess);
  assert.equal(guess.merchants[0].category, 'Food');

  assert.equal(seen.length, 1);
  assert.equal(seen[0].method, 'POST');
  assert.equal(seen[0].path, '/v2/runs');
  const body = seen[0].body as Record<string, unknown>;
  assert.equal(body.model, 'azure/gpt-6-luna');
  assert.equal(body.instructions, 'Label merchants. Reply with JSON only.');
  assert.match(String(body.input), /TESCO STORES/);
  assert.equal(body.maxSteps, 1);

  seen.length = 0;
  const chat = await chatHandler({
    request: post('/api/ai/chat', { workspace: 'user:test-user', question: 'Summary?', snapshot: { accounts: [] } }),
    env: env({ CAMELRUN_AGENT_MODEL: 'azure/gpt-6-luna' }),
  });
  assert.equal(chat.status, 200);
  assert.equal((seen[0].body as Record<string, unknown>).model, 'azure/gpt-6-luna');
  assert.deepEqual(seen[1].body, { definition: AGENT_DEFINITION_SLUG, model: 'azure/gpt-6-luna' });
});

test('clearing a conversation deletes that workspace agent and waits for the async key release', async () => {
  seen.length = 0;
  const response = await resetHandler({
    request: post('/api/ai/reset', { workspace: 'user:test-user' }),
    env: env(),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  const key = await agentKeyFor('user:test-user');
  assert.deepEqual(seen.map((entry) => `${entry.method} ${entry.path}`), [
    `DELETE /v2/agents/${key}`,
    `GET /v2/agents/${key}`,
  ]);
});

test('a conversation still being deleted gets a clear retry message', async () => {
  mockMode = 'deleting';
  const response = await chatHandler({
    request: post('/api/ai/chat', { workspace: 'user:test-user', question: 'Hello?', snapshot: { accounts: [] } }),
    env: env(),
  });
  mockMode = 'ok';
  assert.equal(response.status, 409);
  assert.match((await response.json() as { error: string }).error, /still being cleared/i);
});

test('status reports not set up without a key and checks camelRun when live', async () => {
  seen.length = 0;
  const notReady = await statusHandler({
    request: new Request('https://financehub-uk.pages.dev/api/ai/status', { headers: { Origin: 'https://financehub-uk.pages.dev' } }),
    env: { CAMELRUN_API_KEY: '', CAMELRUN_BASE_URL: baseUrl },
  });
  assert.equal(notReady.status, 200);
  const off = await notReady.json() as Record<string, unknown>;
  assert.equal(off.ready, false);
  assert.equal(off.provider, 'camelRun');
  assert.equal(off.definition, AGENT_DEFINITION_SLUG);
  assert.equal(seen.length, 0, 'checking configuration alone never calls camelRun');

  const live = await statusHandler({
    request: new Request('https://financehub-uk.pages.dev/api/ai/status?live=1', { headers: { Origin: 'https://financehub-uk.pages.dev' } }),
    env: env(),
  });
  assert.equal(live.status, 200);
  const on = await live.json() as Record<string, unknown>;
  assert.equal(on.ready, true);
  assert.equal(on.reachable, true);
  assert.equal(seen.at(-1)?.path, '/v2/me');
});

test('missing key, foreign origin and upstream failures get safe errors', async () => {
  seen.length = 0;
  const noKey = await chatHandler({
    request: post('/api/ai/chat', { workspace: 'user:test-user', question: 'Hello?', snapshot: {} }),
    env: { CAMELRUN_API_KEY: '', CAMELRUN_BASE_URL: baseUrl, SUPABASE_URL: baseUrl, SUPABASE_ANON_KEY: 'sb_publishable_test' },
  });
  assert.equal(noKey.status, 503);
  assert.match((await noKey.json() as { error: string }).error, /not set up/i);

  const foreign = await chatHandler({
    request: post(
      '/api/ai/chat',
      { workspace: 'user:test-user', question: 'Hello?', snapshot: {} },
      { Origin: 'https://evil.example', ...AUTH },
    ),
    env: env(),
  });
  assert.equal(foreign.status, 403);
  assert.match((await foreign.json() as { error: string }).error, /did not come from FinanceHub/i);
  assert.equal(seen.length, 0, 'a foreign origin never reaches camelRun');

  mockMode = 'unauthorized';
  const denied = await statusHandler({
    request: new Request('https://financehub-uk.pages.dev/api/ai/status?live=1', { headers: { Origin: 'https://financehub-uk.pages.dev' } }),
    env: env(),
  });
  assert.equal(denied.status, 502);
  assert.match((await denied.json() as { error: string }).error, /could not sign in to camelRun/i);

  mockMode = 'failed';
  const failed = await chatHandler({
    request: post('/api/ai/chat', { workspace: 'user:test-user', question: 'Hello?', snapshot: {} }),
    env: env(),
  });
  assert.equal(failed.status, 429);
  assert.match((await failed.json() as { error: string }).error, /credit|busy/i);
  mockMode = 'ok';
});

test('the brief endpoint makes one stateless money-brief run with no conversation or actions', async () => {
  seen.length = 0;
  const response = await briefHandler({
    request: post('/api/ai/brief', {
      workspace: 'user:test-user',
      snapshot: { accounts: [{ name: 'Current' }], safeToSpend: { availablePence: 75_000 }, bills: [{ name: 'Rent', amountPence: 20_000 }] },
      localBrief: { items: [{ id: 'safe-to-spend', title: '£750.00 safe to spend' }] },
    }),
    env: env(),
  });
  assert.equal(response.status, 200);
  const payload = await response.json() as { text: string };
  assert.match(payload.text, /safe to spend/i);

  assert.equal(seen.length, 1);
  assert.equal(seen[0].method, 'POST');
  assert.equal(seen[0].path, '/v2/runs');
  assert.equal(seen[0].auth, 'Bearer cr_live_test.secret');
  const body = seen[0].body as Record<string, unknown>;
  assert.equal(body.instructions, BRIEF_INSTRUCTIONS);
  assert.equal(body.maxSteps, 1);
  assert.equal(body.spendLimitUsd, RUN_SPEND_LIMIT_USD, 'the automatic brief has the same per-run cap as chat');
  assert.equal('prompt' in body, false, 'the brief is never added to a saved conversation');
  assert.match(String(body.input), /75000/);
  assert.match(String(body.input), /Local money brief already shown to the owner/);
});

test('a local workspace can ask for a brief and an invalid brief request still fails cleanly', async () => {
  seen.length = 0;
  const local = await briefHandler({
    request: post('/api/ai/brief', {
      workspace: LOCAL_WORKSPACE,
      snapshot: { accounts: [], safeToSpend: { availablePence: 0 } },
    }, {}),
    env: env({ CAMELRUN_AGENT_MODEL: 'azure/gpt-6-luna' }),
  });
  assert.equal(local.status, 200);
  assert.equal((seen[0].body as Record<string, unknown>).model, 'azure/gpt-6-luna');

  seen.length = 0;
  const missing = await briefHandler({
    request: post('/api/ai/brief', { workspace: 'user:test-user' }),
    env: env(),
  });
  assert.equal(missing.status, 400);
  assert.equal(seen.length, 0);
});

test('a whole-budget snapshot larger than the old 500 KB limit is accepted', async () => {
  seen.length = 0;
  const response = await chatHandler({
    request: post('/api/ai/chat', {
      workspace: LOCAL_WORKSPACE,
      question: 'What holidays are booked?',
      snapshot: { accounts: [], padding: 'x'.repeat(600_000) },
    }, {}),
    env: env(),
  });
  assert.equal(response.status, 200);
  assert.equal(seen.length, 3);
  const prompt = String((seen[2].body as Record<string, unknown>).prompt);
  assert.match(prompt, /What holidays are booked\?/);
  assert.match(prompt, /x{1000}/, 'the full snapshot reaches camelRun');
});

test('invalid AI requests are refused before calling camelRun', async () => {
  seen.length = 0;
  const missingQuestion = await chatHandler({
    request: post('/api/ai/chat', { workspace: 'user:test-user', snapshot: {} }),
    env: env(),
  });
  assert.equal(missingQuestion.status, 400);

  const badWorkspace = await guessHandler({
    request: post('/api/ai/guess', { workspace: 'user with spaces', system: 'x', user: 'y' }),
    env: env(),
  });
  assert.equal(badWorkspace.status, 400);

  const missingSnapshot = await chatHandler({
    request: post('/api/ai/chat', { workspace: 'user:test-user', question: 'Hello?' }),
    env: env(),
  });
  assert.equal(missingSnapshot.status, 400);
  assert.equal(seen.length, 0);
});
