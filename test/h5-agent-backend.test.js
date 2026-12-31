// The page side of agent backends (scripts/h5-shell/agent-backend.mjs, "Agent backends" in docs/design/agent-backends.md): the backend of a row for any
// agent, the create and resume bodies, the capabilities, the refusals, the Switch dialog state and the settings card of each backend.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'agent-backend.mjs')).href);
const loadOld = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'claude-backend.mjs')).href);

test('a row names a backend for any agent and any known id; Official and unknown ids name none', async () => {
  const { backendOf, badgeOf, tagOf, CHOICES } = await load();
  assert.deepEqual([...CHOICES], ['official', 'deepseek', 'glm']);
  assert.equal(backendOf({ backend: 'glm', agent: 'claude' }), 'glm');
  assert.equal(badgeOf({ backend: 'glm' }), 'GLM');
  assert.equal(badgeOf({ backend: 'deepseek' }), 'DeepSeek');
  assert.equal(tagOf({ backend: 'deepseek' }), 'DS');
  assert.equal(tagOf({ backend: 'glm' }), 'GLM');
  assert.equal(tagOf({ backend: 'official' }), '');
  for (const row of [null, undefined, {}, { backend: 'official' }, { backend: 'other' }, { backend: null }, { backend: 5 }, { backend: 'toString' }]) { assert.equal(backendOf(row), null); assert.equal(badgeOf(row), ''); }
});

test('the captions name the agent and the provider', async () => {
  const { BACKENDS } = await load();
  assert.equal(BACKENDS.glm.via.claude, 'Claude Code through the GLM API');
  assert.equal(BACKENDS.glm.via.codex, undefined, 'only Claude has a backend caption');
  assert.equal(BACKENDS.deepseek.via.claude, 'Claude Code through the DeepSeek API');
});

test('createOptions: Official sends no backend; a plain terminal never does', async () => {
  const { createOptions } = await load();
  assert.deepEqual(createOptions('claude', 'official'), { agent: 'claude' });
  assert.deepEqual(createOptions('claude', undefined), { agent: 'claude' });
  assert.deepEqual(createOptions('claude', 'glm'), { agent: 'claude', backend: 'glm' });
  assert.deepEqual(createOptions('claude', 'deepseek'), { agent: 'claude', backend: 'deepseek' });
  assert.deepEqual(createOptions('codex', 'deepseek'), { agent: 'codex' }, 'an agent that is gone has no backend');
  assert.deepEqual(createOptions('opencode', 'glm'), { agent: 'opencode' }, 'an agent that is gone has no backend');
  assert.deepEqual(createOptions('claude', 'bogus'), { agent: 'claude' });
});

test('resumeOptions continues on the backend the session last ran on', async () => {
  const { resumeOptions } = await load();
  assert.deepEqual(resumeOptions('claude', { id: 's1', backend: 'glm' }), { agent: 'claude', session_id: 's1', backend: 'glm' });
  assert.deepEqual(resumeOptions('claude', { id: 's3' }), { agent: 'claude', session_id: 's3' });
  assert.deepEqual(resumeOptions('codex', { id: 's2', backend: 'deepseek' }), { agent: 'codex', session_id: 's2' }, 'an agent that is gone has no backend');
  assert.deepEqual(resumeOptions('claude', { id: 's4', backend: 'official' }), { agent: 'claude', session_id: 's4' });
});

