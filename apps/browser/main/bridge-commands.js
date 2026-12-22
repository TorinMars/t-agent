'use strict';
// Item 2.2: the commands the engine sends over the bridge (the v1 methods of services/browser-bridge.js), answered with the tabs of this app.
// "Built: the bridge client (item 2.2)" in docs/design/browser-app-engine-connection.md. The commands are written against a small `host`
// (bridge-host.js is the Electron one; the tests give a fake), so every rule here is unit-tested without a window.
//
// The rules, the same as the extension's where this app can keep them:
//   - a tab is used only by the session that opened it (tabs.open): another session gets TAB_HANDED_TO_OTHER, the person's own tabs
//     TAB_NOT_ALLOWED. Handing a tab over comes with the gate's screens (item 2.5);
//   - only http and https pages are driven (TAB_NOT_SCRIPTABLE), and a command with no session is refused when the engine binds sessions;
//   - a risky action (lib/browser-shared/risk.js `classify`: pay, delete, send, secret, script, ...) asks the person in the extension; the app has
//     no question screen until item 2.5, so it answers ACTION_DENIED and does nothing (`approve` is the hook item 2.5 fills in);
//   - every answer is redacted (lib/browser-shared/redact.js) before it leaves, as the extension does;
//   - what the app cannot do yet answers NOT_SUPPORTED_BY_APP (item 2.4 brings most of it), never a silent success.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { pageHandlers, screenshot, screenshotParams } = require('./cdp-page');
const { inputHandlers, typeSteps } = require('./cdp-input');
const { createNetCapture } = require('./cdp-net'); // item 2.4
const { createRecording } = require('./recording'); // item 2.4
const { createDownloadsBridge } = require('./downloads-bridge'); // item 2.4

// The methods answered now, and the ones that answer NOT_SUPPORTED_BY_APP. Together they are every v1 method of the server
// (test/browser-app-bridge.test.js compares both lists with METHODS of services/browser-bridge.js), so the engine sends them all and gets a clear answer.
const SUPPORTED = Object.freeze([
  'tabs.list', 'tabs.open', 'tabs.close', 'tabs.navigate', 'tabs.activate', 'tabs.reveal', 'debug.detach',
  'page.snapshot', 'page.query', 'page.eval', 'page.screenshot',
  'input.click', 'input.type', 'input.press', 'input.hover', 'input.scroll', 'input.select',
  'page.wait', 'page.console', 'page.fetch', 'page.dialog', 'input.drag', 'input.upload', 'input.fill', 'input.check', 'input.paste',
  'net.start', 'net.stop', 'net.list', 'net.get', 'record.start', 'record.stop', 'record.mark', 'downloads.list', 'downloads.wait',
]);
// Every v1 method is answered now; a method the server gains before the app does goes here.
const UNSUPPORTED = Object.freeze([
]);
const METHODS = Object.freeze([...SUPPORTED, ...UNSUPPORTED]);
// The options the engine checks in the hello (PARAM_FEATURES of services/browser-bridge.js) before it sends a newer option at all. All are listed, so the engine
// sends the command and this app answers it itself: with its work, or with NOT_SUPPORTED_BY_APP and a clear message, not with "reload the extension".
const WIRE_FEATURES = Object.freeze([
  'session.bind', 'open.record', 'open.window', 'record.frames', 'record.types', 'record.max_body', 'snapshot.filter', 'snapshot.diff', 'shot.zoom', 'shot.annotate',
  'console.filter', 'input.keys', 'input.focused', 'click.expect', 'wait.idle_ignore', 'shot.region',
]);
const SESSIONLESS = new Set(['tabs.list', 'tabs.reveal', 'debug.detach']);
const PAGE_METHODS = new Set(['page.snapshot', 'page.query', 'page.eval', 'page.screenshot', 'input.click', 'input.type', 'input.press', 'input.hover', 'input.scroll', 'input.select',
  'page.wait', 'page.console', 'page.fetch', 'page.dialog', 'input.drag', 'input.upload', 'input.fill', 'input.check', 'input.paste']);
