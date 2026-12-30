// The engine's copy of the keyboard's dictionary ("The dictionary" in docs/design/input.md): fetched once, checked, served only when right.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { Readable } = require('node:stream');
const { createInputDictionary } = require('../services/input-dictionary');
const { createInputDictionaryRouter } = require('../routes/input-dictionary');

const BODY = Buffer.from('not really a zip, only bytes with a checksum');
const pin = { version: '1.0', url: 'https://github.com/o/r/releases/download/1.0/full.zip', sha256: crypto.createHash('sha256').update(BODY).digest('hex') };
const answer = (statusCode, headers = {}, body = BODY) => Object.assign(Readable.from(statusCode === 200 ? [body] : []), { statusCode, headers });

function setup(t, get, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-input-dictionary-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, dictionary: createInputDictionary({ dir: path.join(dir, 'input-dictionary'), pin, get, log: () => {}, ...extra }) };
}

test('the engine fetches the pinned release once, following GitHub, and serves it', async t => {
  const asked = [];
  const { dictionary } = setup(t, async url => {
    asked.push(url.hostname);
    return url.hostname === 'github.com' ? answer(302, { location: 'https://release-assets.githubusercontent.com/x' }) : answer(200, { 'content-length': String(BODY.length) });
  });
  assert.equal(dictionary.status().state, 'fetching');
  assert.equal(dictionary.file(), null);
  await dictionary.idle();
  assert.deepEqual({ ...dictionary.status() }, { version: '1.0', sha256: pin.sha256, state: 'ready', size: BODY.length, received: BODY.length });
  assert.deepEqual(fs.readFileSync(dictionary.file()), BODY);
  assert.deepEqual(asked, ['github.com', 'release-assets.githubusercontent.com']);

  const app = express();
  app.use('/api/android-app/dictionary', createInputDictionaryRouter({ dictionary: () => dictionary }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/android-app/dictionary`;
  assert.equal((await (await fetch(base)).json()).state, 'ready');
  assert.deepEqual(Buffer.from(await (await fetch(`${base}/file`)).arrayBuffer()), BODY);
});

test('a wrong file or another host is never served, and it is tried again only after a minute', async t => {
  for (const get of [async () => answer(200, {}, Buffer.from('something else')), async () => answer(302, { location: 'https://example.com/x' }), async () => { throw new Error('offline'); }]) {
    let time = 1000;
    let calls = 0;
    const { dir, dictionary } = setup(t, url => { calls += 1; return get(url); }, { now: () => time });
    dictionary.status();
    await dictionary.idle();
    assert.equal(dictionary.status().state, 'failed');
    assert.equal(dictionary.file(), null);
    assert.equal(calls, 1);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'input-dictionary')), []);
    time += 61_000;
    assert.equal(dictionary.status().state, 'fetching');
    await dictionary.idle();
  }
});

test('the server mounts the dictionary behind the login and the main-engine gate', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const mount = server.indexOf("app.use('/api/android-app/dictionary'");
  assert.ok(mount > server.indexOf('app.use(createLoginGate('));
  assert.ok(mount > server.indexOf("createPhoneAppsMainOnly()"));
});

test('the word frequency list is served the same way, beside the dictionary', async t => {
  const words = Buffer.from('some 2\nwords 1\n');
  const wordsPin = { version: 'abc', url: 'https://raw.githubusercontent.com/o/r/abc/en_50k.txt', sha256: crypto.createHash('sha256').update(words).digest('hex') };
  const { dictionary } = setup(t, async () => answer(200));
  const list = setup(t, async () => answer(200, {}, words), { pin: wordsPin, name: 'frequency-words' }).dictionary;
  list.status();
  await list.idle();
  assert.equal(path.basename(list.file()), 'frequency-words-abc.txt');
  const app = express();
  app.use('/api/android-app/dictionary', createInputDictionaryRouter({ dictionary: () => dictionary, words: () => list }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/android-app/dictionary/words`;
  assert.equal((await (await fetch(base)).json()).sha256, wordsPin.sha256);
  assert.deepEqual(Buffer.from(await (await fetch(`${base}/file`)).arrayBuffer()), words);
});
