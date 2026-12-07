// The Chinese text of why a schedule grant ended ("Schedule grants" in docs/design/attention-schedule-runs.md): the fixed English reasons, alone (the
// timeline of the page, the state line), inside a relay message (the reason has a lower-case first letter there), and the timeline sentence of the page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Database = require('better-sqlite3');
const { createScheduleGrants, hashScript } = require('../services/schedule-grants');
const { GRANT_REASONS } = require('../services/attention');
const auth = require('../lib/terminal-relay-auth');

const JS = path.join(__dirname, '..', 'public', 'js');
const HAN = /[\u4e00-\u9fff]/;

function zh() {
  const sandbox = { TALocalKeys: { get: () => 'zh', set() {} } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of ['i18n.js', 'i18n-zh-ui.js', 'i18n-zh-server.js', 'i18n-zh-extra.js']) vm.runInContext(fs.readFileSync(path.join(JS, file), 'utf8'), sandbox);
  return sandbox.I18n;
}

// Every reason a grant can end with: the ones of the attention service, and the ones the grant service gives itself (the person, a forced new grant,
// a changed script, another script task), found by really ending grants.
function reasons() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE engine_identity (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)');
  const grants = createScheduleGrants({ db });
  const found = new Set(Object.values(GRANT_REASONS));
  const base = { ownerInstance: 'engine-a', itemId: 1, itemTitle: 'Nightly', taskId: 12, scriptHash: hashScript('one') };
  grants.ensure(base);
  grants.ensure({ ...base, scriptHash: hashScript('two') });
  grants.ensure({ ...base, scriptHash: hashScript('two'), taskId: 13 });
  grants.ensure({ ...base, scriptHash: hashScript('two'), taskId: 13, force: true });
  grants.revokeItem('engine-a', 1, grants.REVOKED_BY_PERSON);
  for (const row of db.prepare('SELECT revoked_reason FROM schedule_grants WHERE revoked_reason IS NOT NULL').all()) found.add(row.revoked_reason);
  return [...found];
}

test('every reason a grant can end with has a Chinese text, alone and inside the relay message', () => {
  const I18n = zh();
  const list = reasons();
  assert.ok(list.length >= 8, `all the reasons were found: ${list.join(' | ')}`);
  for (const reason of list) {
    assert.ok(HAN.test(I18n.t(reason)), `reason: ${reason}`);
    const { message } = auth.refusal({ error: 'GRANT_REVOKED', grant: { item_title: 'Nightly', revoked_reason: reason } });
    const text = I18n.t(message);
    assert.ok(HAN.test(text), message);
    assert.equal(text, `\u5b9a\u65f6\u4efb\u52a1 \u201cNightly\u201d \u7684\u6388\u6743\u5df2\u88ab\u64a4\u9500\uff1a${I18n.t(reason)}`, message);
    assert.ok(!text.includes(reason.charAt(0).toLowerCase() + reason.slice(1)), `no English reason is left: ${text}`);
  }
});

test('the revoke message without a reason is translated too', () => {
  const { message } = auth.refusal({ error: 'GRANT_REVOKED', grant: { item_title: 'Nightly', revoked_reason: '' } });
  assert.equal(zh().t(message), '\u5b9a\u65f6\u4efb\u52a1 \u201cNightly\u201d \u7684\u6388\u6743\u5df2\u88ab\u64a4\u9500');
});