const MODIFIERS = new Set(['Control', 'Meta', 'Shift', 'Alt']);

class CommandError extends Error {
  constructor(code, message) { super(message); this.name = 'CommandError'; this.code = code; }
}
const fail = (code, message) => { throw new CommandError(code, message); };
const scriptable = url => /^https?:\/\//i.test(String(url || ''));

// The shared modules are ES modules: lib/browser-shared in the repository, or the copy `shared/` that scripts/build-browser-app.js puts into the package.
async function loadShared({ dirs = [path.join(__dirname, '..', 'shared'), path.join(__dirname, '..', '..', '..', 'lib', 'browser-shared')], exists = fs.existsSync } = {}) {
  const dir = dirs.find(candidate => exists(path.join(candidate, 'risk.js')));
  if (!dir) throw new Error('lib/browser-shared is missing');
  const load = file => import(pathToFileURL(path.join(dir, file)).href);
  const [risk, site, redact, keys] = await Promise.all([load('risk.js'), load('site.js'), load('redact.js'), load('keys.js')]);
  return { classify: risk.classify, INSPECTED: risk.INSPECTED, siteOf: site.siteOf, redact: redact.redact, cut: redact.cut, typingSteps: keys.typingSteps };
}

// createCommands({ host, shared, approve, onActivity })
//   host      the tab model: see bridge-host.js (tabs(), tab(id), open(url, { active }), close(id), activate(id), navigate(id, { url, action }), page(id, name, args),
//             evaluate(id, expression, { awaitPromise }), screenshot(id, { fullPage }), mouse(id, event), keys(id, text | key), wheel(id, ...), reveal(origin))
//   shared    { classify, INSPECTED, siteOf, redact } of loadShared()
//   approve   async ({ risk, method, tab, session }) => { allowed: boolean }; the default refuses (the question screens are item 2.5)
//   onActivity(tabId, 'working' | 'idle', sessionKey) tells the agent-control indicator
//   emit(event, data) sends an event to the engine (record.items, record.stopped); loadRecorder gives the page recorder's source (tests)
function createCommands({ host, shared, approve = async () => ({ allowed: false }), onActivity = () => {}, emit = () => {}, loadRecorder }) {
  const net = createNetCapture({ host, shared });
  const recording = createRecording({ host, shared, net, send: emit, ...(loadRecorder ? { loadSource: loadRecorder } : {}) });
  const owners = new Map(); // tab id -> session key ('' for a command with no session)
  const last = new Map(); // session key -> the tab it used last
  let welcome = { features: [], ownOrigins: [] };
  const downloads = createDownloadsBridge({
    siteOf: shared.siteOf,
    tabOfContents: contents => { const id = host.tabIdOf ? host.tabIdOf(contents) : null; return id === null ? null : { id, owned: owners.has(id) }; },
  });

  const sessionBound = () => welcome.features.includes('session.bind');
  const keyOf = session => (session && typeof session.key === 'string' ? session.key : '');
  const info = tab => ({ tab_id: tab.id, window_id: tab.windowId, url: tab.url, title: tab.title, active: Boolean(tab.active), how: 'app', capturing: false, recording_id: null });

  // The tab a command is for: named, else the session's last one, else its only one.
  function resolve(params, session) {
    const key = keyOf(session);
    let id = params.tab_id;
    if (id !== undefined && !Number.isInteger(id)) fail('BAD_PARAMS', 'tab_id must be a whole number');
    if (id === undefined) {
      const mine = [...owners].filter(([tab, owner]) => owner === key && host.tab(tab)).map(([tab]) => tab);
      if (last.has(key) && mine.includes(last.get(key))) id = last.get(key);
      else if (mine.length === 1) [id] = mine;
      else if (mine.length > 1) fail('TAB_AMBIGUOUS', 'Several tabs are open for this session: name one with tab_id');
      else fail('TAB_NOT_FOUND', 'This session has no tab: open one with tabs.open');
    }
    const tab = host.tab(id);
    if (!tab) fail('TAB_NOT_FOUND', 'There is no such tab');
    if (!owners.has(id)) fail('TAB_NOT_ALLOWED', 'This is a tab of the person: T-Agent Browser lets a session use only the tabs it opened');
    if (owners.get(id) !== key) fail('TAB_HANDED_TO_OTHER', 'Another session uses this tab');
    return tab;
  }

  const redacted = value => (shared && shared.redact ? shared.redact(value) : value);

  async function guard(method, params, tab, session, context = {}) {
    if (!scriptable(tab.url)) fail('TAB_NOT_SCRIPTABLE', 'Only http and https pages can be driven');
    // An open dialog blocks the page's scripts: say so instead of waiting for them.
    if (method !== 'page.dialog' && host.dialogOf && host.dialogOf(tab.id)) fail('ELEMENT_NOT_INTERACTABLE', 'A JavaScript dialog is open on this tab: look at it and answer it with page.dialog first');
    const risky = ['page.eval', 'page.fetch'].includes(method) || (method === 'page.dialog' && params.action === 'accept') || (shared.INSPECTED || []).includes(method);
    if (!risky) { await recording.beforeAct(tab.id, method, params); return; }
    let seen = null;
    if (shared.INSPECTED.includes(method)) {
      // A drag is judged on the drop target, a fill on its fields.
      const target = method === 'input.press' || (method === 'input.type' && params.focused === true) ? undefined : method === 'input.drag' ? params.to : params.target;
      seen = await host.page(tab.id, 'inspect', method === 'input.fill' ? { fields: params.fields } : { target });
      if (seen && seen.error) throw new CommandError(seen.error.code, seen.error.message);
    }
    const risk = shared.classify(method, params, seen, { url: tab.url, ownOrigins: welcome.ownOrigins, ...context });
    if (!risk) { await recording.beforeAct(tab.id, method, params); return; }
    const answer = await approve({ risk, method, tab: info(tab), session });
    if (!answer || answer.allowed !== true) fail('ACTION_DENIED', `This action asks the person first (${risk.kind}); T-Agent Browser has no question screen yet, so nothing was done`);
    await recording.beforeAct(tab.id, method, params);
  }

  const pageCall = async (tab, name, args) => {
    const answer = await host.page(tab.id, name, args);
    if (answer && answer.error) throw new CommandError(answer.error.code, answer.error.message);
    return answer;
  };

  const modifiersOf = params => {
    if (params.modifiers === undefined) return [];
    if (!Array.isArray(params.modifiers) || params.modifiers.some(item => !MODIFIERS.has(item))) fail('BAD_PARAMS', 'Invalid modifiers');
    return params.modifiers;
  };

  const handlers = {
    'tabs.list': async (params, session) => {
      const key = keyOf(session);
      const all = host.tabs();
      return {
        tabs: all.filter(tab => owners.has(tab.id) && owners.get(tab.id) === key).map(info),
        released: [],
        unmanaged: all.filter(tab => !owners.has(tab.id)).slice(0, 50).map(tab => ({ tab_id: tab.id, url: String(tab.url || '').slice(0, 300), title: String(tab.title || '').slice(0, 120), window_id: tab.windowId })),
      };
    },
    'tabs.open': async (params, session) => {
      if (!scriptable(params.url)) fail('TAB_NOT_SCRIPTABLE', 'Use an HTTP or HTTPS page');
      for (const name of ['active', 'keep']) if (params[name] !== undefined && typeof params[name] !== 'boolean') fail('BAD_PARAMS', `${name} must be true or false`);
      if (params.window !== undefined && !['front', 'back'].includes(params.window)) fail('BAD_PARAMS', 'window must be front or back');
      // Collect the console and hold dialogs from the start; a tab that cannot be attached now is tried again by the command that needs it.
      const adopt = async tab => {
        owners.set(tab.id, keyOf(session));
        last.set(keyOf(session), tab.id);
        if (host.watch) await Promise.resolve(host.watch(tab.id)).catch(() => {});
      };
      if (params.record !== undefined) return recording.open(params, adopt);
      const tab = await host.open(params.url, { active: params.active === true, ...(params.window ? { window: params.window } : {}) });
      await adopt(tab);
      return { tab: info(tab) };
    },
    'tabs.close': async (params, session) => {
      const tab = resolve(params, session);
      host.close(tab.id);
      owners.delete(tab.id);
      return { closed: true };
    },
    'tabs.activate': async (params, session) => {
      const tab = resolve(params, session);
      host.activate(tab.id);
      return { tab: info(host.tab(tab.id) || tab) };
    },
    'tabs.navigate': async (params, session) => {
      const tab = resolve(params, session);
      const action = ['back', 'forward', 'reload'].includes(params.action) ? params.action : 'go';
      if (action === 'go') {
        if (!params.url) fail('BAD_PARAMS', 'Supply url or action');
        if (!scriptable(params.url)) fail('TAB_NOT_SCRIPTABLE', 'Use an HTTP or HTTPS page');
      }
      const done = await host.navigate(tab.id, { url: params.url, action, wait: params.wait === 'none' ? 'none' : 'load' });
      return { tab: info(done) };
    },
    'tabs.reveal': async params => {
      let origin = null;
      try { const url = new URL(params.origin); if (/^https?:$/.test(url.protocol) && url.origin === params.origin) origin = url.origin; } catch { /* not a URL */ }
      if (!origin) fail('BAD_PARAMS', 'origin must be an http or https origin');
      return host.reveal(origin);
    },
    'debug.detach': async (params, session) => {
      const key = keyOf(session);
      const ids = params.tab_id !== undefined ? [resolve(params, session).id] : [...owners].filter(([id, owner]) => owner === key && host.tab(id)).map(([id]) => id);
      let detached = false;
      for (const id of ids) {
        // A recording and a net capture need the debugger: they end first (the recording sends its last items and `record.stopped`).
        await recording.stop(id, 'detached');
        net.drop(id);
        detached = Boolean(host.detach && host.detach(id)) || detached;
      }
      return { detached };
    },
    'page.snapshot': async (params, session) => {
      if (params.mode !== undefined && !['outline', 'text', 'html'].includes(params.mode)) fail('BAD_PARAMS', 'Unknown snapshot mode');
      if (params.filter !== undefined && params.filter !== 'interactive') fail('BAD_PARAMS', 'filter must be interactive');
      if (params.diff !== undefined && typeof params.diff !== 'boolean') fail('BAD_PARAMS', 'diff must be true or false');
      const tab = resolve(params, session);
      await guard('page.snapshot', params, tab, session);
      return pageCall(tab, 'snapshot', { mode: params.mode || 'outline', selector: params.selector || null, filter: params.filter || null, maxBytes: Number.isInteger(params.max_bytes) && params.max_bytes > 0 ? Math.min(params.max_bytes, 2_000_000) : 200_000, ...(params.diff === true ? { diff: true } : {}) });
    },
    'page.query': async (params, session) => {
      if (typeof params.selector !== 'string' || !params.selector) fail('BAD_PARAMS', 'selector is required');
      const tab = resolve(params, session);
      await guard('page.query', params, tab, session);
      return pageCall(tab, 'query', { selector: params.selector, all: params.all === true, limit: Number.isInteger(params.limit) && params.limit > 0 ? Math.min(params.limit, 200) : 20 });
    },
    'page.eval': async (params, session) => {
      if (typeof params.expression !== 'string') fail('BAD_PARAMS', 'expression is required');
      const tab = resolve(params, session);
      await guard('page.eval', params, tab, session);
      let answer;
      try { answer = await host.evaluate(tab.id, params.expression, { awaitPromise: params.await_promise !== false }); } catch (error) { fail('EVAL_FAILED', error && error.message ? error.message : 'Evaluation failed'); }
      const text = JSON.stringify(answer.value === undefined ? null : answer.value);
      const truncated = text.length > 1_048_576;
      return { value: truncated ? text.slice(0, 1_048_576) : answer.value === undefined ? null : answer.value, type: answer.type, truncated };
    },
    'page.screenshot': async (params, session) => {
      const throughCdp = screenshotParams(params, fail);
      const tab = resolve(params, session);
      await guard('page.screenshot', params, tab, session);
      if (throughCdp) return screenshot({ host, pageCall, fail }, tab, params);
      return { mime: 'image/png', ...await host.screenshot(tab.id, {}) };
    },
    'input.click': async (params, session) => {
      const point = Number.isFinite(params.target?.x) && Number.isFinite(params.target?.y);
      if (params.expect_text !== undefined && (typeof params.expect_text !== 'string' || !params.expect_text)) fail('BAD_PARAMS', 'expect_text is a non-empty string for a click');
      if (params.expect_text !== undefined && !point) fail('BAD_PARAMS', 'expect_text goes with a click at x,y');
      if (params.button !== undefined && !['left', 'right', 'middle'].includes(params.button)) fail('BAD_PARAMS', 'Unknown mouse button');
      if (params.count !== undefined && (!Number.isInteger(params.count) || params.count < 1 || params.count > 3)) fail('BAD_PARAMS', 'count must be 1, 2, or 3');
      const modifiers = modifiersOf(params);
      const tab = resolve(params, session);
      await guard('input.click', params, tab, session);
      const where = await pageCall(tab, 'locate', params.target);
      // A click at x,y says what is at that point right before it, and does nothing when expect_text is not found there.
      const hit = point ? await pageCall(tab, 'hit', { x: where.x, y: where.y, expect: params.expect_text }) : null;
      await host.mouse(tab.id, { type: 'click', x: where.x, y: where.y, button: params.button || 'left', count: params.count || 1, modifiers });
      if (hit && hit.tag) return { clicked: { ref: hit.ref, tag: hit.tag, name: hit.name, text: hit.text } };
      return where.tag ? { clicked: { ref: params.target && params.target.ref ? params.target.ref : null, tag: where.tag, name: where.name } } : { clicked: { ref: null, tag: null, name: null } };
    },
    'input.hover': async (params, session) => {
      const tab = resolve(params, session);
      await guard('input.hover', params, tab, session);
      const where = await pageCall(tab, 'locate', params.target);
      await host.mouse(tab.id, { type: 'move', x: where.x, y: where.y, modifiers: modifiersOf(params) });
      return {};
    },
    'input.scroll': async (params, session) => {
      for (const name of ['dx', 'dy']) if (params[name] !== undefined && !Number.isFinite(params[name])) fail('BAD_PARAMS', `${name} must be a number`);
      const tab = resolve(params, session);
      await guard('input.scroll', params, tab, session);
      const where = params.target ? await pageCall(tab, 'locate', params.target) : { x: 200, y: 200 };
      await host.mouse(tab.id, { type: 'wheel', x: where.x, y: where.y, dx: params.dx ?? 0, dy: params.dy ?? 600 });
      return {};
    },
    'input.type': async (params, session) => {
      if (typeof params.text !== 'string') fail('BAD_PARAMS', 'text must be a string');
      if (params.focused === true && params.target) fail('BAD_PARAMS', 'focused takes no target');
      if (params.keys !== undefined && typeof params.keys !== 'boolean') fail('BAD_PARAMS', 'keys must be true or false');
      const tab = resolve(params, session);
      await guard('input.type', params, tab, session);
      await pageCall(tab, 'focus', { target: params.focused === true ? undefined : params.target, clear: params.clear === true });
      if (params.text && params.keys === true) await typeSteps(host, tab.id, shared.typingSteps(params.text));
      else if (params.text) await host.keys(tab.id, { text: params.text });
      if (params.submit) await host.keys(tab.id, { key: 'Enter' });
      return {};
    },
    'input.press': async (params, session) => {
      if (typeof params.key !== 'string' || !params.key) fail('BAD_PARAMS', 'key is required');
      const tab = resolve(params, session);
      await guard('input.press', params, tab, session);
      if (params.target) await pageCall(tab, 'focus', { target: params.target });
      await host.keys(tab.id, { key: params.key, modifiers: modifiersOf(params) });
      return {};
    },
    'input.select': async (params, session) => {
      if (!Array.isArray(params.values)) fail('BAD_PARAMS', 'values must be an array');
      const tab = resolve(params, session);
      await guard('input.select', params, tab, session);
      return pageCall(tab, 'select', { target: params.target, values: params.values });
    },
  };

  // The methods of item 2.3 (cdp-page.js, cdp-input.js).
  Object.assign(handlers, pageHandlers({ host, resolve, guard, pageCall, fail, redacted }), inputHandlers({ host, resolve, guard, pageCall, fail, redacted }));
  // Item 2.4: the network log, recordings and downloads. This stays last: the recording wraps the handlers above whose actions it records.
  const context = { resolve, fail, scriptable, handlers: { ...handlers } };
  Object.assign(handlers, net.handlers(context), recording.handlers(context), downloads.handlers(context));

  async function dispatch({ method, params = {}, session = null }) {
    if (!params || typeof params !== 'object' || Array.isArray(params)) fail('BAD_PARAMS', 'params must be an object');
    if (UNSUPPORTED.includes(method)) fail('NOT_SUPPORTED_BY_APP', `${method} is not in T-Agent Browser yet`);
    const handler = handlers[method];
    if (!handler) fail('UNKNOWN_METHOD', `T-Agent Browser does not know ${String(method).slice(0, 60)}`);
    if (sessionBound() && !keyOf(session) && !SESSIONLESS.has(method)) fail('TAB_NOT_ALLOWED', 'This command comes from no T-Agent session, so it cannot use a browser tab');
    const key = keyOf(session);
    let touched = null;
    try {
      if (PAGE_METHODS.has(method) || method.startsWith('tabs.')) {
        // The indicator names the tab this command works in.
        const wanted = Number.isInteger(params.tab_id) ? params.tab_id : last.get(key);
        if (Number.isInteger(wanted) && owners.get(wanted) === key) { touched = wanted; onActivity(wanted, 'working', key); downloads.noteCommand(wanted, method, key, host.tab(wanted)?.url); }
      }
      const result = await handler(params, session);
      const id = result && result.tab && Number.isInteger(result.tab.tab_id) ? result.tab.tab_id : Number.isInteger(params.tab_id) ? params.tab_id : null;
      if (Number.isInteger(id) && owners.get(id) === key) { last.set(key, id); touched = id; onActivity(id, 'working', key); }
      // `net get --raw` is the one answer the caller asked for unredacted.
      return method === 'net.get' && params.raw === true ? result : redacted(result);
    } finally {
      if (touched !== null) onActivity(touched, 'idle', key);
    }
  }

  return {
    dispatch,
    downloadStarted: (item, contents) => downloads.started(item, contents),
    setWelcome(next) { welcome = { features: Array.isArray(next && next.features) ? next.features : [], ownOrigins: Array.isArray(next && next.ownOrigins) ? next.ownOrigins : [] }; },
    // A tab closed by the person or by a page: it is no one's any more.
    forget(id) { owners.delete(id); for (const [key, tab] of last) if (tab === id) last.delete(key); },
    ownerOf: id => (owners.has(id) ? owners.get(id) : null),
  };
}

module.exports = { SUPPORTED, UNSUPPORTED, METHODS, WIRE_FEATURES, CommandError, loadShared, createCommands };
