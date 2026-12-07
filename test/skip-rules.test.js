// The rule file format of the Android app's skipping of splash ads and pop-ups (lib/skip-rules.js), its import (lib/skip-rules-import.js) and the LiTiaotiao
// converter (lib/skip-rules-litiaotiao.js). The fixtures in test-support/skip-rules/ are shared with the Kotlin tests of the phone
// (apps/android/.../core/SkipRulesTest.kt), so the engine and the phone cannot drift. The LiTiaotiao samples here are made up (invented hashes and texts):
// no rule data of that project is in the repository.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const rules = require('../lib/skip-rules');
const litiaotiao = require('../lib/skip-rules-litiaotiao');
const importer = require('../lib/skip-rules-import');

const DIR = path.join(__dirname, '..', 'test-support', 'skip-rules');
const expectations = JSON.parse(fs.readFileSync(path.join(DIR, 'expectations.json'), 'utf8'));
const file = (...rest) => ({ format: rules.FORMAT, version: 1, rules: rest });
const SKIP = '\u8df3\u8fc7';

test('every fixture file is checked the same way as on the phone', () => {
  const names = fs.readdirSync(path.join(DIR, 'files')).sort();
  assert.deepEqual(names, Object.keys(expectations.files).sort(), 'every fixture has an expectation and the other way round');
  assert.ok(names.length >= 40);
  for (const name of names) {
    const result = rules.validateRuleText(fs.readFileSync(path.join(DIR, 'files', name), 'utf8'));
    const expected = expectations.files[name];
    if (expected.ok) {
      assert.equal(result.ok, true, `${name}: ${JSON.stringify(result.errors)}`);
      assert.deepEqual(result.rules.map(rule => rule.id), expected.ids, name);
    } else {
      assert.equal(result.ok, false, name);
      assert.deepEqual(result.errors, expected.errors, name);
    }
  }
});

test('the fixtures hold no CJK text (they use \\u escapes)', () => {
  for (const name of fs.readdirSync(path.join(DIR, 'files'))) assert.doesNotMatch(fs.readFileSync(path.join(DIR, 'files', name), 'utf8'), /[\u2e80-\u9fff\uff00-\uffef]/, name);
  assert.doesNotMatch(fs.readFileSync(path.join(DIR, 'expectations.json'), 'utf8'), /[\u2e80-\u9fff\uff00-\uffef]/);
});

test('normalisation: countdowns, punctuation, full-width forms and the separators go, letters stay', () => {
  assert.ok(expectations.normalize.length >= 20);
  for (const [input, expected] of expectations.normalize) assert.equal(rules.normalizeText(input), expected, JSON.stringify(input));
  assert.deepEqual(rules.BUILTIN_WORDS.map(word => rules.normalizeText(word)), [...rules.BUILTIN_WORDS], 'the built-in words are already normalised');
});

test('defaults are filled in and the limits of a file hold', () => {
  const result = rules.validateRuleObject(file({ id: 'a', app: 'com.example.app', text: ['Skip'] }, { id: 'b', kind: 'popup', app: 'com.example.app', when: [{ text: 'Hi' }], click: 'back' }));
  assert.equal(result.ok, true);
  assert.equal(result.name, 'Imported rules');
  assert.deepEqual(result.rules[0], { id: 'a', kind: 'splash', app: 'com.example.app', text: ['Skip'], window_s: 8, max_taps: 1, enabled: true });
  assert.deepEqual(result.rules[1], { id: 'b', kind: 'popup', app: 'com.example.app', when: [{ text: 'Hi' }], click: 'back', times: 1, tap: 'click', enabled: true });

  const many = Array.from({ length: 2000 }, (_, index) => ({ id: `r${index}`, app: 'com.example.app', text: ['Skip'] }));
  assert.equal(rules.validateRuleObject({ format: rules.FORMAT, version: 1, rules: many }).ok, true, '2000 rules are allowed');
  assert.deepEqual(rules.validateRuleObject({ format: rules.FORMAT, version: 1, rules: [...many, { id: 'x', app: 'com.example.app', text: ['Skip'] }] }).errors, [{ index: null, field: null, code: 'TOO_MANY_RULES' }]);
  assert.deepEqual(rules.validateRuleText('x'.repeat(1024 * 1024 + 1)).errors, [{ index: null, field: null, code: 'TOO_LARGE' }]);
  assert.deepEqual(rules.validateRuleText('not json').errors, [{ index: null, field: null, code: 'NOT_JSON' }]);
  assert.deepEqual(rules.validateRuleText('<!DOCTYPE html><html></html>').errors, [{ index: null, field: null, code: 'IS_HTML_PAGE' }]);
  const errors = rules.validateRuleObject(file(...Array.from({ length: 30 }, () => ({})))).errors;
  assert.equal(errors.length, rules.LIMITS.maxErrors, 'at most 20 errors are listed');
  assert.match(rules.errorMessage({ index: 2, field: 'text_regex', code: 'BAD_REGEX' }), /^Rule 3, text_regex: /);
});

