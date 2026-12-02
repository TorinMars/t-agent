// The switch of a session's backend (lib/backend-switch.js, "Switch" in docs/design/agent-backends.md) with fake dependencies: a row store, a live map and a
// `start` that can be told to fail. No shell, no CLI, no provider.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackendSwitch, errorBody, carryOf } = require('../lib/backend-switch');

function world({ agent = 'claude', backend = null, sessionId = 'sess-1', exists = true, live = { state: 'idle', awaiting: false }, keys = ['deepseek', 'glm'], unavailable = {}, failStarts = [] } = {}) {
  const log = [];
  const row = { agent, backend, agent_session_id: sessionId };
  let liveNow = live;
  let starts = 0;
  const deps = {
    row: (t, id) => (id === 'default' ? { agent: null } : id === 'nope' ? null : row),
    backendConfig: (t, b) => { if (!keys.includes(b)) throw Object.assign(new Error(`${b.toUpperCase()}_KEY_MISSING`), { statusCode: 409, detail: `No ${b} key` }); return b === 'glm' ? { region: 'intl', claudeModel: 'glm-x', codexModel: '' } : {}; },
    pairAvailable: (a, b) => unavailable[`${a}:${b}`] || null,
    live: () => liveNow,
    resumable: () => { log.push('resumable'); return Boolean(row.agent_session_id) && exists; },
    startDir: () => ({ task: { id: 1 } }),
    setBackend: (t, id, b) => { log.push(`set:${b}`); row.backend = b; },
    dropPending: () => log.push('drop'),
    detach: () => { if (!liveNow) return null; log.push('detach'); const old = { old: true }; liveNow = null; return old; },
    endShells: list => log.push(`end:${list.length}`),
    ended: async () => log.push('ended'),
    forget: () => { log.push('forget'); const before = { agent_session_id: row.agent_session_id }; row.agent_session_id = null; return before; },
    restore: (t, id, before) => { log.push('restore'); row.agent_session_id = before.agent_session_id; },
    follow: async () => { log.push('follow'); },
    start: () => { starts += 1; const fail = failStarts.includes(starts); log.push(`start:${row.backend}${fail ? ':fail' : ''}`); if (!fail) liveNow = { state: 'idle', awaiting: false }; return fail ? { startupError: new Error('spawn failed') } : {}; },
  };
  return { sw: createBackendSwitch(deps), row, log };
}
const refused = (promise, code, status) => assert.rejects(promise, error => { assert.equal(error.message, code); if (status) assert.equal(error.statusCode, status); return true; });

test('the options: Official first, both providers with model, key state and region', async () => {
  const { sw } = world({ keys: ['glm'], unavailable: { 'claude:deepseek': { reason: 'CODEX_TOO_OLD', message: 'too old' } } });
  const answer = await sw.options(1, 't1');
  assert.deepEqual({ agent: answer.agent, current: answer.current, state: answer.state, session: answer.session }, { agent: 'claude', current: null, state: 'idle', session: 'resume' });
  assert.deepEqual(answer.options[0], { id: null, label: 'Official', available: true, session: 'resume' });
  assert.deepEqual(answer.options[1], { id: 'deepseek', label: 'DeepSeek', model: 'deepseek-flash[1m]', key_set: false, available: false, reason: 'CODEX_TOO_OLD', message: 'too old', session: 'resume' });
  assert.deepEqual(answer.options[2], { id: 'glm', label: 'GLM', model: 'glm-x', key_set: true, region: 'intl', available: true, session: 'resume' });
});

test('the options for Codex name the Codex model; the state follows the live shell; a session without a file is fresh', async () => {
  const { sw } = world({ agent: 'codex', backend: 'glm', live: { state: 'running', awaiting: false }, exists: false });
  const answer = await sw.options(1, 't1');
  assert.equal(answer.current, 'glm');
  assert.equal(answer.state, 'running');
  assert.equal(answer.session, 'fresh');
  assert.equal(answer.options[1].model, 'deepseek-flash');
  assert.equal(answer.options[2].model, 'glm-5.4');
  assert.equal((await world({ live: { state: 'done', awaiting: true } }).sw.options(1, 't1')).state, 'waiting');
  assert.equal((await world({ live: null }).sw.options(1, 't1')).state, 'idle');
});

test('a terminal that is no Claude or Codex session is refused; an unknown one is 404', async () => {
  const { sw } = world({ agent: 'opencode' });
  await refused(sw.options(1, 't1'), 'INVALID_BACKEND', 400);
  await refused(sw.run(1, 't1', { backend: 'glm' }), 'INVALID_BACKEND', 400);
  await refused(sw.run(1, 'default', { backend: 'glm' }), 'INVALID_BACKEND', 400);
  await refused(world().sw.run(1, 'nope', { backend: 'glm' }), 'TERMINAL_NOT_FOUND', 404);
});

