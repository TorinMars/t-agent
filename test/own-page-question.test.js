// A session's browser control on T-Agent's own page is always asked about ("own_page" in docs/design/browser-permissions.md), in both kinds of paired
// browser, so it cannot give the answer to a request of `tcli settings` there unseen: whatever the mode of the handover, whoever opened the tab, and whatever
// "Always allow" answers are kept. The extension (extensions/chrome) and T-Agent Browser (a t-browser checkout in
// T_BROWSER_DIR; its case is skipped without one).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const BROWSER = process.env.T_BROWSER_DIR;

const OWN = 'http://127.0.0.1:3000';
const ACTING = ['input.click', 'input.type', 'input.press', 'input.paste', 'input.drag', 'input.fill', 'input.check', 'input.select', 'input.upload', 'page.eval', 'page.fetch'];
const SESSION = { key: 'eng|21|term-a', task_id: '21', terminal_id: 'term-a', name: 'claude-1', task_title: 'Task', agent: 'claude', engine: 'T01' };

test('the extension: every acting command on the own page is own_page, never "always", and asked in every mode', async () => {
  const risk = await import('../extensions/chrome/risk.js');
  const gates = await import('../extensions/chrome/gate.js');
  const { siteOf } = await import('../extensions/chrome/site.js');
  const site = siteOf(`${OWN}/`);
  assert.ok(site && site.key, 'the own page on this computer is a site, so the question is reached');
  for (const method of ACTING) {
    const found = risk.classify(method, { key: 'Enter' }, { name: 'Allow once' }, { url: `${OWN}/`, ownOrigins: [OWN] });
    assert.deepEqual([found && found.kind, found && found.can_always], ['own_page', false], method);
  }
  const gate = gates.createGate({ now: () => 0, siteOf, inSites: () => true, emit() {} });
  gate.configure({ features: ['session.bind', 'approval'], own_origins: [OWN], engine: { instance_id: 'eng' } });
  // Every "always" there could be, of the server's rules.
  gate.noteRules(SESSION, [{ site: site.key, kinds: ['own_page', 'submit', 'script'] }]);
  const found = { kind: 'own_page', can_always: false };
  assert.equal(gate.asks(1, SESSION, found, { handed: false, siteKey: site.key }), true, 'a tab the session opened');
  for (const mode of ['ask', 'free']) {
    gate.handOver(2, { session: SESSION, url: `${OWN}/`, mode });
    assert.equal(gate.asks(2, SESSION, found, { handed: true, siteKey: site.key }), true, mode);
  }
});

test('T-Agent Browser: a click on the own page waits for the person, whatever the rules say', { skip: !BROWSER && 'set T_BROWSER_DIR to a t-browser checkout' }, async () => {
  const { createCommands, loadShared } = require(path.resolve(BROWSER, 'main', 'bridge-commands'));
  const store = new Map([[1, { id: 1, windowId: 1, url: `${OWN}/`, title: 'T-Agent', active: true }]]);
  let mouse = 0;
  const host = {
    tabs: () => [...store.values()], tab: id => store.get(id) || null,
    async open(url) { const tab = { id: 10, windowId: 1, url, title: url, active: false }; store.set(tab.id, tab); return tab; },
    close: id => store.delete(id), activate() {},
    async navigate(id, { url }) { store.get(id).url = url; return store.get(id); },
    async page(id, name) { return name === 'inspect' ? { found: true, tag: 'button', role: 'button', name: 'Allow once', button_like: true } : name === 'locate' ? { x: 5, y: 5, tag: 'button', name: 'Allow once' } : {}; },
    async mouse() { mouse += 1; }, async keys() {},
  };
  const asked = [];
  const commands = createCommands({ host, shared: await loadShared(), approve: async question => { asked.push(question); return { outcome: 'denied' }; }, emit() {}, timers: { now: () => 0, setTimer: () => 0, clearTimer() {} } });
  commands.setWelcome({ features: ['session.bind', 'approval'], ownOrigins: [OWN], engine: { instance_id: 'eng' } });
  const run = (method, params) => commands.dispatch({ method, params, session: SESSION, cmdId: `c_${asked.length}`, rules: [{ site: OWN, kinds: ['own_page', 'submit'] }] });
  const { tab } = await run('tabs.open', { url: `${OWN}/` });
  await assert.rejects(run('input.click', { tab_id: tab.tab_id, target: { ref: 'e1' } }));
  assert.equal(mouse, 0, 'nothing was clicked');
});

test('the pages of the linked engines are own pages too: a session must not answer its own request on one of them', async () => {
  const { sharedOwnOrigins } = require('../services/browser-bridge');
  const found = sharedOwnOrigins({
    owner: () => 'local',
    addresses: ({ ownerId }) => {
      assert.equal(ownerId, 'local');
      return { port: 3000, urls: [`${OWN}`, 'https://t01.example.net'], linked: [{ instance_id: 'k', urls: ['https://k01.example.net', 'http://10.8.8.11:3000'] }] };
    },
  });
  assert.deepEqual(found, [OWN, 'https://t01.example.net', 'https://k01.example.net', 'http://10.8.8.11:3000']);
  // What the bridge tells the browser, and what the browser then asks about.
  const risk = await import('../extensions/chrome/risk.js');
  const origins = found.map(url => new URL(url).origin);
  for (const url of ['https://k01.example.net/h5', 'http://10.8.8.11:3000/']) {
    assert.equal(risk.classify('input.click', {}, { name: 'Allow once' }, { url, ownOrigins: origins }).kind, 'own_page', url);
  }
  // Nothing is cut off at ten: this engine's names come first, the linked engines' after them.
  const gates = await import('../extensions/chrome/gate.js');
  const { siteOf } = await import('../extensions/chrome/site.js');
  const gate = gates.createGate({ now: () => 0, siteOf, inSites: () => true, emit() {} });
  gate.configure({ features: ['session.bind', 'approval'], own_origins: Array.from({ length: 20 }, (_, i) => `https://e${i}.example.net`), engine: { instance_id: 'eng' } });
  assert.equal(gate.conn.ownOrigins.length, 20);
});

test('the server never keeps an "Always allow" for the own page', () => {
  const source = require('node:fs').readFileSync(require.resolve('../services/browser-approvals'), 'utf8');
  assert.match(source, /NEVER_ALWAYS = new Set\(\[[^\]]*'own_page'/);
});
