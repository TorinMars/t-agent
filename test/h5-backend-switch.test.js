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

test('fork mode: the same dialog decides to fork, never stops the session, and builds the create body', async () => {
  const { switchView } = await load();
  const fork = (extra = {}) => dialog({ mode: 'fork', ...extra });
  const on = switchView(fork({ picked: 'deepseek' }), { local: { 1: { c1: 'running' } } }).decision;
  assert.deepEqual(on, { canSwitch: true, working: false, label: 'Fork', body: { agent: 'claude', backend: 'deepseek', fork_from: 'c1' } }, 'a working session is not stopped, so there is no force and no warning');
  assert.deepEqual(switchView(fork({ picked: 'official' }), {}).decision.body, { agent: 'claude', fork_from: 'c1' }, 'Official sends no backend');
  assert.equal(switchView(fork({ picked: 'official' }), {}).decision.canSwitch, true, 'the current backend can be forked too');
  assert.equal(switchView(fork({ picked: 'glm' }), {}).decision.canSwitch, false, 'no key');
  assert.equal(switchView(fork({ picked: undefined }), {}).decision.canSwitch, false, 'nothing chosen');
  assert.equal(switchView(fork({ picked: 'deepseek', blocked: ['deepseek'] }), {}).decision.canSwitch, false, 'the engine cannot run it');
  assert.equal(switchView(fork({ picked: 'deepseek', info: { ...INFO, session: 'fresh' } }), {}).decision.canSwitch, false, 'no message yet: nothing to copy');
});

test('forkDefault starts on the first other backend that can be used; forkRuns needs terminal:fork on a linked engine', async () => {
  const { forkDefault, forkRuns, failureText } = await import('../scripts/h5-shell/agent-backend.mjs');
  assert.equal(forkDefault(INFO), 'deepseek', 'an Official session: DeepSeek');
  assert.equal(forkDefault({ ...INFO, current: 'deepseek' }), 'official', 'a DeepSeek session: Official (GLM has no key)');
  assert.equal(forkDefault({ ...INFO, options: INFO.options.map(option => (option.id ? { ...option, key_set: false } : option)) }), 'official', 'nothing else usable: the current one');
  assert.equal(forkDefault(null), 'official');
  assert.equal(forkRuns({ key: 'local' }), true);
  assert.equal(forkRuns({ key: 'remote:1', capabilities: ['terminal:backend-switch'] }), false);
  assert.equal(forkRuns({ key: 'remote:1', capabilities: ['terminal:fork'] }), true);
  assert.match(failureText({ data: { error: 'FORK_UNSUPPORTED' } }), /forked/);
  assert.equal(failureText({ data: { error: 'NOTHING_TO_FORK', message: 'Nothing to copy.' } }), 'Nothing to copy.');
});
