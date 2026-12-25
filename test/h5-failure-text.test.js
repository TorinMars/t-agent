// The sentence of a failed request (scripts/h5-shell/failure-text.mjs): a bare code becomes a sentence, anything else stays after "Failed:".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = () => import('../scripts/h5-shell/failure-text.mjs');

test('a known code is a sentence', async () => {
  const { failureText, CODE_SENTENCES } = await load();
  assert.equal(failureText(new Error('REMOTE_OFFLINE')), 'That device is offline. Try again when it is back.');
  assert.equal(failureText(new Error('REMOTE_TIMEOUT')), 'That device did not answer in time. Try again.');
  for (const [code, sentence] of Object.entries(CODE_SENTENCES)) assert.match(sentence, /\.$/, code);
});

test('an unknown code shows the server message, else the code in a sentence', async () => {
  const { failureText } = await load();
  assert.equal(failureText(Object.assign(new Error('SOME_NEW_CODE'), { data: { message: 'Choose one.' } })), 'Failed: Choose one.');
  assert.equal(failureText(new Error('SOME_NEW_CODE')), 'Something went wrong (SOME_NEW_CODE).');
  assert.equal(failureText(new Error('EACCES')), 'Something went wrong (EACCES).');
});

test('anything that is not a bare code is shown after "Failed:"', async () => {
  const { failureText } = await load();
  assert.equal(failureText(new Error('The engine is older')), 'Failed: The engine is older');
  assert.equal(failureText(new Error('HTTP 500')), 'Failed: HTTP 500');
  assert.equal(failureText(new Error('500')), 'Failed: 500');
});

test('the sentences are translated by their English text', async () => {
  const { failureText, CODE_SENTENCES } = await load();
  assert.equal(failureText(new Error('REMOTE_OFFLINE'), text => `[${text}]`), `[${CODE_SENTENCES.REMOTE_OFFLINE}]`);
  const zh = fs.readFileSync(path.join(__dirname, '..', 'public/js/i18n-zh-ui.js'), 'utf8');
  for (const sentence of Object.values(CODE_SENTENCES)) assert.ok(zh.includes(JSON.stringify(sentence)), `Chinese for: ${sentence}`);
});

test('every REMOTE code of the server has a sentence', async () => {
  const { CODE_SENTENCES } = await load();
  const root = path.join(__dirname, '..');
  const found = new Set();
  for (const dir of ['lib', 'services', 'routes']) {
    for (const name of fs.readdirSync(path.join(root, dir)).filter(file => file.endsWith('.js'))) {
      for (const match of fs.readFileSync(path.join(root, dir, name), 'utf8').matchAll(/'(REMOTE_[A-Z_]+)'/g)) found.add(match[1]);
    }
  }
  assert.deepEqual([...found].filter(code => !Object.hasOwn(CODE_SENTENCES, code)), []);
});
