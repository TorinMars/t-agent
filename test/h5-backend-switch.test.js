// The decision of the Switch backend dialog (scripts/h5-shell/backend-switch.mjs): the page's activity in the words of switchState, a provider the engine cannot
// run marked unavailable, and the request body, the same for the button and for h5.js.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/backend-switch.mjs');
const INFO = {
  agent: 'claude', current: null, state: 'idle', session: 'resume',
  options: [
    { id: null, label: 'Official', available: true },
    { id: 'deepseek', label: 'DeepSeek', model: 'deepseek-flash', key_set: true, available: true },
    { id: 'glm', label: 'GLM', model: 'glm-5.4', key_set: false, available: true },
  ],
};
const dialog = (extra = {}) => ({ sourceKey: 'local', taskId: '1', terminalId: 'c1', info: INFO, blocked: [], picked: 'official', busyState: '', ...extra });

test('activityOf maps the feed to running, waiting or idle, and says nothing when the feed does not know the terminal', async () => {
  const { activityOf } = await load();
  const feed = { local: { 1: { a: 'running', b: 'select', c: 'accept', d: 'waiting', e: 'done' } } };
  assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map(id => activityOf(feed, 'local', '1', id)), ['running', 'waiting', 'waiting', 'waiting', 'idle']);
  assert.equal(activityOf(feed, 'local', '1', 'zz'), undefined);
  assert.equal(activityOf(null, 'local', '1', 'a'), undefined);
});

test('nothing chosen or the current backend: Switch is off; another usable one: on, without force when idle', async () => {
  const { switchView } = await load();
  assert.equal(switchView(dialog(), {}).decision.canSwitch, false, 'the current backend');
  assert.equal(switchView(dialog({ picked: undefined }), {}).decision.canSwitch, false, 'nothing chosen');
  assert.equal(switchView(dialog({ picked: 'glm' }), {}).decision.canSwitch, false, 'no key');
  const view = switchView(dialog({ picked: 'deepseek' }), {});
  assert.deepEqual([view.decision.canSwitch, view.decision.working, view.decision.label, view.decision.body], [true, false, 'Switch', { backend: 'deepseek' }]);
  assert.equal(switchView(dialog({ picked: 'official', info: { ...INFO, current: 'glm' } }), {}).decision.body.backend, null, 'Official is null');
});

test('working: the feed, the answer or a 409 turn it into Stop and switch with force', async () => {
  const { switchView } = await load();
  const feed = state => ({ local: { 1: { c1: state } } });
  const fromFeed = switchView(dialog({ picked: 'deepseek' }), feed('running'));
  assert.deepEqual([fromFeed.decision.working, fromFeed.decision.label, fromFeed.decision.body], [true, 'Stop and switch', { backend: 'deepseek', force: true }]);
  assert.equal(switchView(dialog({ picked: 'deepseek' }), feed('select')).activity, 'waiting');
  assert.equal(switchView(dialog({ picked: 'deepseek' }), feed('done')).decision.working, false, 'done is not working');
  assert.equal(switchView(dialog({ picked: 'deepseek', info: { ...INFO, state: 'running' } }), {}).decision.working, true, 'no feed: the answer says');
  const busy = switchView(dialog({ picked: 'deepseek', busyState: 'waiting' }), feed('idle'));
  assert.deepEqual([busy.activity, busy.decision.working], ['waiting', true], 'a 409 is newer than the feed');
});

test('a provider the engine does not list is unavailable and cannot be switched to', async () => {
  const { switchView } = await load();
  const view = switchView(dialog({ picked: 'deepseek', blocked: ['deepseek'] }), {});
  assert.equal(view.options.find(option => option.id === 'deepseek').available, false);
  assert.equal(view.decision.canSwitch, false);
  assert.equal(INFO.options[1].available, true, 'the answer is not changed');
  assert.deepEqual(switchView(null, {}).options, []);
});

test('codexCarry: what the picked choice does with a Codex conversation, from the answer of the engine', async () => {
  const { codexCarry } = await load();
  const codex = (current, sessions) => ({
    agent: 'codex', current, state: 'idle', session: 'resume',
    options: [{ id: null, session: sessions[0] }, { id: 'deepseek', session: sessions[1] }, { id: 'glm', session: sessions[2] }],
  });
  assert.equal(codexCarry(codex(null, ['resume', 'fork', 'fork']), 'glm'), 'fork');
  assert.equal(codexCarry(codex('glm', ['fresh', 'fork', 'resume']), 'official'), 'fresh');
  assert.equal(codexCarry(codex('glm', ['fresh', 'fork', 'resume']), null), 'fresh');
  assert.equal(codexCarry(codex('glm', ['fresh', 'fork', 'resume']), 'glm'), null, 'the current backend changes nothing');
  assert.equal(codexCarry(codex('glm', ['fresh', 'fork', 'resume']), undefined), null, 'no choice yet');
  assert.equal(codexCarry({ ...codex(null, ['resume', 'resume', 'resume']), agent: 'claude' }, 'glm'), null, 'Claude resumes everywhere');
  assert.equal(codexCarry({ agent: 'codex', current: null, options: [{ id: 'glm' }] }, 'glm'), null, 'an engine that does not say');
  assert.equal(codexCarry(null, 'glm'), null);
});