test('capabilities and what an engine runs', async () => {
  const { capabilityOf, SWITCH_CAPABILITY, pairRuns, switchRuns } = await load();
  assert.equal(capabilityOf('claude', 'deepseek'), 'terminal:claude-backend');
  assert.equal(capabilityOf('claude', 'glm'), 'terminal:backend:claude:glm');
  assert.equal(SWITCH_CAPABILITY, 'terminal:backend-switch');
  const local = { key: 'local' };
  const old = { key: 'remote:1', capabilities: ['terminal:claude-backend'] };
  const fresh = { key: 'remote:2', capabilities: ['terminal:claude-backend', 'terminal:backend:claude:glm', 'terminal:backend-switch'] };
  assert.equal(pairRuns(local, 'claude', 'glm'), true);
  assert.equal(pairRuns(old, 'claude', 'deepseek'), true);
  assert.equal(pairRuns(old, 'claude', 'glm'), false);
  assert.equal(pairRuns(fresh, 'claude', 'glm'), true);
  assert.equal(pairRuns({ key: 'remote:3' }, 'claude', 'glm'), false, 'not read yet: the row waits');
  assert.equal(pairRuns({ key: 'remote:3' }, 'claude', 'official'), true, 'Official needs nothing');
  assert.equal(pairRuns(null, 'claude', 'deepseek'), false);
  assert.equal(switchRuns(local), true);
  assert.equal(switchRuns(old), false);
  assert.equal(switchRuns(fresh), true);
  assert.equal(switchRuns(null), false);
});

test('the refusals of the server are told apart by their code', async () => {
  const { keyMissingBackend, failureText, errorCode } = await load();
  assert.equal(keyMissingBackend({ status: 409, data: { error: 'GLM_KEY_MISSING', message: 'x' }, message: 'translated' }), 'glm');
  assert.equal(keyMissingBackend({ message: 'DEEPSEEK_KEY_MISSING' }), 'deepseek');
  assert.equal(keyMissingBackend({ data: { error: 'OTHER_KEY_MISSING' } }), null);
  assert.equal(keyMissingBackend({ data: { error: 'TASK_ARCHIVED' } }), null);
  assert.equal(keyMissingBackend(null), null);
  assert.equal(errorCode({ data: { error: 'AGENT_BUSY' }, message: 'm' }), 'AGENT_BUSY');
  assert.match(failureText({ data: { error: 'BACKEND_MISMATCH' } }), /another backend/);
  assert.match(failureText({ data: { error: 'CLAUDE_BACKEND_UNSUPPORTED' } }), /Claude on another backend/);
  assert.match(failureText({ data: { error: 'BACKEND_UNSUPPORTED' } }), /run this backend/);
  assert.match(failureText({ data: { error: 'BACKEND_SWITCH_UNSUPPORTED' } }), /switch its backend/);
  assert.equal(failureText({ data: { error: 'AGENT_BUSY', state: 'running' } }), 'The agent is working. Switching stops the current turn.');
  assert.equal(failureText({ data: { error: 'AGENT_BUSY', message: 'Busy now.' } }), 'Busy now.');
  assert.equal(failureText({ data: { error: 'BACKEND_SWITCH_FAILED', message: 'The session could not start on GLM. It is back on DeepSeek.' } }), 'The session could not start on GLM. It is back on DeepSeek.');
  assert.equal(failureText({ data: { error: 'BACKEND_UNAVAILABLE', reason: 'CLAUDE_TOO_OLD' } }), null, 'no message: the caller decides');
  assert.equal(failureText({ data: { error: 'NOPE' } }), null);
});

const INFO = {
  agent: 'claude', current: 'deepseek', state: 'idle', session: 'resume',
  options: [
    { id: null, label: 'Official', available: true },
    { id: 'deepseek', label: 'DeepSeek', model: 'deepseek-flash[1m]', key_set: true, available: true },
    { id: 'glm', label: 'GLM', model: 'glm-5.4[1m]', key_set: false, region: 'cn', available: true },
  ],
};

