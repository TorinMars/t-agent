// Find a setting, the question about unsaved cards and the paste of an address with a code (scripts/h5-shell/settings-search.mjs, unsaved-cards.mjs,
// link-paste.mjs). The real page is scripts/test-h5-settings-browser.cjs and scripts/test-h5-service-links-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = name => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', name)).href);
const zhDictionary = () => ['i18n-zh-ui.js', 'i18n-zh-extra.js'].map(file => fs.readFileSync(path.join(__dirname, '..', 'public', 'js', file), 'utf8')).join('\n');

test('every part of the page has words to search, and its title and hint are translated', async () => {
  const { PART_INFO } = await load('settings-search.mjs');
  const { PARTS } = await load('settings-tabs.mjs');
  assert.deepEqual(Object.keys(PART_INFO).sort(), Object.keys(PARTS).sort());
  const zh = zhDictionary();
  for (const [id, info] of Object.entries(PART_INFO)) {
    for (const text of [info.title, info.hint, ...(info.keywords || [])].filter(Boolean)) {
      assert.ok(zh.includes(`${JSON.stringify(text)}:`), `${id}: "${text}" has a Chinese entry`);
    }
  }
});

test('the search matches titles, hints and keywords, best first, in every tab', async () => {
  const { searchSettings } = await load('settings-search.mjs');
  const ids = (query, options) => searchSettings(query, options).map(result => result.id);
  assert.deepEqual(ids('passkey'), ['passkeys']);
  assert.ok(ids('2FA').includes('authenticator'));
  assert.ok(ids('bucket').includes('oss'));
  assert.ok(ids('bucket').includes('cos'));
  assert.ok(ids('OSS').includes('oss'));
  assert.ok(ids('microphone').includes('voice'));
  assert.ok(ids('Microphone').includes('voice'), 'case does not matter');
  assert.equal(ids('voice')[0], 'voice', 'a title match comes first');
  assert.deepEqual(ids('zzzz'), []);
  assert.deepEqual(ids('   '), []);
  assert.deepEqual(ids('voice microphone'), ids('microphone voice'), 'every word must match, in any order');
  assert.ok(!ids('voice nonsenseword').length);
  // A hint text, which is not in the title or the keywords.
  assert.ok(ids('created if missing').includes('workdir'));
  // The same part is found from every tab.
  for (const tab of ['shared', 'local', '7']) assert.ok(ids('passkey', { tab }).includes('passkeys'));
});

test('a result names its group and tab, and opens the tab that holds the part', async () => {
  const { searchSettings } = await load('settings-search.mjs');
  const { settingsTarget } = await load('settings-target.mjs');
  const options = { tab: 'shared', shared: true, devices: [], localName: 'T01' };
  const [passkeys] = searchSettings('pass', { ...options, tab: 'shared' });
  const found = searchSettings('passkey', options)[0];
  assert.ok(passkeys);
  assert.equal(found.groupTitle, 'Account and security');
  assert.equal(found.tab, 'local');
  assert.equal(found.tabLabel, 'T01');
  // Keys and storage has no tab row: the tab stays as it is and none is named.
  assert.equal(searchSettings('bucket', options)[0].tab, 'shared');
  assert.equal(searchSettings('bucket', options)[0].tabLabel, '');
  assert.equal(searchSettings('bucket', { ...options, tab: 'local' })[0].tab, 'local');
  // A part of a group with the tab row names the tab that holds it; a part of an app is found under the app's page.
  assert.equal(searchSettings('public address', options)[0].tabLabel, 'T01');
  assert.equal(searchSettings('main engine', options).find(result => result.id === 'main-engine').tabLabel, 'Shared');
  assert.equal(searchSettings('main engine', { ...options, tab: null }).find(result => result.id === 'main-engine').tabLabel, '', 'without tabs there is no tab to name');
  const browser = searchSettings('browser extension', options).find(result => result.id === 'browser-ext');
  assert.equal(browser.groupTitle, 'Browser extension');
  assert.deepEqual(settingsTarget(browser.id), { group: 'app:browser', section: 'browser-ext', page: 'app:browser' });
  assert.equal(searchSettings('check for updates', options).find(result => result.id === 'version-info').groupTitle, 'Version and updates');
  assert.deepEqual(settingsTarget(found.id), { group: 'account-security', section: 'passkeys' }, 'the result opens through openSettings');
  for (const result of searchSettings('a', options)) assert.ok(settingsTarget(result.id), result.id);
});

test('the matching words of a title are marked, and the Chinese labels are searched too', async () => {
  const { searchSettings, highlight } = await load('settings-search.mjs');
  assert.deepEqual(highlight('Passkeys', ['pass']), [{ text: 'Pass', hit: true }, { text: 'keys', hit: false }]);
  assert.deepEqual(highlight('Access mode', ['xyz']), [{ text: 'Access mode', hit: false }]);
  const zh = { Passkeys: 'Passkeys', 'Account and security': '\u8d26\u53f7\u548c\u5b89\u5168', Authenticator: '\u9a8c\u8bc1\u5668', 'Access mode': '\u8bbf\u95ee\u6a21\u5f0f' };
  const t = text => zh[text] || text;
  const results = searchSettings('\u9a8c\u8bc1', { t });
  assert.deepEqual(results.map(result => result.id), ['authenticator']);
  assert.equal(results[0].title, '\u9a8c\u8bc1\u5668');
  assert.ok(results[0].pieces.some(piece => piece.hit && piece.text === '\u9a8c\u8bc1'));
  assert.ok(searchSettings('authenticator', { t }).length, 'the English words still match in the Chinese interface');
  assert.ok(searchSettings('\u8d26\u53f7', { t }).some(result => result.id === 'passkeys'), 'the group name is searched');
});

