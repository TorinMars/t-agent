// A failed update check reports UPDATE_CHECK_NETWORK or UPDATE_CHECK_FAILED, ends within a time limit, and keeps the last good result
// ("A check that fails" in docs/design/update-check-and-versions.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { classifyCheckError, withDeadline } = require('../lib/update-check-error');

const filename = require.resolve('../services/update-manager');
const realRequire = createRequire(filename);
const current = require('../VERSION.json');
const manifest = version => ({ ...current, app_version: version });
const failure = (code, details, extra = {}) => Object.assign(new Error(code), { details, ...extra });

test('classifyCheckError: network causes are UPDATE_CHECK_NETWORK, everything else is UPDATE_CHECK_FAILED', () => {
  const network = [
    failure('GIT_FETCH_FAILED', 'code=128 signal=none killed=false\nfatal: unable to access \'https://github.com/o/r.git/\': Could not resolve host: github.com'),
    failure('GIT_FETCH_FAILED', 'code=128 signal=none killed=false\nfatal: unable to access \'https://github.com/o/r.git/\': Failed to connect to github.com port 443 after 75003 ms: Couldn\'t connect to server'),
    failure('GIT_FETCH_FAILED', 'code=unknown signal=SIGTERM killed=true\nCommand failed'),
    failure('GIT_FETCH_FAILED', 'error: RPC failed; curl 18 transfer closed with outstanding read data remaining\nfatal: early EOF'),
    failure('GIT_FETCH_FAILED', 'fatal: unable to access: Proxy CONNECT aborted'),
    failure('VERSION_REQUEST_TIMEOUT'),
    failure('UPDATE_CHECK_TIMEOUT'),
    Object.assign(new Error('getaddrinfo ENOTFOUND raw.githubusercontent.com'), { code: 'ENOTFOUND' }),
    Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:7897'), { code: 'ECONNREFUSED' }),
    Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
  ];
  for (const error of network) assert.equal(classifyCheckError(error).code, 'UPDATE_CHECK_NETWORK', `${error.message}: ${error.details || error.code || ''}`);
  const other = [
    failure('GIT_FETCH_FAILED', 'fatal: unable to access \'https://github.com/o/r.git/\': The requested URL returned error: 403'),
    failure('GIT_FETCH_FAILED', "fatal: couldn't find remote ref refs/heads/nope"),
    failure('GIT_SHOW_FAILED', 'fatal: path VERSION.json does not exist'),
    failure('GITHUB_HTTP_404'),
    failure('VERSION_CACHE_EMPTY'),
    new Error('some text that is not a code'),
    null,
  ];
  for (const error of other) assert.equal(classifyCheckError(error).code, 'UPDATE_CHECK_FAILED', String(error && error.message));
  // The specific cause is kept for the log and the status; a code with its own text keeps its own code.
  assert.equal(classifyCheckError(failure('GIT_FETCH_FAILED', 'killed=true')).cause, 'GIT_FETCH_FAILED');
  assert.deepEqual(classifyCheckError(failure('VERSION_URL_NOT_CONFIGURED')), { code: 'VERSION_URL_NOT_CONFIGURED', cause: 'VERSION_URL_NOT_CONFIGURED' });
  assert.equal(classifyCheckError(failure('INVALID_MANIFEST')).code, 'INVALID_MANIFEST');
});

test('withDeadline: a step that never answers ends with UPDATE_CHECK_TIMEOUT, one that answers or fails keeps its result and clears the timer', async () => {
  await assert.rejects(withDeadline(new Promise(() => {}), 20), error => error.message === 'UPDATE_CHECK_TIMEOUT' && classifyCheckError(error).code === 'UPDATE_CHECK_NETWORK');
  assert.equal(await withDeadline(Promise.resolve('ok'), 5000), 'ok');
  await assert.rejects(withDeadline(Promise.reject(new Error('GIT_FETCH_FAILED')), 5000), /GIT_FETCH_FAILED/);
  // The timer is set with the given limit and cleared at the end.
  const calls = [];
  const fake = { setTimeoutFn: (fn, ms) => { calls.push(['set', ms]); return 7; }, clearTimeoutFn: id => calls.push(['clear', id]) };
  assert.equal(await withDeadline(Promise.resolve(1), 15_000, fake), 1);
  assert.deepEqual(calls, [['set', 15_000], ['clear', 7]]);
});

