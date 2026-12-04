const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function start(status) {
  const elements = new Map();
  const requests = [];
  const document = { getElementById(id) {
    if (!elements.has(id)) elements.set(id, { innerHTML: '', textContent: '', hidden: true, addEventListener() {} });
    return elements.get(id);
  } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'auth.js'), 'utf8'), {
    document, URL, URLSearchParams, location: { search: '', pathname: '/auth/setup' }, navigator: { userAgent: 'iPhone Mobile' },
    async fetch(url, options) {
      requests.push({ url, options });
      return { ok: true, async json() {
        return url === '/auth/status' ? status : { secret: 'TESTSECRET', qr: 'data:image/png;base64,TEST', uri: 'otpauth://totp/T-Agent', replacing: false };
      } };
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  return { elements, requests };
}

test('unbound page directly shows a QR code without an initialization password', async () => {
  const app = await start({ bound: false, authenticated: false });
  assert.deepEqual(app.requests.map(request => request.url), ['/auth/status', '/auth/setup/start']);
  assert.equal(app.requests[1].options.body, '{}');
  assert.match(app.elements.get('auth-content').innerHTML, /binding-qr/);
  assert.doesNotMatch(app.elements.get('auth-content').innerHTML, /initialization/);
  assert.equal(app.elements.get('binding-qr').src, 'data:image/png;base64,TEST');
});

test('bound remote pages still require the authenticator login', async () => {
  const app = await start({ bound: true, authenticated: false });
  assert.deepEqual(app.requests.map(request => request.url), ['/auth/status']);
  assert.match(app.elements.get('auth-content').innerHTML, /login-form/);
});

// Logs in on a page opened with the given address, device and screen, and returns the return_to the page sent and where it went afterwards.
async function logIn({ search = '', userAgent, maxTouchPoints = 0, screen }) {
  const elements = new Map();
  const handlers = new Map();
  const requests = [];
  let went = null;
  const element = id => {
    if (!elements.has(id)) elements.set(id, { innerHTML: '', textContent: '', hidden: true, value: '', querySelectorAll: () => [], setAttribute() {}, addEventListener: (type, handler) => handlers.set(`${id}:${type}`, handler) });
    return elements.get(id);
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'auth.js'), 'utf8'), {
    document: { getElementById: element },
    URL, URLSearchParams, location: { search, pathname: '/torin/hide/login', replace: url => { went = url; } }, navigator: { userAgent, maxTouchPoints }, screen,
    async fetch(url, options) {
      requests.push({ url, body: options && options.body ? JSON.parse(options.body) : null });
      return { ok: true, async json() { return url.endsWith('/status') ? { bound: true, authenticated: false } : { success: true, redirect: JSON.parse(options.body).return_to }; } };
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  element('login-code').value = '123456';
  await handlers.get('login-form:submit')({ preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  return { sent: requests.find(request => request.url.endsWith('/login')).body.return_to, went };
}

test('after the login every device goes to the same page: /h5 when that address asked (an iPhone Home Screen app), / otherwise (the old /web too)', async () => {
  const iphone = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', maxTouchPoints: 5, screen: { width: 390, height: 844 } };
  const mac = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15', maxTouchPoints: 0, screen: { width: 1728, height: 1117 } };
  for (const device of [iphone, { ...iphone, userAgent: mac.userAgent }, mac]) {
    for (const search of ['', '?return_to=/h5', '?return_to=/web', '?return_to=/']) {
      const target = search === '?return_to=/h5' ? '/h5' : '/';
      assert.deepEqual(await logIn({ ...device, search }), { sent: target, went: target }, `${device.userAgent.slice(0, 30)} ${search}`);
    }
    // An old /web?openTerminal=… notification link: the query survives the login, the path becomes /.
    assert.deepEqual(await logIn({ ...device, search: '?return_to=%2Fweb%3FopenTerminal%3Dx' }), { sent: '/?openTerminal=x', went: '/?openTerminal=x' });
  }
});

// The 6-digit code field takes "123 456" or "123-456" (no maxlength to cut it first), recovery codes are left alone, and a wrong code leaves the field focused and selected.
test('the login code field cleans a spaced code and selects a wrong code', async () => {
  const elements = new Map();
  const handlers = new Map();
  let focused = 0;
  let selected = 0;
  const element = id => {
    if (!elements.has(id)) elements.set(id, { innerHTML: '', textContent: '', hidden: true, value: '', querySelectorAll: () => [], setAttribute() {}, removeAttribute() {}, focus() { focused += 1; }, select() { selected += 1; }, addEventListener: (type, handler) => { const key = `${id}:${type}`; const before = handlers.get(key); handlers.set(key, before ? (...args) => { before(...args); return handler(...args); } : handler); } }); // a real element runs every listener in order (the digits cleaner, then the auto-submit)
    return elements.get(id);
  };
  const sent = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'auth.js'), 'utf8'), {
    document: { getElementById: element }, URL, URLSearchParams, location: { search: '', pathname: '/auth/login', replace() {} }, navigator: { userAgent: 'x', maxTouchPoints: 0 },
    async fetch(url, options) {
      if (url.endsWith('/status')) return { ok: true, async json() { return { bound: true, authenticated: false }; } };
      sent.push(JSON.parse(options.body).code);
      return { ok: false, status: 401, async json() { return { error: 'AUTH_CODE_INVALID' }; } };
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(element('auth-content').innerHTML, /maxlength/);
  const input = element('login-code');
  for (const [typed, clean] of [['123 456', '123456'], ['123-456', '123456'], [' 12 34 56 78', '123456'], ['12a', '12']]) {
    input.value = typed;
    handlers.get('login-code:input')();
    assert.equal(input.value, clean, typed);
  }
  input.value = '654 321';
  await handlers.get('login-form:submit')({ preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, ['654321']);
  assert.equal(element('auth-error').hidden, false);
  assert.deepEqual([focused, selected], [1, 1]);
  // Recovery mode keeps the code as typed.
  handlers.get('toggle-recovery:click')({ target: element('toggle-recovery') });
  input.value = 'ab12-cd34-ef56';
  handlers.get('login-code:input')();
  assert.equal(input.value, 'ab12-cd34-ef56');
});