test('every refusal comes before anything is stopped', async () => {
  const cases = [
    [{ keys: [] }, { backend: 'glm' }, 'GLM_KEY_MISSING', 409],
    [{ unavailable: { 'codex:deepseek': { reason: 'CODEX_TOO_OLD', message: 'Codex 0.150.0 is too old for DeepSeek.' } }, agent: 'codex' }, { backend: 'deepseek' }, 'BACKEND_UNAVAILABLE', 409],
    [{ live: { state: 'running', awaiting: false } }, { backend: 'glm' }, 'AGENT_BUSY', 409],
    [{}, { backend: 'bogus' }, 'INVALID_BACKEND', 400],
    [{}, {}, 'INVALID_BACKEND', 400],
    [{}, { backend: 'glm', force: 'yes' }, 'INVALID_FORCE', 400],
  ];
  for (const [setup, body, code, status] of cases) {
    const { sw, row, log } = world(setup);
    await refused(sw.run(1, 't1', body), code, status);
    assert.equal(row.backend, null, code);
    assert.deepEqual(log.filter(entry => /^(set|detach|end|start)/.test(entry)), [], code);
  }
});

test('the refusals carry their detail, reason and state in the route body', async () => {
  const slow = world({ live: { state: 'running', awaiting: false } });
  await assert.rejects(slow.sw.run(1, 't1', { backend: 'glm' }), error => {
    assert.deepEqual(errorBody(error), { error: 'AGENT_BUSY', message: 'Claude is working. Switching stops the current turn.', state: 'running' });
    return true;
  });
  const old = world({ agent: 'codex', unavailable: { 'codex:deepseek': { reason: 'CODEX_TOO_OLD', message: 'too old' } } });
  await assert.rejects(old.sw.run(1, 't1', { backend: 'deepseek' }), error => {
    assert.deepEqual(errorBody(error), { error: 'BACKEND_UNAVAILABLE', message: 'too old', reason: 'CODEX_TOO_OLD' });
    return true;
  });
  assert.deepEqual(errorBody(new Error('SOMETHING')), { error: 'SOMETHING' });
});

test('waiting for an answer counts as busy; force goes through and the answer says what happened', async () => {
  const waiting = world({ live: { state: 'done', awaiting: true } });
  await assert.rejects(waiting.sw.run(1, 't1', { backend: 'glm' }), error => { assert.equal(error.state, 'waiting'); return true; });
  const forced = world({ live: { state: 'running', awaiting: false } });
  assert.deepEqual(await forced.sw.run(1, 't1', { backend: 'glm', force: true }), { terminal_id: 't1', agent: 'claude', backend: 'glm', changed: true, resumed: true });
  assert.equal(forced.row.backend, 'glm');
});

test('a switch in order: the row, the old shell ended and awaited, then the new shell on the new backend', async () => {
  const { sw, log, row } = world();
  const answer = await sw.run(1, 't1', { backend: 'glm' });
  assert.deepEqual(answer, { terminal_id: 't1', agent: 'claude', backend: 'glm', changed: true, resumed: true });
  assert.deepEqual(log.filter(entry => entry !== 'resumable'), ['set:glm', 'drop', 'detach', 'end:1', 'ended', 'start:glm']);
  assert.equal(row.backend, 'glm');
  // back to Official, spelled three ways
  for (const spelled of [null, 'official']) {
    const w = world({ backend: 'deepseek' });
    assert.equal((await w.sw.run(1, 't1', { backend: spelled })).backend, null);
    assert.equal(w.row.backend, null);
    assert.equal(w.log.at(-1), 'start:null');
  }
});

test('the same backend changes nothing, even with a busy shell and no key', async () => {
  for (const [backend, body] of [[null, { backend: null }], [null, { backend: 'official' }], ['glm', { backend: 'glm' }]]) {
    const { sw, log } = world({ backend, keys: [], live: { state: 'running', awaiting: false } });
    assert.deepEqual(await sw.run(1, 't1', body), { terminal_id: 't1', agent: 'claude', backend, changed: false, resumed: false });
    assert.deepEqual(log, []);
  }
});

test('a Codex row without a session id starts fresh; one that binds resumes', async () => {
  const fresh = world({ agent: 'codex', sessionId: null });
  assert.equal((await fresh.sw.run(1, 't1', { backend: 'deepseek' })).resumed, false);
  assert.equal(fresh.row.backend, 'deepseek');
  assert.equal(fresh.log.at(-1), 'start:deepseek');
  const bound = world({ agent: 'codex', sessionId: 'rollout-1' });
  assert.equal((await bound.sw.run(1, 't1', { backend: 'glm' })).resumed, true);
  const missingFile = world({ sessionId: 'sess-1', exists: false });
  assert.equal((await missingFile.sw.run(1, 't1', { backend: 'glm' })).resumed, false);
});