test('the Java hash of a package name (what the phone computes)', () => {
  assert.equal(rules.javaHash(''), 0);
  assert.equal(rules.javaHash('a'), 97);
  assert.equal(rules.javaHash('com.example.app'), 718974640);
  assert.equal(rules.javaHash('abc'), 96354);
  assert.equal(rules.javaHash('hello'), 99162322);
  assert.equal(rules.javaHash('polygenelubricants'), -2147483648, 'the famous String whose hash is Integer.MIN_VALUE');
  assert.ok(rules.javaHash('com.some.long.package.name.that.overflows.the.int') !== 0);
});

// ---- LiTiaotiao ----
const inner = value => JSON.stringify(value);
const sample = () => [
  { '-1835777899': inner({ popup_rules: [{ id: 'Teen mode', action: 'Got it' }, { id: 'ad_logo', action: 'ad_close' }, { id: 'Watch&Reward', action: 'Leave' }, { id: 'New version', action: 'GLOBAL_ACTION_BACK' }, { id: 'byr', action: 'byr', times: 5 }], click_way_popup: 1 }) },
  { 1234567: inner({ popup_rules: [{ id: '| Skip', action: 'Close' }] }) },
  { 42: inner({ popup_rules: [{ id: 'A', action: 'B' }], unite_popup_rules: 1, ltt_service: 1, mystery: 2 }) },
];

test('detection: an array of one-key objects with integer keys and string values', () => {
  assert.equal(litiaotiao.detect(sample()), true);
  assert.equal(litiaotiao.detect([]), false);
  assert.equal(litiaotiao.detect({}), false);
  assert.equal(litiaotiao.detect([{ abc: '{}' }]), false, 'the key is not an integer');
  assert.equal(litiaotiao.detect([{ 1: {} }]), false, 'the value is not a string');
  assert.equal(litiaotiao.detect([{ 1: '{}', 2: '{}' }]), false, 'two keys');
  assert.equal(litiaotiao.detect([1]), false);
});

test('conversion: a negative hash, &, back, times, click_way_popup, id-like words and a literal |', () => {
  const { rules: converted, summary } = litiaotiao.convert(sample());
  const byId = Object.fromEntries(converted.map(rule => [rule.id, rule]));
  assert.equal(converted.length, 7);
  assert.deepEqual(byId['-1835777899-1'], { id: '-1835777899-1', kind: 'popup', app_hash: -1835777899, when: [{ text: 'Teen mode' }], click: { text: 'Got it' }, times: 1, tap: 'gesture', enabled: true });
  assert.deepEqual(byId['-1835777899-2'].when, [{ view_id: 'ad_logo', text: 'ad_logo' }], 'a word that looks like a view id is tried as an id and as a text');
  assert.deepEqual(byId['-1835777899-2'].click, { view_id: 'ad_close', text: 'ad_close' });
  assert.deepEqual(byId['-1835777899-3'].when, [{ view_id: 'Watch', text: 'Watch' }, { view_id: 'Reward', text: 'Reward' }], '& joins triggers that must all be present');
  assert.equal(byId['-1835777899-4'].click, 'back', 'GLOBAL_ACTION_BACK is the Back key');
  assert.equal(byId['-1835777899-5'].times, 5, 'times is carried over');
  assert.equal(byId['1234567-1'].tap, 'click', 'no click_way_popup: the accessibility click');
  assert.deepEqual(byId['1234567-1'].when, [{ text: '| Skip' }], 'a literal | stays in the text');
  assert.deepEqual(summary.ignored_flags, { unite_popup_rules: 1, ltt_service: 1, mystery: 1 });
  assert.equal(summary.apps, 3);
  assert.equal(summary.rules_converted, 7);
  assert.equal(summary.skipped_total, 0);
  assert.equal(summary.repaired, 0);
  // Every converted rule is a valid rule of our format.
  assert.equal(rules.validateRuleObject({ format: rules.FORMAT, version: 1, rules: converted }).ok, true);
});

