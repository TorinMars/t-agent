// The step texts (extensions/chrome/steps.js): one row of the table in "Step texts" per assertion.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const text = async (method, p, info) => {
  const { stepOf, stepText } = await import('../steps.js');
  return stepText(stepOf(method, p, info));
};
const L = '“';
const R = '”';

test('tabs.open and tabs.navigate use the site label', async () => {
  assert.equal(await text('tabs.open', { url: 'https://app.acme.example/x' }), 'Opening acme.example');
  assert.equal(await text('tabs.open', { url: 'http://acme.example/' }), 'Opening http://acme.example');
  assert.equal(await text('tabs.navigate', { url: 'https://partner.example/a' }), 'Going to partner.example');
  assert.equal(await text('tabs.navigate', { action: 'go', url: 'http://127.0.0.1:3000/' }), 'Going to 127.0.0.1:3000');
  assert.equal(await text('tabs.navigate', { action: 'back' }), 'Going back');
  assert.equal(await text('tabs.navigate', { action: 'forward' }), 'Going forward');
  assert.equal(await text('tabs.navigate', { action: 'reload' }), 'Reloading the page');
});

test('tabs.close, tabs.activate and the reading commands', async () => {
  assert.equal(await text('tabs.close', {}), 'Closing the tab');
  assert.equal(await text('tabs.activate', {}), 'Showing the tab');
  assert.equal(await text('page.snapshot', {}), 'Reading the page');
  assert.equal(await text('page.query', { selector: 'a' }), 'Reading the page');
  assert.equal(await text('page.wait', {}), 'Waiting for the page');
  assert.equal(await text('page.screenshot', {}), 'Taking a picture of the page');
  assert.equal(await text('page.console', {}), 'Reading the page’s console');
});

test('net.* and record.*', async () => {
  assert.equal(await text('net.start', {}), 'Starting the network log');
  assert.equal(await text('net.stop', {}), 'Stopping the network log');
  assert.equal(await text('net.list', {}), 'Reading the network log');
  assert.equal(await text('net.get', {}), 'Reading the network log');
  assert.equal(await text('record.start', {}), 'Starting a recording');
  assert.equal(await text('record.stop', {}), 'Stopping the recording');
});

test('input.click, with and without a name', async () => {
  assert.equal(await text('input.click', {}, { name: 'Send invoice' }), `Clicking ${L}Send invoice${R}`);
  assert.equal(await text('input.click', {}), 'Clicking on the page');
  assert.equal(await text('input.click', {}, { name: '   ' }), 'Clicking on the page');
});

test('input.paste is a paste, never with the pasted text', async () => {
  assert.equal(await text('input.paste', { text: 'hunter2' }, { name: 'Editor' }), `Pasting into ${L}Editor${R}`);
  assert.equal(await text('input.paste', { html: '<b>x</b>' }), 'Pasting');
  const { stepOf, stepImperative } = await import('../steps.js');
  assert.equal(stepImperative(stepOf('input.paste', { text: 'x' }, { name: 'Editor' })), `Paste into ${L}Editor${R}`);
  assert.equal(stepImperative(stepOf('input.paste', { text: 'x' })), 'Paste');
  assert.equal(await text('input.type', { text: 'x', focused: true, keys: true }), 'Typing');
});

test('input.type never shows the typed text', async () => {
  assert.equal(await text('input.type', { text: 'hunter2' }, { name: 'Password' }), `Typing into ${L}Password${R}`);
  assert.equal(await text('input.type', { text: 'hunter2' }), 'Typing');
});

test('input.press names only named keys', async () => {
  assert.equal(await text('input.press', { key: 'Enter' }), 'Pressing Enter');
  assert.equal(await text('input.press', { key: 'Tab' }), 'Pressing Tab');
  assert.equal(await text('input.press', { key: 'Escape' }), 'Pressing Escape');
  assert.equal(await text('input.press', { key: 'ArrowDown' }), 'Pressing Down arrow');
  assert.equal(await text('input.press', { key: 'ArrowLeft' }), 'Pressing Left arrow');
  assert.equal(await text('input.press', { key: 'a' }), 'Pressing a key');
  assert.equal(await text('input.press', { key: 'F5' }), 'Pressing a key');
  assert.equal(await text('input.press', { key: 'Enter', modifiers: ['Control'] }), 'Pressing a key');
  assert.equal(await text('input.press', {}), 'Pressing a key');
});