test('a failed start puts the row back, starts a shell on the old backend and says so', async () => {
  const { sw, log, row } = world({ backend: 'deepseek', failStarts: [1] });
  await assert.rejects(sw.run(1, 't1', { backend: 'glm' }), error => {
    assert.equal(error.message, 'BACKEND_SWITCH_FAILED');
    assert.equal(error.statusCode, 500);
    assert.deepEqual(errorBody(error), { error: 'BACKEND_SWITCH_FAILED', message: 'The session could not start on GLM. It is back on DeepSeek.' });
    return true;
  });
  assert.equal(row.backend, 'deepseek');
  assert.deepEqual(log.filter(entry => /^(set|start)/.test(entry)), ['set:glm', 'start:glm:fail', 'set:deepseek', 'start:deepseek']);
});

test('a start that throws, and a failed return, are told as they are', async () => {
  const w = world({ failStarts: [1, 2] });
  await assert.rejects(w.sw.run(1, 't1', { backend: 'deepseek' }), error => {
    assert.equal(error.detail, 'The session could not start on DeepSeek. It could not be started again on Official either.');
    return true;
  });
  assert.equal(w.row.backend, null);
});

test('a terminal with no live shell only changes its row (the next connection starts it)', async () => {
  const { sw, row, log } = world({ live: null });
  assert.deepEqual(await sw.run(1, 't1', { backend: 'glm' }), { terminal_id: 't1', agent: 'claude', backend: 'glm', changed: true, resumed: true });
  assert.equal(row.backend, 'glm');
  assert.deepEqual(log.filter(entry => /^(detach|end|start)/.test(entry)), []);
});

test('how the conversation goes on: Claude resumes, Codex forks onto a provider and starts fresh on Official, no session starts fresh', () => {
  assert.equal(carryOf('claude', null, 'glm', true), 'resume');
  assert.equal(carryOf('claude', 'glm', null, true), 'resume');
  assert.equal(carryOf('codex', null, 'deepseek', true), 'fork');
  assert.equal(carryOf('codex', 'deepseek', 'glm', true), 'fork');
  assert.equal(carryOf('codex', 'glm', null, true), 'fresh');
  assert.equal(carryOf('codex', null, 'glm', false), 'fresh');
});

test('Codex options say what each choice does with the conversation, before the switch', async () => {
  const onGlm = (await world({ agent: 'codex', backend: 'glm' }).sw.options(1, 't1')).options.map(option => option.session);
  assert.deepEqual(onGlm, ['fresh', 'fork', 'resume'], 'Official starts fresh, DeepSeek forks, GLM is the current one');
  const official = (await world({ agent: 'codex' }).sw.options(1, 't1')).options.map(option => option.session);
  assert.deepEqual(official, ['resume', 'fork', 'fork']);
  const none = (await world({ agent: 'codex', exists: false }).sw.options(1, 't1')).options.map(option => option.session);
  assert.deepEqual(none, ['fresh', 'fresh', 'fresh'], 'no conversation yet: everything starts fresh');
});

test('Codex onto a provider forks: the row keeps its id until the copy is bound, the answer says forked; the shell restarts and the row is followed', async () => {
  const { sw, row, log } = world({ agent: 'codex' });
  const answer = await sw.run(1, 't1', { backend: 'glm' });
  assert.deepEqual(answer, { terminal_id: 't1', agent: 'codex', backend: 'glm', changed: true, resumed: true, forked: true });
  assert.equal(row.agent_session_id, 'sess-1');
  assert.equal(log.includes('forget'), false);
  assert.ok(log.indexOf('start:glm') < log.indexOf('follow'), 'the copy is followed after the new shell started');
});

test('Codex back to Official starts a fresh conversation: the session id is forgotten before the new shell; a failed start puts it back', async () => {
  const { sw, row, log } = world({ agent: 'codex', backend: 'glm' });
  const answer = await sw.run(1, 't1', { backend: null });
  assert.deepEqual(answer, { terminal_id: 't1', agent: 'codex', backend: null, changed: true, resumed: false });
  assert.equal(row.agent_session_id, null);
  assert.ok(log.indexOf('forget') < log.indexOf('detach') && log.indexOf('detach') < log.indexOf('start:null'));
  assert.equal(log.includes('follow'), false);

  const failing = world({ agent: 'codex', backend: 'glm', failStarts: [1] });
  await refused(failing.sw.run(1, 't1', { backend: null }), 'BACKEND_SWITCH_FAILED', 500);
  assert.equal(failing.row.agent_session_id, 'sess-1', 'the old thread is the row\'s again');
  assert.equal(failing.row.backend, 'glm');
});

test('Claude answers keep their shape: no forked key', async () => {
  const { sw } = world();
  assert.deepEqual(await sw.run(1, 't1', { backend: 'glm' }), { terminal_id: 't1', agent: 'claude', backend: 'glm', changed: true, resumed: true });
});