test('the question before unsaved edits are lost', async () => {
  const { registerCard, unsavedCards, discardQuestion, leaveSettings } = await load('unsaved-cards.mjs');
  assert.equal(leaveSettings({ confirm: () => assert.fail('no question without edits') }), true);
  let edited = true;
  const asked = [];
  const forget = registerCard({ title: 'Image and file upload', group: 'tasks-files', unsaved: () => edited });
  assert.deepEqual(unsavedCards().map(card => card.title), ['Image and file upload']);
  assert.deepEqual(unsavedCards('voice-translate'), []);
  assert.deepEqual(discardQuestion(['Image and file upload']), {
    title: 'Discard changes?', body: ['Image and file upload has edits that are not saved.'], confirmLabel: 'Discard', cancelLabel: 'Keep editing', destructive: true,
  });
  assert.deepEqual(discardQuestion(['A', 'B', 'C']).body, ['3 settings cards have edits that are not saved.']);
  assert.equal(await leaveSettings({ confirm: question => { asked.push(question.title); return false; } }), false);
  assert.deepEqual(asked, ['Discard changes?']);
  assert.equal(await leaveSettings({ confirm: () => true }), true);
  assert.equal(leaveSettings({ group: 'voice-translate', confirm: () => assert.fail('another group') }), true);
  edited = false;
  assert.equal(leaveSettings({ confirm: () => assert.fail('saved') }), true);
  forget();
  assert.deepEqual(unsavedCards(), []);

  // Only the cards of the pages that go away.
  const forgetPage = registerCard({ title: 'Mailbox', group: 'app', page: 'app:mail', unsaved: () => true });
  assert.equal(leaveSettings({ pages: ['app:browser'], confirm: () => assert.fail('another page') }), true);
  assert.equal(await leaveSettings({ pages: ['app:mail'], confirm: () => false }), false);
  forgetPage();
});

test('an address and a code pasted together are split, and Copy makes a line that is understood', async () => {
  const { parseLinkPaste, linkLine } = await load('link-paste.mjs');
  assert.deepEqual(parseLinkPaste('http://192.168.1.20:14002 482916'), { address: 'http://192.168.1.20:14002', code: '482916' });
  assert.deepEqual(parseLinkPaste('192.168.1.20:14002 482 916'), { address: '192.168.1.20:14002', code: '482916' });
  assert.deepEqual(parseLinkPaste('  mac.local\n482-916 '), { address: 'mac.local', code: '482916' });
  assert.deepEqual(parseLinkPaste('https://tasks.example.com 123456'), { address: 'https://tasks.example.com', code: '123456' });
  assert.deepEqual(parseLinkPaste('482916'), { address: '', code: '482916' });
  assert.deepEqual(parseLinkPaste('Code: 482 916'), { address: '', code: '482916' });
  assert.deepEqual(parseLinkPaste('192.168.1.20'), { address: '192.168.1.20', code: '' });
  assert.deepEqual(parseLinkPaste('hello world'), { address: '', code: '' });
  assert.deepEqual(parseLinkPaste('192.168.1.20:14002 4829'), { address: '192.168.1.20:14002', code: '' });
  assert.deepEqual(parseLinkPaste(''), { address: '', code: '' });
  assert.equal(linkLine('http://192.168.1.20:14002', '482 916'), 'http://192.168.1.20:14002 482916');
  assert.deepEqual(parseLinkPaste(linkLine('http://[::1]:14002', '000123')), { address: 'http://[::1]:14002', code: '000123' });
});

test('the study switch of the Learn settings is found by study, spelling, handle, bubble and wait, in English and Chinese', async () => {
  const { searchSettings } = await load('settings-search.mjs');
  const ids = (query, options) => searchSettings(query, options).map(result => result.id);
  for (const word of ['study', 'Study', 'spelling', 'spell', 'handle', 'mouse handle', 'bubble', 'wait', 'waiting', 'study with the handle']) {
    assert.ok(ids(word).includes('learn-settings'), `"${word}" finds the Learn settings`);
  }
  const found = searchSettings('study')[0];
  assert.equal(found.id, 'learn-settings');
  assert.equal(found.title, 'Learn settings');
  assert.equal(found.groupTitle, 'Learn', 'a part of an app is found under the app’s page');
  // The Chinese layer: the keywords are translated, and a Chinese word finds the same part.
  const zh = { 'Learn settings': '\u5b66\u4e60\u8bbe\u7f6e', study: '\u5b66\u4e60', handle: '\u628a\u624b', bubble: '\u6c14\u6ce1', waiting: '\u7b49\u5f85' };
  const t = text => zh[text] || text;
  for (const word of ['\u5b66\u4e60', '\u628a\u624b', '\u6c14\u6ce1', '\u7b49\u5f85']) assert.ok(ids(word, { t }).includes('learn-settings'), `${word} finds the Learn settings`);
});