test('conversion: times is clamped to 10 and a bad value means once; unknown keys of a rule are counted', () => {
  const { rules: converted, summary } = litiaotiao.convert([{ 7: inner({ popup_rules: [{ id: 'a', action: 'b', times: 99 }, { id: 'c', action: 'd', times: 0 }, { id: 'e', action: 'f', times: 'x' }, { id: 'g', action: 'h', extra: 1 }] }) }]);
  assert.deepEqual(converted.map(rule => rule.times), [10, 1, 1, 1]);
  assert.equal(summary.ignored_rule_keys, 1);
});

test('conversion: trailing commas are repaired and counted; a broken inner string skips that app and says why', () => {
  const broken = [
    { 11: '{"popup_rules":[{"id":"a","action":"b"},{"id":"c, ]","action":"d"},]}' },
    { 12: '{"popup_rules": [ {"id": "x" "action": "y"} ]}' },
    { 13: 'not json at all' },
    { 14: '[1,2]' },
    { 9999999999: '{}' },
  ];
  assert.equal(litiaotiao.detect(broken), true);
  const { rules: converted, summary } = litiaotiao.convert(broken);
  assert.deepEqual(converted.map(rule => rule.id), ['11-1', '11-2']);
  assert.equal(converted[1].when[0].text, 'c, ]', 'a comma inside a string is not touched');
  assert.equal(summary.repaired, 1);
  assert.deepEqual(summary.apps_skipped, [{ app_hash: 12, reason: 'BROKEN_VALUE' }, { app_hash: 13, reason: 'BROKEN_VALUE' }, { app_hash: 14, reason: 'BROKEN_VALUE' }, { app_hash: '9999999999', reason: 'BAD_HASH' }]);
  assert.equal(summary.apps, 1);
});

test('conversion: rules that cannot be converted are skipped with the hash, the number and the reason', () => {
  const long = 'x'.repeat(65);
  const entries = [
    { id: 'ok', action: 'fine' }, { id: '&&', action: 'a' }, { id: 'a', action: ' ' }, { id: long, action: 'a' }, { id: 'a', action: 5 }, 'text', null,
    { id: Array.from({ length: 11 }, (_, index) => `t${index}`).join('&'), action: 'a' },
  ];
  const { rules: converted, summary } = litiaotiao.convert([{ '-5': inner({ popup_rules: entries }) }]);
  assert.equal(converted.length, 1);
  assert.deepEqual(summary.rules_skipped, [
    { app_hash: -5, index: 1, reason: 'EMPTY_TRIGGER' }, { app_hash: -5, index: 2, reason: 'EMPTY_ACTION' }, { app_hash: -5, index: 3, reason: 'TEXT_TOO_LONG' },
    { app_hash: -5, index: 4, reason: 'BAD_RULE' }, { app_hash: -5, index: 5, reason: 'BAD_RULE' }, { app_hash: -5, index: 6, reason: 'BAD_RULE' }, { app_hash: -5, index: 7, reason: 'TOO_MANY_TRIGGERS' },
  ]);
  assert.equal(summary.skipped_total, 7);
  const lots = litiaotiao.convert([{ 1: inner({ popup_rules: Array.from({ length: 80 }, () => ({ id: 1, action: 2 })) }) }]).summary;
  assert.equal(lots.rules_skipped.length, litiaotiao.SKIPPED_LISTED, 'the list is cut, the count is not');
  assert.equal(lots.skipped_total, 80);
});