test('switchState: what the dialog may do and what it sends', async () => {
  const { switchState } = await load();
  assert.deepEqual(switchState(INFO, undefined), { canSwitch: false, working: false, label: 'Switch', body: { backend: null } }, 'nothing picked');
  assert.equal(switchState(INFO, 'deepseek').canSwitch, false, 'the current backend');
  assert.equal(switchState(INFO, 'glm').canSwitch, false, 'a provider without a key');
  assert.deepEqual(switchState(INFO, null), { canSwitch: true, working: false, label: 'Switch', body: { backend: null } });
  assert.deepEqual(switchState(INFO, 'official').body, { backend: null });
  const keyed = { ...INFO, options: INFO.options.map(o => (o.id === 'glm' ? { ...o, key_set: true } : o)) };
  assert.deepEqual(switchState(keyed, 'glm'), { canSwitch: true, working: false, label: 'Switch', body: { backend: 'glm' } });
  const off = { ...keyed, options: keyed.options.map(o => (o.id === 'glm' ? { ...o, available: false, reason: 'CLAUDE_TOO_OLD', message: 'Too old.' } : o)) };
  assert.equal(switchState(off, 'glm').canSwitch, false, 'an unavailable option');
  assert.equal(switchState(INFO, 'nope').canSwitch, false, 'an id the answer does not list');
  assert.equal(switchState(null, 'glm').canSwitch, false);
  // Official is the current backend of a session that has none.
  const official = { ...INFO, current: null };
  assert.equal(switchState(official, null).canSwitch, false);
  assert.equal(switchState(official, 'deepseek').canSwitch, true);
});

test('switchState: a working agent needs "Stop and switch" and force', async () => {
  const { switchState } = await load();
  for (const state of ['running', 'waiting']) {
    assert.deepEqual(switchState({ ...INFO, state }, null), { canSwitch: true, working: true, label: 'Stop and switch', body: { backend: null, force: true } }, state);
  }
  assert.equal(switchState(INFO, null, 'running').working, true, 'the page\'s newer activity state wins');
  assert.equal(switchState({ ...INFO, state: 'running' }, null, 'idle').working, false);
  assert.equal(switchState({ ...INFO, state: 'done' }, null).working, false);
  assert.equal('force' in switchState(INFO, null).body, false);
});

test('optionNote: the line under an option', async () => {
  const { optionNote } = await load();
  assert.equal(optionNote({ id: 'deepseek', model: 'deepseek-flash', key_set: true, available: true }, 'K01'), 'deepseek-flash · key saved');
  assert.equal(optionNote({ id: 'glm', model: 'glm-5.4', key_set: false, available: true }, 'K01'), 'No key yet');
  assert.equal(optionNote({ id: 'glm', available: false }, 'K01'), 'K01 needs an update first');
  assert.equal(optionNote({ id: 'deepseek', available: false, reason: 'CLAUDE_TOO_OLD', message: 'Claude Code 2.0.0 is too old for DeepSeek. Update Claude Code to 2.1.0 or newer.' }, 'K01'), 'Claude Code 2.0.0 is too old for DeepSeek. Update Claude Code to 2.1.0 or newer.');
  assert.equal(optionNote({ id: null, label: 'Official', available: true }, 'K01'), 'Your own login');
  assert.equal(optionNote(null, 'K01'), '');
});

const GLM = {
  keySet: false, keySource: null, region: 'cn',
  claude: { model: 'glm-5.4[1m]', small_model: 'glm-5.3-flash[1m]', default_model: 'glm-5.4[1m]', default_small_model: 'glm-5.3-flash[1m]' },
};

