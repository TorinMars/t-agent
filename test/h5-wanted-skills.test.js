// The model of "Skills on every device" (scripts/h5-shell/wanted-skills.mjs): the three skills, what a switch shows and the status lines of a device.
// The real part is scripts/test-h5-agent-skills-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const installer = require('../services/agent-skills');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'wanted-skills.mjs')).href);

test('the switches are the skills the installer ships, in its order', async () => {
  const { WANTED_SKILLS } = await load();
  assert.deepEqual(WANTED_SKILLS.map(skill => skill.name), installer.SKILL_NAMES);
});

test('a switch is on only for true; the note says so while nothing was chosen for that skill', async () => {
  const { isWanted, wantedNote } = await load();
  const state = { loaded: true, skills: { tcli: true, browser: false } };
  assert.deepEqual(['t-attention', 'tcli', 'browser'].map(name => isWanted(state, name)), [false, true, false]);
  assert.match(wantedNote(state, 't-attention'), /No choice yet/);
  assert.equal(wantedNote(state, 'tcli'), null);
  assert.equal(wantedNote(state, 'browser'), null, 'an off choice is a choice');
  assert.equal(wantedNote({ loaded: false, skills: {} }, 'tcli'), null, 'nothing is said before the first read');
  assert.equal(isWanted(null, 'tcli'), false);
});

test('a device shows the choice and why the last automatic change did not work', async () => {
  const { deviceLines } = await load();
  assert.deepEqual(deviceLines({ name: 'tcli', wanted: null, last: null }), []);
  assert.deepEqual(deviceLines({ wanted: true, last: { action: 'installed' } }).map(line => line.key), ['on']);
  assert.deepEqual(deviceLines({ wanted: false, last: { action: 'removed' } }).map(line => line.key), ['off']);
  const failed = deviceLines({ wanted: true, last: { action: 'failed', code: 'EACCES', message: 'permission denied' } });
  assert.deepEqual(failed.map(line => [line.key, line.tone, line.detail]), [['on', 'default', undefined], ['failed', 'error', 'permission denied']]);
  assert.equal(deviceLines({ wanted: true, last: { action: 'failed', code: 'EACCES' } })[1].detail, 'EACCES', 'the code when there is no message');
  assert.deepEqual(deviceLines({ wanted: false, last: { action: 'kept', conflict: 'modified' } }).map(line => line.text), ['Turned off for every device', 'Kept: this copy was changed by hand']);
  assert.equal(deviceLines({ wanted: true, last: { action: 'refused', conflict: 'rule-sync' } })[1].key, 'refused');
});
