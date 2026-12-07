const test = require('node:test');
const assert = require('node:assert/strict');

// The pure parts of the files, upload and sign-in package: the viewer's More menu, the Test upload sentences and CORS probe, the passkey hint.

test('agentPath is the path the agent on that engine would use', async () => {
  const { agentPath } = await import('../scripts/h5-shell/file-actions.mjs');
  assert.equal(agentPath('/work/app/', 'docs/plan.md'), '/work/app/docs/plan.md');
  assert.equal(agentPath('/work/app', './a.txt'), '/work/app/a.txt');
  assert.equal(agentPath('', '/etc/hosts'), '/etc/hosts');
  assert.equal(agentPath('/work/app', '~/notes.md'), '~/notes.md');
  assert.equal(agentPath('', 'DESIGN.md'), 'DESIGN.md');
});

test('the viewer menu disables what cannot work, with its reason', async () => {
  const { fileMenu } = await import('../scripts/h5-shell/file-actions.mjs');
  const ready = { status: 'ready', content: 'x' };
  const all = fileMenu({ design: ready, ready: true, hasSession: true });
  assert.deepEqual(all.map(item => [item.id, item.disabled]), [['copy', false], ['insert', false], ['download', false]]);
  const noSession = fileMenu({ design: ready, ready: true, hasSession: false });
  assert.equal(noSession[1].disabled, true);
  assert.equal(noSession[1].reason, 'No session is shown to insert into');
  assert.equal(noSession[0].disabled, false);
  const missing = fileMenu({ design: { status: 'missing' }, ready: false, hasSession: true });
  assert.equal(missing[2].disabled, true);
  assert.equal(missing[2].reason, 'The file is not loaded');
  assert.equal(fileMenu({ design: { status: 'ready', src: '/x/raw?path=a.pdf' }, ready: true, hasSession: true })[2].disabled, false);
});

test('downloadFile saves text from what was read and other files from their address', async () => {
  const { downloadFile } = await import('../scripts/h5-shell/file-actions.mjs');
  const made = [];
  const doc = { createElement: () => { const link = { click() { made.push(link); }, remove() {} }; link.style = {}; return link; }, body: { appendChild() {} } };
  const urls = { createObjectURL: () => 'blob:x', revokeObjectURL() {} };
  assert.equal(downloadFile({ name: 'a.js', content: 'let a;' }, { doc, urls }), true);
  assert.equal(made[0].href, 'blob:x');
  assert.equal(made[0].download, 'a.js');
  assert.equal(downloadFile({ name: 'a.pdf', src: '/api/raw?path=a.pdf' }, { doc, urls }), true);
  assert.equal(made[1].href, '/api/raw?path=a.pdf');
  assert.equal(downloadFile({ name: 'x' }, { doc, urls }), false);
});

test('Test upload sentences: each step says what to change', async () => {
  const { stepText, TEST_SUCCESS } = await import('../scripts/h5-shell/oss-test.mjs');
  const texts = ['credentials', 'bucket', 'object', 'cors', 'refused', 'other'].map(step => stepText(step, { origin: 'https://t.example', code: 'AccessDenied' }));
  assert.equal(new Set(texts).size, texts.length);
  assert.match(stepText('cors', { origin: 'https://t.example' }), /allows POST from https:\/\/t\.example\.$/);
  assert.match(stepText('refused', { code: 'AccessDenied' }), /\(AccessDenied\)/);
  assert.equal(stepText('refused', { code: 'AccessDenied', detail: 'OSS rejected the upload (AccessDenied) · why' }), 'The bucket refused the test file sent from this page · OSS rejected the upload (AccessDenied) · why');
  assert.match(TEST_SUCCESS, /CORS rule allows this page/);
});

function fakeXhr(outcome) {
  return class {
    open(method, url) { this.method = method; this.url = url; }
    send(form) { this.form = form; setTimeout(() => { if (outcome.error) this.onerror(); else { this.status = outcome.status; this.responseText = outcome.text || ''; this.onload(); } }, 0); }
  };
}
class Form { constructor() { this.parts = []; } append(name, value, file) { this.parts.push([name, value, file]); } }
class Blob2 { constructor(parts) { this.parts = parts; } }

