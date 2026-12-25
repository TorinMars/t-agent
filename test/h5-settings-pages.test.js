// The stack of pages opened from Settings (scripts/h5-shell/settings-pages.mjs; "A page opened from Settings" in docs/design/page-navigation.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'settings-pages.mjs')).href);

test('a page with a row replaces the stack; another is pushed, or returned to', async () => {
  const { pushedIds } = await load();
  assert.deepEqual(pushedIds(['widget'], 'feature:attention', true), ['feature:attention']);
  assert.deepEqual(pushedIds(['feature:attention'], 'telegram', false), ['feature:attention', 'telegram']);
  assert.deepEqual(pushedIds(['feature:attention', 'telegram'], 'rules', false), ['feature:attention', 'telegram', 'rules']);
  assert.deepEqual(pushedIds(['feature:attention', 'telegram', 'rules'], 'telegram', false), ['feature:attention', 'telegram']);
});

test('a link with nothing under it stands over T-Attention for a notifier or the rules, else alone', async () => {
  const { linkedIds, isNotifierPage } = await load();
  for (const id of ['telegram', 'email', 'android', 'widget', 'rules']) {
    assert.equal(isNotifierPage(id), true, id);
    assert.deepEqual(linkedIds([], id, false), ['feature:attention', id]);
  }
  for (const id of ['claude', 't-agent-vscode', 'some-market-plugin', 'app:browser']) assert.deepEqual(linkedIds(['rules'], id, false), [id], id);
  assert.deepEqual(linkedIds(['x'], 'feature:attention', true), ['feature:attention']);
});

test('a change keeps the common start and says what goes and what comes', async () => {
  const { planStack, hasRow } = await load();
  const pages = [{ id: 'a', key: 1 }, { id: 'b', key: 2 }];
  assert.deepEqual(planStack(pages, ['a', 'c']), { kept: [pages[0]], removed: [pages[1]], added: ['c'] });
  assert.deepEqual(planStack(pages, []), { kept: [], removed: pages, added: [] });
  assert.deepEqual(planStack(pages, ['a', 'b']), { kept: pages, removed: [], added: [] });
  const sections = [{ rows: [{ type: 'group', id: 'plugins', page: '' }, { type: 'app', page: 'app:mail' }, { type: 'page', page: 'feature:attention' }] }];
  assert.equal(hasRow(sections, 'app:mail'), true);
  assert.equal(hasRow(sections, 'feature:attention'), true);
  assert.equal(hasRow(sections, 'app:browser'), false);
});
