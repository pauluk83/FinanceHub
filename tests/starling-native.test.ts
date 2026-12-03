import test from 'node:test';
import assert from 'node:assert/strict';

const globals = globalThis as unknown as {
  window?: unknown;
  financehubShell?: unknown;
  fetch?: unknown;
};

type Call = { url: string; init: RequestInit };

function fakeShellOrigin(origin: string) {
  globals.window = { location: { origin }, addEventListener: () => {}, removeEventListener: () => {} };
  globals.financehubShell = { call: async () => ({}) };
  (globals.window as unknown as { __financehubLocalToken?: string }).__financehubLocalToken = 'launch-secret';
}

function fakeFetch(replies: Record<string, unknown>, calls: Call[]) {
  globals.fetch = async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    const key = Object.keys(replies).find((prefix) => String(url).startsWith(prefix));
    if (!key) return { json: async () => ({ ok: false, error: 'Unknown banking request.' }) };
    const payload = replies[key];
    return { json: async () => payload };
  };
}

test('the bridge is hidden on the hosted build, where no local server exists', async () => {
  fakeShellOrigin('https://financehub-uk.pages.dev');
  const { nativeStarlingBridge } = await import('../app/src/starlingNative.ts');
  assert.equal(nativeStarlingBridge(), null);
});

test('each call goes to the local server with the launch secret and no token in the page', async () => {
  fakeShellOrigin('http://127.0.0.1:51873');
  const calls: Call[] = [];
  fakeFetch({
    '/starling/status': { ok: true, value: { hasToken: false, secureStorage: true } },
    '/starling/token': { ok: true, value: { hasToken: true, secureStorage: true } },
    '/starling/accounts': { ok: true, value: [{ accountUid: 'uid', defaultCategoryUid: 'cat', name: 'Starling', accountType: 'PERSONAL', currency: 'GBP' }] },
    '/starling/transactions': { ok: true, value: [{ feedItemUid: 'f1', amount: { currency: 'GBP', minorUnits: 420 } }] },
    '/starling/balance': { ok: true, value: { currency: 'GBP', clearedPence: 1234, effectivePence: 1200, pendingPence: -34, availablePence: 1200 } },
    '/starling/forget': { ok: true, value: { hasToken: false, secureStorage: true } },
    '/starling/broken': { ok: false, error: 'Starling returned HTTP 401.' },
  }, calls);

  const { nativeStarlingBridge } = await import('../app/src/starlingNative.ts');
  const bridge = nativeStarlingBridge();
  assert.ok(bridge, 'the loopback copy of the app gets a bridge');
  if (!bridge) return;

  const status = await bridge.status();
  assert.deepEqual(status.value, { hasToken: false, secureStorage: true });
  await bridge.saveToken('a'.repeat(40));
  await bridge.forget();
  const accounts = await bridge.accounts();
  assert.equal(accounts.value?.[0]?.name, 'Starling');
  const feed = await bridge.transactions({ accountUid: 'uid', categoryUid: 'cat', min: '2026-11-01', max: '2026-11-30' });
  assert.equal(feed.value?.[0]?.amount?.minorUnits, 420);
  const balance = await bridge.balance({ accountUid: 'uid' });
  assert.equal(balance.value?.clearedPence, 1234);

  for (const call of calls) {
    assert.equal((call.init.headers as Record<string, string>)['X-FinanceHub-Token'], 'launch-secret');
  }
  assert.equal(calls[1].init.method, 'POST');
  assert.deepEqual(JSON.parse(String(calls[1].init.body)), { token: 'a'.repeat(40) }, 'the token goes to the shell, not into storage');
  assert.match(calls[4].url, /^\/starling\/transactions\?/);
  assert.match(calls[4].url, /min=2026-11-01/);
  assert.doesNotMatch(String(calls[4].url), /Bearer/, 'no token is put in a URL');
  assert.match(calls[5].url, /^\/starling\/balance\?accountUid=uid$/);
});

test('a server refusal reaches the screen as the message the shell wrote', async () => {
  fakeShellOrigin('http://127.0.0.1:51873');
  fakeFetch({}, []);
  const { nativeStarlingBridge } = await import('../app/src/starlingNative.ts');
  const result = await nativeStarlingBridge()!.accounts();
  assert.equal(result.ok, false);
  assert.equal(result.error, 'Unknown banking request.');
});