test('probeCors: accepted, refused with the bucket reading the answer, or blocked', async () => {
  const { probeCors } = await import('../scripts/h5-shell/oss-test.mjs');
  const run = (outcome) => probeCors('https://b.oss-cn-hangzhou.aliyuncs.com', { key: 'k', policy: 'p' }, { XHR: fakeXhr(outcome), FormDataType: Form, BlobType: Blob2 });
  assert.deepEqual(await run({ status: 200 }), { step: null });
  assert.deepEqual(await run({ status: 403, text: '<Error><Code>AccessDenied</Code></Error>' }), { step: 'refused', code: 'AccessDenied' });
  assert.deepEqual(await run({ error: true }), { step: 'cors' });
});

test('probeCors: a refusal carries the reason that `explain` gives, with the service and the address of the page', async () => {
  const { probeCors } = await import('../scripts/h5-shell/oss-test.mjs');
  const seen = [];
  const explain = input => { seen.push(input); return { text: 'REASON' }; };
  const text = '<Error><Code>AccessDenied</Code><Message>m</Message></Error>';
  const answer = await probeCors('https://b.cos.ap-guangzhou.myqcloud.com', { key: 'k', policy: 'p' }, { XHR: fakeXhr({ status: 403, text }), FormDataType: Form, BlobType: Blob2, explain, service: 'cos', origin: 'https://t.example' });
  assert.deepEqual(answer, { step: 'refused', code: 'AccessDenied', detail: 'REASON' });
  assert.deepEqual(seen, [{ status: 403, text, cos: true, origin: 'https://t.example', fields: { key: 'k', policy: 'p' } }]);
});

test('the passkey hint: only after a code sign-in, once, and not when a passkey exists', async () => {
  const { shouldOffer, offerPasskey } = await import('../scripts/h5-shell/passkey-hint.mjs');
  const none = { usable: true, passkeys: [] };
  assert.equal(shouldOffer({ marker: '1', shown: false, canUse: true, listing: none }), true);
  assert.equal(shouldOffer({ marker: null, shown: false, canUse: true, listing: none }), false);
  assert.equal(shouldOffer({ marker: '1', shown: true, canUse: true, listing: none }), false);
  assert.equal(shouldOffer({ marker: '1', shown: false, canUse: false, listing: none }), false);
  assert.equal(shouldOffer({ marker: '1', shown: false, canUse: true, listing: { usable: false, passkeys: [] } }), false);
  assert.equal(shouldOffer({ marker: '1', shown: false, canUse: true, listing: { usable: true, passkeys: [{ id: 'a' }] } }), false);

  const win = { PublicKeyCredential() {}, navigator: { credentials: { get() {}, create() {} } } };
  const setup = (stored, listing) => {
    const store = { ...stored };
    const notices = [];
    const opened = [];
    const ui = { notify: (message, type, options) => notices.push({ message, type, options }), actions: { openSettings: id => opened.push(id) } };
    const keys = { get: (key, area) => store[`${area}:${key}`] || null, set: (key, value, area) => { if (value === null) delete store[`${area}:${key}`]; else store[`${area}:${key}`] = value; } };
    const request = async () => listing;
    return { store, notices, opened, ui, keys, request };
  };
  const first = setup({ 'session:ta-code-login': '1' }, none);
  assert.equal(await offerPasskey({ ui: first.ui, keys: first.keys, request: first.request, win }), true);
  assert.equal(first.notices[0].message, 'Sign in faster next time');
  assert.equal(first.notices[0].options.action.label, 'Add a passkey');
  first.notices[0].options.action.run();
  assert.deepEqual(first.opened, ['passkeys']);
  assert.equal(first.store['session:ta-code-login'], undefined, 'the marker is used up');
  assert.equal(first.store['local:ta-passkey-hint-shown'], '1');
  assert.equal(await offerPasskey({ ui: first.ui, keys: first.keys, request: first.request, win }), false);
  const passkeyLogin = setup({}, none); // no marker: a passkey or a hand-over sign-in
  assert.equal(await offerPasskey({ ui: passkeyLogin.ui, keys: passkeyLogin.keys, request: passkeyLogin.request, win }), false);
  const have = setup({ 'session:ta-code-login': '1' }, { usable: true, passkeys: [{ id: 'a' }] });
  assert.equal(await offerPasskey({ ui: have.ui, keys: have.keys, request: have.request, win }), false);
  assert.equal(have.notices.length, 0);
  const noWebauthn = setup({ 'session:ta-code-login': '1' }, none);
  assert.equal(await offerPasskey({ ui: noWebauthn.ui, keys: noWebauthn.keys, request: noWebauthn.request, win: {} }), false);
});