// update-manager.js in a sandbox, as test/update-restart-pending.test.js does it: the fetch and the manifest request are scripted.
function load({ gitInstall = true, fetch = async () => '', remote = current.app_version, deadlineMs = null, manifestError = null } = {}) {
  const saved = [];
  const fetchCalls = [];
  const realCheckError = require('../lib/update-check-error');
  const mocks = {
    fs: { ...fs, mkdirSync() {}, existsSync: target => (String(target).endsWith(`${path.sep}.git`) ? gitInstall : fs.existsSync(target)) },
    child_process: { execFileSync: () => 'running-commit' },
    https: { get(url, options, callback) {
      const req = new EventEmitter(); req.destroy = () => {};
      setImmediate(() => {
        if (manifestError) return req.emit('error', manifestError);
        const res = new EventEmitter(); res.statusCode = 200; res.headers = {}; res.resume = () => {};
        callback(res); res.emit('data', Buffer.from(JSON.stringify(manifest(remote)))); res.emit('end');
      });
      return req;
    } },
    '../db': { prepare: () => ({ get: () => undefined, run: (...args) => saved.push(args) }) },
    '../config': { gitRemote: 'origin', gitBranch: 'main', updateCheckIntervalMs: 1000, githubVersionUrl: '', githubToken: '', updateRepository: 'TorinMars/t-agent', updateRef: 'main' },
    '../lib/update-check-error': deadlineMs ? { ...realCheckError, withDeadline: (work, ms, options) => realCheckError.withDeadline(work, deadlineMs, options) } : realCheckError,
    '../lib/update-command': { logUpdate() {}, recentLog: () => [], clearLog() {}, runUpdateCommand: async (file, args, options) => {
      if (file !== 'git') return '';
      if (args[0] === 'fetch') { fetchCalls.push({ args, options }); return fetch({ args, options }); }
      if (args[0] === 'show') return JSON.stringify(manifest(remote));
      return '';
    } },
    '../lib/git-update-workspace': { prepareWorkspace: async () => null, trackedChanges: async () => [], dirtyError: () => new Error('WORKTREE_DIRTY') },
  };
  const context = { require: name => mocks[name] || realRequire(name), module: { exports: {} }, __dirname: path.dirname(filename),
    process: { env: {}, platform: process.platform, execPath: process.execPath }, setTimeout: () => ({ unref() {} }), setInterval: () => ({ unref() {} }), console, Buffer, URL, URLSearchParams };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context);
  return { updates: context.module.exports, fetchCalls, setRemote: value => { remote = value; }, setFetch: value => { fetch = value; } };
}

test('The check\'s git fetch has a time limit, no prompt and a low-speed limit', async () => {
  const world = load();
  await world.updates.check({ force: true });
  assert.equal(world.fetchCalls.length, 1);
  const { options } = world.fetchCalls[0];
  assert.ok(options.timeout <= 45_000 && options.timeout >= 30_000, `the fetch ends by itself: ${options.timeout} ms`);
  assert.equal(options.env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(options.env.GIT_HTTP_LOW_SPEED_TIME, '30');
  assert.equal(options.env.GIT_HTTP_LOW_SPEED_LIMIT, '1000');
});

test('A fetch that fails for a network cause reports UPDATE_CHECK_NETWORK and keeps the last good result and its time', async () => {
  const world = load({ remote: '99.0.0' });
  const good = await world.updates.check({ force: true });
  assert.equal(good.status, 'available');
  assert.equal(good.last_good_status, 'available');
  assert.equal(good.last_check_failed_at, null);
  assert.equal(good.error, null);
  world.setFetch(async () => { throw failure('GIT_FETCH_FAILED', 'code=128 signal=none killed=false\nfatal: unable to access \'https://user:secret@github.com/o/r.git/\': Could not resolve host: github.com'); });
  await assert.rejects(world.updates.check({ force: true }), error => error.message === 'UPDATE_CHECK_NETWORK');
  const state = world.updates.publicState();
  assert.equal(state.status, 'failed');
  assert.equal(state.error, 'UPDATE_CHECK_NETWORK');
  assert.equal(state.error_cause, 'GIT_FETCH_FAILED');
  assert.equal(state.error_details, null, 'the output of the command is not in the status');
  assert.ok(!JSON.stringify(state).includes('secret'), 'no credentials in the status');
  assert.equal(state.remote_version, '99.0.0', 'the last good version stays');
  assert.equal(state.last_good_status, 'available');
  assert.equal(state.last_checked_at, good.last_checked_at, 'the time of the last check that worked is not replaced by the failed try');
  assert.ok(state.last_check_failed_at, 'the failed try has its own time');
  // Another cause: UPDATE_CHECK_FAILED.
  world.setFetch(async () => { throw failure('GIT_FETCH_FAILED', "fatal: couldn't find remote ref refs/heads/main"); });
  await assert.rejects(world.updates.check({ force: true }), error => error.message === 'UPDATE_CHECK_FAILED');
  assert.equal(world.updates.publicState().error, 'UPDATE_CHECK_FAILED');
  // The next check that works clears the failure.
  world.setFetch(async () => '');
  const again = await world.updates.check({ force: true });
  assert.equal(again.status, 'available');
  assert.equal(again.error, null);
  assert.equal(again.error_cause, null);
  assert.equal(again.last_check_failed_at, null);
});

test('A fetch that never ends is cut off by the check itself: UPDATE_CHECK_NETWORK, not an endless "checking"', async () => {
  const world = load({ fetch: () => new Promise(() => {}), deadlineMs: 30 });
  await assert.rejects(world.updates.check({ force: true }), error => error.message === 'UPDATE_CHECK_NETWORK');
  const state = world.updates.publicState();
  assert.equal(state.status, 'failed');
  assert.equal(state.error, 'UPDATE_CHECK_NETWORK');
  assert.equal(state.error_cause, 'UPDATE_CHECK_TIMEOUT');
  assert.notEqual(state.status, 'checking');
});

test('Archive install: a connection error of the version request reports UPDATE_CHECK_NETWORK', async () => {
  const world = load({ gitInstall: false, manifestError: Object.assign(new Error('getaddrinfo ENOTFOUND raw.githubusercontent.com'), { code: 'ENOTFOUND' }) });
  await assert.rejects(world.updates.check({ force: true }), error => error.message === 'UPDATE_CHECK_NETWORK');
  assert.equal(world.updates.publicState().error, 'UPDATE_CHECK_NETWORK');
});