test('the settings card: key line, Save and Clear key for each backend', async () => {
  const { cardState, emptyDraft, saveBody } = await load();
  assert.deepEqual(emptyDraft(GLM), { key: '', planKey: '', region: 'cn', claudeModel: '', claudeSmall: '' }, 'defaults show as placeholders, the fields stay empty');
  const own = { ...GLM, keySet: true, keySource: 'own', region: 'intl', claude: { ...GLM.claude, model: 'glm-5-turbo' } };
  assert.deepEqual(emptyDraft(own), { key: '', planKey: '', region: 'intl', claudeModel: 'glm-5-turbo', claudeSmall: '' });
  assert.equal(cardState(GLM, emptyDraft(GLM)).line, 'none');
  assert.equal(cardState({ ...GLM, keySet: true, keySource: 'translator' }, emptyDraft(GLM)).line, 'translator');
  assert.equal(cardState(own, emptyDraft(own)).line, 'own');
  assert.equal(cardState(own, emptyDraft(own)).canClear, true);
  assert.equal(cardState({ ...own, keySource: 'translator' }, emptyDraft(own)).canClear, false);
  assert.equal(cardState(own, emptyDraft(own)).changed, false, 'Save is off until something changes');
  assert.equal(cardState(GLM, { ...emptyDraft(GLM), key: ' k ' }).changed, true);
  assert.equal(cardState(GLM, { ...emptyDraft(GLM), region: 'intl' }).changed, true, 'the region');
  assert.equal(cardState(GLM, { ...emptyDraft(GLM), claudeSmall: 'glm-5-turbo' }).changed, true);
  assert.equal(cardState(own, { ...emptyDraft(own), claudeModel: '' }).changed, true, 'emptying a model changes it back to the default');
  // The Coding Plan key (GLM): its own line, Clear and body; a typed key turns Save on; DeepSeek never sends it.
  const plan = { ...GLM, codingPlanKeySet: true, codingPlanKeySource: 'own' };
  assert.equal(cardState(plan, emptyDraft(plan)).line, 'plan');
  assert.deepEqual([cardState(plan, emptyDraft(plan)).canClearPlan, cardState(plan, emptyDraft(plan)).canClear], [true, false]);
  assert.equal(cardState({ ...plan, keySet: true, keySource: 'own' }, emptyDraft(plan)).line, 'plan', 'both keys: the line names the one Claude uses');
  assert.equal(cardState(GLM, emptyDraft(GLM)).canClearPlan, false);
  assert.equal(cardState(GLM, { ...emptyDraft(GLM), planKey: ' p ' }).changed, true);
  assert.equal(cardState(plan, emptyDraft(plan)).changed, false);
  assert.deepEqual(saveBody('glm', { key: '', planKey: ' p ', region: '', claudeModel: '', claudeSmall: '' }), { backend: 'glm', coding_plan_key: 'p', claude_model: '', claude_small_model: '' });
  assert.deepEqual(saveBody('deepseek', { key: '', planKey: 'p', region: '', claudeModel: '', claudeSmall: '' }), { backend: 'deepseek', claude_model: '', claude_small_model: '' });
  assert.equal(cardState(null, { key: '', region: '', claudeModel: '', claudeSmall: '' }).line, 'none');
  assert.deepEqual(saveBody('glm', { key: ' k ', region: 'intl', claudeModel: ' m ', claudeSmall: '' }), { backend: 'glm', api_key: 'k', region: 'intl', claude_model: 'm', claude_small_model: '' });
  assert.deepEqual(saveBody('deepseek', { key: '  ', region: '', claudeModel: '', claudeSmall: '' }), { backend: 'deepseek', claude_model: '', claude_small_model: '' }, 'an empty key keeps the saved one; DeepSeek has no region');
});

test('the old module keeps its names and shapes', async () => {
  const old = await loadOld();
  assert.deepEqual(Object.keys(old.BACKENDS), ['deepseek']);
  assert.equal(old.BACKENDS.deepseek.row, 'Claude · DeepSeek');
  assert.equal(old.CAPABILITY, 'terminal:claude-backend');
  assert.deepEqual(old.createOptions('deepseek'), { agent: 'claude', backend: 'deepseek' });
  assert.deepEqual(old.createOptions('codex', 'glm'), { agent: 'codex' }, 'an agent that is gone has no backend');
  assert.deepEqual(old.createOptions('claude', 'official'), { agent: 'claude' });
  assert.equal(old.backendOf({ backend: 'glm' }), 'glm', 'a GLM row is named now');
  assert.deepEqual(old.resumeOptions('codex', { id: 'c', backend: 'deepseek' }), { agent: 'codex', session_id: 'c' }, 'the old rule: only a Claude session carries its backend');
  assert.deepEqual(old.resumeOptions('claude', { id: 'c', backend: 'glm' }), { agent: 'claude', session_id: 'c' });
  for (const name of ['isBackendMismatch', 'MISMATCH_TEXT', 'UNSUPPORTED_TEXT', 'backendRuns', 'keyMissingBackend', 'failureText', 'emptyDraft', 'cardState', 'saveBody']) assert.ok(name in old, name);
});