test('import: our own file and a LiTiaotiao file end in the same format; the name comes from the file or the address', () => {
  const ours = importer.importRuleText(JSON.stringify({ format: rules.FORMAT, version: 1, name: 'Mine', rules: [{ id: 'a', app: 'com.example.app', text: [SKIP] }] }));
  assert.equal(ours.ok, true);
  assert.equal(ours.name, 'Mine');
  assert.equal(ours.source_format, 'tagent');
  assert.equal(ours.summary, null);
  const nameless = importer.importRuleText(JSON.stringify({ format: rules.FORMAT, version: 1, rules: [] }), { fallbackName: 'AllRules' });
  assert.equal(nameless.name, 'AllRules');
  const lt = importer.importRuleText(JSON.stringify(sample()), { fallbackName: 'AllRules' });
  assert.equal(lt.ok, true);
  assert.equal(lt.source_format, 'litiaotiao');
  assert.equal(lt.name, 'AllRules');
  assert.equal(lt.summary.apps, 3);
  assert.equal(importer.nameFrom('https://raw.example.com/some/AllRules.json?x=1'), 'AllRules');
  assert.equal(importer.nameFrom('C:\\rules\\mine.JSON'), 'mine');
  assert.equal(importer.nameFrom(''), 'Imported rules');
});

test('import: errors for a web page, a broken file, a file of the wrong kind and the limits of a conversion', () => {
  assert.deepEqual(importer.importRuleText('<!doctype html><html><body>hi</body></html>').errors, [{ index: null, field: null, code: 'IS_HTML_PAGE' }]);
  assert.match(rules.errorMessage({ index: null, field: null, code: 'IS_HTML_PAGE' }), /^This address is a web page, not a rule file\. Use the raw JSON address$/);
  assert.deepEqual(importer.importRuleText('{').errors, [{ index: null, field: null, code: 'NOT_JSON' }]);
  assert.deepEqual(importer.importRuleText('[1,2]').errors, [{ index: null, field: null, code: 'BAD_FORMAT' }].map(() => ({ index: null, field: null, code: 'NOT_OBJECT' })));
  assert.deepEqual(importer.importRuleText('y'.repeat(1024 * 1024 + 1)).errors, [{ index: null, field: null, code: 'TOO_LARGE' }]);
  const huge = [{ 1: inner({ popup_rules: Array.from({ length: 2001 }, (_, index) => ({ id: `t${index}`, action: 'b' })) }) }];
  assert.deepEqual(importer.importRuleText(JSON.stringify(huge)).errors, [{ index: null, field: null, code: 'TOO_MANY_RULES' }]);
  const exactly = [{ 1: inner({ popup_rules: Array.from({ length: 2000 }, (_, index) => ({ id: `t${index}`, action: 'b' })) }) }];
  assert.equal(importer.importRuleText(JSON.stringify(exactly)).ok, true);
});

test('convert: only a LiTiaotiao file, and it answers our format and the summary', () => {
  const done = importer.convertRuleText(JSON.stringify(sample()), { fallbackName: 'AllRules' });
  assert.equal(done.ok, true);
  assert.equal(done.file.format, rules.FORMAT);
  assert.equal(done.file.name, 'AllRules');
  assert.equal(done.file.rules.length, 7);
  assert.equal(done.summary.rules_converted, 7);
  assert.deepEqual(importer.convertRuleText(JSON.stringify({ format: rules.FORMAT, version: 1, rules: [] })).errors, [{ index: null, field: null, code: 'NOT_LITIAOTIAO' }]);
  assert.deepEqual(importer.convertRuleText('<html></html>').errors, [{ index: null, field: null, code: 'IS_HTML_PAGE' }]);
  assert.deepEqual(importer.convertRuleText('nope').errors, [{ index: null, field: null, code: 'NOT_JSON' }]);
});

test('cleanSummary keeps only numbers and short codes', () => {
  assert.equal(importer.cleanSummary(null), null);
  assert.equal(importer.cleanSummary({ format: 'other' }), null);
  const clean = importer.cleanSummary({
    format: 'litiaotiao', apps: 2, rules_converted: 5, skipped_total: 1, repaired: 1, ignored_rule_keys: 0, ignored_flags: { 'ltt service<script>': 3 },
    rules_skipped: [{ app_hash: -4, index: 2, reason: 'BAD_RULE<b>' }], apps_skipped: [{ app_hash: 'x'.repeat(100), reason: 'BAD_HASH' }], evil: '<script>',
  });
  assert.deepEqual(clean.ignored_flags, { lttservicescript: 3 });
  assert.deepEqual(clean.rules_skipped, [{ app_hash: -4, index: 2, reason: 'BAD_RULEb' }]);
  assert.equal(clean.apps_skipped[0].app_hash.length, 40);
  assert.equal('evil' in clean, false);
});
