// scripts/skip-rules-convert.js: the command line of the LiTiaotiao converter ("Converter" in docs/design/android-skip-ads.md). A file (read offline), -o, the
// summary on standard error, the exit codes (0 done, 1 usage or not a LiTiaotiao file, 4 the address could not be fetched) and the help text.
// The sample is made up (invented hashes and texts).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { main } = require('../scripts/skip-rules-convert');
const rules = require('../lib/skip-rules');
const { SafeFetchError } = require('../lib/safe-fetch');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'skip-rules-convert.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skip-convert-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const sample = JSON.stringify([
  { '-777': JSON.stringify({ popup_rules: [{ id: 'Update&ad_logo', action: 'GLOBAL_ACTION_BACK' }, { id: '&', action: 'x' }], click_way_popup: 1, ltt_service: 1 }) },
  { 888: '{"popup_rules":[{"id":"a","action":"b"},]}' },
]);
const input = path.join(dir, 'Made-Up.json');
fs.writeFileSync(input, sample);
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', timeout: 20000 });

test('a file is converted to standard output; the short summary goes to standard error; exit 0 even when a rule was skipped', () => {
  const done = run(input);
  assert.equal(done.status, 0, done.stderr);
  const file = JSON.parse(done.stdout);
  assert.equal(file.format, rules.FORMAT);
  assert.equal(file.name, 'Made-Up');
  assert.equal(file.rules.length, 2);
  assert.equal(file.rules[0].click, 'back');
  assert.equal(file.rules[0].tap, 'gesture');
  assert.equal(rules.validateRuleObject(file).ok, true);
  assert.match(done.stderr, /Apps: 2\nRules converted: 2\nRules skipped: 1\nEntries repaired \(trailing commas\): 1\nApps skipped: 0\nFlags ignored: ltt_service x1/);
  assert.doesNotMatch(done.stdout, /Apps:/, 'the summary is not mixed into the rules');
});

test('-o writes the rules to a file and leaves standard output empty; --summary prints the full summary as JSON', () => {
  const out = path.join(dir, 'out.json');
  const done = run(input, '-o', out, '--summary');
  assert.equal(done.status, 0, done.stderr);
  assert.equal(done.stdout, '');
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).rules.length, 2);
  const summary = JSON.parse(done.stderr);
  assert.equal(summary.format, 'litiaotiao');
  assert.deepEqual(summary.rules_skipped, [{ app_hash: -777, index: 1, reason: 'EMPTY_TRIGGER' }]);
  assert.equal(summary.repaired, 1);
  assert.equal(run(input, '-o', path.join(dir, 'missing-folder', 'x.json')).status, 1, 'a file that cannot be written is an error');
});

test('exit 1 for a missing file, input that is not a LiTiaotiao file, a web page and usage errors', () => {
  const missing = run(path.join(dir, 'nope.json'));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Could not read .*nope\.json: ENOENT/);
  const ours = path.join(dir, 'ours.json');
  fs.writeFileSync(ours, JSON.stringify({ format: rules.FORMAT, version: 1, rules: [] }));
  const notLt = run(ours);
  assert.equal(notLt.status, 1);
  assert.match(notLt.stderr, /This is not a LiTiaotiao rule file/);
  const page = path.join(dir, 'page.json');
  fs.writeFileSync(page, '<!DOCTYPE html><html></html>');
  assert.match(run(page).stderr, /This address is a web page, not a rule file\. Use the raw JSON address/);
  assert.equal(run(page).status, 1);
  fs.writeFileSync(path.join(dir, 'broken.json'), '[{"1": "{}"');
  assert.equal(run(path.join(dir, 'broken.json')).status, 1);
  for (const args of [[], ['-x', input], [input, input], [input, '-o']]) {
    const usage = run(...args);
    assert.equal(usage.status, 1, args.join(' '));
    assert.match(usage.stderr, /Usage: node scripts\/skip-rules-convert\.js/);
  }
});

test('the help text is English and names the exit codes', () => {
  const help = run('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^Usage: node scripts\/skip-rules-convert\.js <input\.json \| https:\/\/address> \[-o out\.json\] \[--summary\]/);
  assert.match(help.stdout, /Exit codes: 0 converted/);
  assert.match(help.stdout, /4 the address could not be fetched/);
  assert.doesNotMatch(help.stdout, /[\u2e80-\u9fff]/);
});

test('an address goes through the guarded fetch: a refusal or a failed fetch is exit 4, a good answer is converted', async () => {
  const sink = () => { const chunks = []; return { write: text => chunks.push(text), text: () => chunks.join('') }; };
  const out = sink();
  const err = sink();
  const refused = await main(['https://10.0.0.1/a.json'], { stdout: out, stderr: err, fetchText: async () => { throw new SafeFetchError('URL_BLOCKED_ADDRESS', 'This address points to a private or local network'); } });
  assert.equal(refused, 4);
  assert.match(err.text(), /Could not fetch the address: This address points to a private or local network \(URL_BLOCKED_ADDRESS\)/);
  assert.equal(out.text(), '');
  const seen = [];
  const good = sink();
  const fine = await main(['https://raw.example.com/x/AllRules.json'], { stdout: good, stderr: sink(), fetchText: async (url, options) => { seen.push([url, options.maxBytes]); return { status: 200, url, body: sample }; } });
  assert.equal(fine, 0);
  assert.deepEqual(seen, [['https://raw.example.com/x/AllRules.json', 1024 * 1024 + 1024]]);
  assert.equal(JSON.parse(good.text()).name, 'AllRules');
  const html = sink();
  assert.equal(await main(['https://raw.example.com/'], { stdout: sink(), stderr: html, fetchText: async url => ({ status: 200, url, body: '<html></html>' }) }), 1);
  assert.match(html.text(), /web page, not a rule file/);
  assert.equal(await main(['https://raw.example.com/'], { stdout: sink(), stderr: sink(), fetchText: async () => { throw new Error('boom'); } }), 4);
});
