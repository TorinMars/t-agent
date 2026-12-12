// Why a plan limits reading failed (lib/claude-sdk.js `loadLimits`, "States and reasons" in docs/design/plan-usage.md): a fake SDK stands in for the
// real one (no request to Anthropic is made); the error of the usage call is classified into USAGE_NETWORK, USAGE_SIGNED_OUT or USAGE_FAILED.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadLimits, classifyUsageError, USAGE_NETWORK, USAGE_SIGNED_OUT, USAGE_FAILED } = require('../lib/claude-sdk');

// A fake SDK whose usage call answers with `answer()` (a value, or a thrown error); `closed` counts the closed queries.
function fakeSdk(answer) {
  const sdk = { closed: 0 };
  sdk.deps = {
    executable: '/nonexistent/claude',
    loadSdk: async () => ({ query: () => ({ usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => answer(), close() { sdk.closed += 1; } }) }),
  };
  return sdk;
}
const failure = async (answer) => {
  const sdk = fakeSdk(answer);
  const error = await loadLimits({ deps: sdk.deps }).then(() => null, caught => caught);
  assert.equal(sdk.closed, 1, 'the query is closed');
  return error;
};
const plan = { rate_limits_available: true, subscription_type: 'max', rate_limits: { five_hour: { utilization: 4, resets_at: '2026-12-12T18:00:00Z' }, seven_day: { utilization: 42, resets_at: null } } };

test('a working answer gives the 5-hour and 7-day windows', async () => {
  const limits = await loadLimits({ deps: fakeSdk(() => plan).deps });
  assert.deepEqual(limits.map(entry => [entry.id, entry.usedPercent]), [['5h', 4], ['7d', 42]]);
});

test('no plan limits (an API key, a third-party account, an SDK without the call) is an empty answer, not an error', async () => {
  assert.deepEqual(await loadLimits({ deps: fakeSdk(() => ({ rate_limits_available: false, subscription_type: null, rate_limits: null })).deps }), []);
  const old = { executable: '/nonexistent/claude', loadSdk: async () => ({ query: () => ({ close() {} }) }) };
  assert.deepEqual(await loadLimits({ deps: old }), []);
});

test('errors of the usage call: network, signed out, anything else', async () => {
  const cases = [
    [USAGE_NETWORK, ['fetch failed', 'connect ECONNREFUSED 127.0.0.1:7890', 'getaddrinfo ENOTFOUND api.anthropic.com', 'Request timed out', 'socket hang up', 'Request failed with status code 403',
      'API Error: 403 Forbidden', 'HTTP 503 Service Unavailable', 'API Error: 502 Bad Gateway', 'Unexpected token < in JSON at position 0', 'proxy tunnel failed', 'self-signed certificate in certificate chain', 'network error']],
    [USAGE_SIGNED_OUT, ['Not logged in · Please run /login', 'Invalid API key · Please run /login', 'HTTP 401 Unauthorized', 'authentication_error']],
    [USAGE_FAILED, ['exit code 1', 'Query closed before response received', 'something odd', '']],
  ];
  for (const [code, messages] of cases) {
    for (const message of messages) {
      const error = await failure(() => { throw new Error(message); });
      assert.equal(error.code, code, message);
      assert.ok(error instanceof Error);
    }
  }
  // A Node error carries its code.
  assert.equal((await failure(() => { throw Object.assign(new Error('x'), { code: 'ETIMEDOUT' }); })).code, USAGE_NETWORK);
  assert.equal(classifyUsageError(Object.assign(new Error('x'), { code: USAGE_SIGNED_OUT })), USAGE_SIGNED_OUT);
  assert.equal(classifyUsageError(null), USAGE_FAILED);
});

test('a plan account whose answer has no plan limits could not be fetched: network; an answer that is not an object is network too', async () => {
  assert.equal((await failure(() => ({ rate_limits_available: false, subscription_type: 'max', rate_limits: null }))).code, USAGE_NETWORK);
  assert.equal((await failure(() => 'not json')).code, USAGE_NETWORK);
  assert.equal((await failure(() => null)).code, USAGE_NETWORK);
});

test('the message of the error has no URL, credential or long token', async () => {
  const secret = 'sk-ant-oat01-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
  const error = await failure(() => { throw new Error(`fetch failed for https://user:pass@api.anthropic.com/api/oauth/usage?token=${secret} with Authorization: Bearer ${secret}`); });
  assert.equal(error.code, USAGE_NETWORK);
  assert.doesNotMatch(error.message, /sk-ant|user:pass|https?:\/\/|AbCdEf/);
  assert.ok(error.message.length < 240);
});