test('hover, scroll, select, fill, check, drag, upload', async () => {
  assert.equal(await text('input.hover', {}, { name: 'Menu' }), `Pointing at ${L}Menu${R}`);
  assert.equal(await text('input.scroll', {}), 'Scrolling');
  assert.equal(await text('input.select', { values: ['secret'] }, { name: 'Country' }), `Choosing in ${L}Country${R}`);
  assert.equal(await text('input.fill', { fields: [{ target: 'a', value: 'x' }] }), 'Filling 1 field');
  assert.equal(await text('input.fill', { fields: [{ value: 'x' }, { value: 'y' }, { value: 'z' }] }), 'Filling 3 fields');
  assert.equal(await text('input.check', {}, { name: 'Agree' }), `Checking ${L}Agree${R}`);
  assert.equal(await text('input.check', { checked: true }, { name: 'Agree' }), `Checking ${L}Agree${R}`);
  assert.equal(await text('input.check', { checked: false }, { name: 'Agree' }), `Unchecking ${L}Agree${R}`);
  assert.equal(await text('input.drag', {}, { name: 'Card' }), `Dragging ${L}Card${R}`);
  assert.equal(await text('input.upload', { files: ['/a'] }), 'Uploading 1 file');
  assert.equal(await text('input.upload', { files: ['/a', '/b'] }), 'Uploading 2 files');
});

test('page.fetch, page.eval, page.dialog, downloads', async () => {
  assert.equal(await text('page.fetch', { url: 'https://x.example/', method: 'post' }), 'Sending a POST request');
  assert.equal(await text('page.fetch', { url: 'https://x.example/' }), 'Sending a GET request');
  assert.equal(await text('page.fetch', { method: 'x y; drop' }), 'Sending a request');
  assert.equal(await text('page.eval', { script: 'document.cookie' }), 'Running a script in the page');
  assert.equal(await text('page.dialog', { action: 'accept' }), 'Answering a page dialog');
  assert.equal(await text('page.dialog', { action: 'dismiss' }), 'Answering a page dialog');
  assert.equal(await text('page.dialog', { action: 'status' }), 'Checking for a page dialog');
  assert.equal(await text('page.dialog', {}), 'Checking for a page dialog');
  assert.equal(await text('downloads.list', {}), 'Checking downloads');
  assert.equal(await text('downloads.wait', {}), 'Waiting for a download');
});

test('a name is cut to 40 characters with an ellipsis, whitespace collapsed', async () => {
  const long = 'x'.repeat(60);
  assert.equal(await text('input.click', {}, { name: long }), `Clicking ${L}${'x'.repeat(40)}…${R}`);
  assert.equal(await text('input.click', {}, { name: 'y'.repeat(40) }), `Clicking ${L}${'y'.repeat(40)}${R}`);
  assert.equal(await text('input.click', {}, { name: 'a  b\n\tc ' }), `Clicking ${L}a b c${R}`);
  // Surrogate pairs are not split.
  const t = await text('input.click', {}, { name: '\u{1F600}'.repeat(45) });
  assert.equal(Array.from(t).filter(c => c === '\u{1F600}').length, 40);
  // A step built elsewhere with a long name is cut again when it is turned into text.
  const { stepText } = await import('../steps.js');
  assert.equal(stepText({ key: 'input.click', args: { name: long } }), `Clicking ${L}${'x'.repeat(40)}…${R}`);
});

test('no typed text, key characters or values in any step', async () => {
  const { stepOf, stepText } = await import('../steps.js');
  const secret = 'S3cr3t-value';
  const cases = [
    ['input.type', { text: secret, clear: true, submit: true }],
    ['input.press', { key: secret.slice(0, 1) }],
    ['input.select', { values: [secret] }],
    ['input.fill', { fields: [{ target: 'e1', value: secret, label: secret }] }],
    ['page.eval', { script: secret }],
    ['page.fetch', { url: 'https://x.example/?t=' + secret, headers: { authorization: secret }, body: secret }],
    ['page.dialog', { action: 'accept', text: secret }],
    ['tabs.navigate', { url: 'https://x.example/?t=' + secret }],
    ['tabs.open', { url: 'https://x.example/?t=' + secret }],
    ['input.upload', { files: ['/home/me/' + secret] }]
  ];
  for (const [m, p] of cases) {
    const s = stepOf(m, p, {});
    assert.ok(!JSON.stringify(s).includes(secret), m + ' step ' + JSON.stringify(s));
    assert.ok(!stepText(s).includes(secret), m + ' text');
  }
});

test('steps are { key, args } and unknown commands get a neutral text', async () => {
  const { stepOf, stepText } = await import('../steps.js');
  const s = stepOf('input.click', {}, { name: 'Go' });
  assert.deepEqual(s, { key: 'input.click', args: { name: 'Go' } });
  assert.equal(stepText(stepOf('something.new', {})), 'Running a command');
  assert.equal(stepText(stepOf('tabs.open', null, null)), 'Opening a page');
  assert.equal(stepText(null), '');
});

test('the decisions list uses the imperative of the same table', async () => {
  const { stepOf, stepImperative } = await import('../steps.js');
  assert.equal(stepImperative(stepOf('input.click', {}, { name: 'Send invoice' })), `Click ${L}Send invoice${R}`);
  assert.equal(stepImperative(stepOf('input.upload', { files: ['/a', '/b'] })), 'Upload 2 files');
  assert.equal(stepImperative(stepOf('tabs.navigate', { url: 'https://partner.example/' })), 'Go to partner.example');
  assert.equal(stepImperative(stepOf('tabs.close', {})), 'Closing the tab');
});
