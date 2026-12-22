// The registry of the settings of `tcli settings` (lib/settings-registry.js, "tcli settings" in docs/design/agent-settings.md): every part of the Settings pages
// is covered or listed with its reason, the entries are well formed, the levels, the values, and the table of the docs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const registry = require('../lib/settings-registry');

const root = path.join(__dirname, '..');

test('every part of the Settings pages has an entry or a reason why not', async () => {
  const { PARTS } = await import('../scripts/h5-shell/settings-tabs.mjs');
  const covered = new Set(registry.SETTINGS.map(entry => entry.part));
  // The server's copy of the group of a part (`tcli settings list --group`) is what the page says.
  for (const entry of registry.SETTINGS) assert.equal(entry.group, PARTS[entry.part] && PARTS[entry.part][0], `GROUP_PARTS of lib/settings-registry.js: ${entry.id}`);
  for (const part of Object.keys(PARTS)) {
    assert.ok(covered.has(part) || registry.EXEMPT[part], `the part "${part}" needs a setting in lib/settings-registry.js, or a reason in EXEMPT`);
  }
  for (const part of covered) assert.ok(PARTS[part], `${part} is not a part of the Settings pages`);
  for (const [part, reason] of Object.entries(registry.EXEMPT)) {
    assert.ok(PARTS[part], `EXEMPT names ${part}, which is not a part`);
    assert.ok(!covered.has(part), `${part} has entries and is exempt`);
    assert.ok(reason.length > 10, part);
  }
});

test('every entry is well formed, and every app that can be turned off or pinned has its setting', () => {
  for (const entry of registry.SETTINGS) {
    assert.match(entry.id, /^[a-z0-9][a-z0-9.-]+$/, entry.id);
    assert.ok(entry.title, entry.id);
    assert.ok(['shared', 'device'].includes(entry.scope), entry.id);
    if (typeof entry.level === 'function') assert.ok(entry.rule, entry.id);
    else assert.ok(registry.LEVELS.includes(entry.level), entry.id);
    if (entry.level === 'page') { assert.ok(entry.where, `${entry.id} says where on the page`); assert.equal(entry.write, undefined, entry.id); }
    if (entry.type === 'secret') assert.equal(entry.level, 'page', entry.id);
    if (entry.type === 'enum') assert.ok(entry.values.length > 1, entry.id);
  }
  const { REGISTRY } = require('../lib/apps-registry.mjs');
  for (const app of REGISTRY.filter(item => item.kind === 'app')) {
    if (app.canDisable) assert.ok(registry.findSetting(`app.${app.id}`), app.id);
    if (app.pinnable) assert.ok(registry.findSetting(`app.${app.id}.pinned`), app.id);
  }
});

test('levels go by the direction of the change, and values are checked without being repeated', () => {
  const level = (id, old, next) => registry.levelOf(registry.findSetting(id), old, next);
  assert.equal(level('sessions.permission', 'default', 'bypassPermissions'), 'confirm');
  assert.equal(level('sessions.permission', 'bypassPermissions', 'plan'), 'normal');
  assert.equal(level('sessions.permission', 'plan', ''), 'confirm');
  assert.equal(level('security.access-alerts', true, false), 'confirm');
  assert.equal(level('security.access-alerts', false, true), 'normal');
  assert.equal(level('skills.tcli', false, true), 'confirm');
  assert.equal(level('app.usage-time', true, false), 'normal');
  assert.equal(level('app.mesh', true, false), 'confirm');
  for (const id of ['engines.main', 'engines.commands', 'engines.file-access', 'engines.accept-sign-in', 'engines.company-computer', 'engine-proxy.enabled', 'connection.public-address', 'sessions.shared-rules']) assert.equal(level(id, false, true), 'confirm', id);
  for (const id of ['security.password', 'security.passkeys', 'security.authenticator', 'security.cli-tokens', 'translation.api-key', 'keys.glm', 'plugins.installed', 'connection.connect', 'mail.accounts', 'sessions.status-line', 'translation.endpoint']) assert.equal(registry.findSetting(id).level, 'page', id);

  const flag = registry.findSetting('learn.enabled');
  assert.equal(registry.parseValue(flag, 'off'), false);
  assert.equal(registry.parseValue(flag, 'ON'), true);
  assert.throws(() => registry.parseValue(flag, 'sk-secret-value'), error => error.code === 'INVALID_VALUE' && !error.message.includes('sk-secret'));
  assert.equal(registry.parseValue(registry.findSetting('learn.daily-goal'), '20'), 20);
  assert.throws(() => registry.parseValue(registry.findSetting('learn.daily-goal'), '900'), /from 1 to 200/);
  assert.equal(registry.parseValue(registry.findSetting('learn.retention'), '0.9'), 0.9);
  assert.deepEqual(registry.parseValue(registry.findSetting('notify.statuses'), '["done"]'), ['done']);
  assert.throws(() => registry.parseValue(registry.findSetting('clipboard.share'), { Mac: 'yes' }, { json: true }), /true or false/);
  assert.throws(() => registry.parseValue(registry.findSetting('sessions.permission'), 'root'), /one of/);
});

test('the table of docs/design/agent-settings.md lists every setting with its level', () => {
  const doc = fs.readFileSync(path.join(root, 'docs', 'design', 'agent-settings.md'), 'utf8');
  const rows = new Map([...doc.matchAll(/^\| `([a-z0-9.<>-]+)` \| ([a-z ]+) \|/gm)].map(([, id, level]) => [id, level.trim()]));
  const wanted = new Map(registry.SETTINGS.map(entry => [entry.id, typeof entry.level === 'function' ? 'normal or confirm' : entry.level]));
  assert.deepEqual([...rows].sort(), [...wanted].sort());
});
