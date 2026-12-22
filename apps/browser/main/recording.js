'use strict';
// Item 2.4: recordings of a tab (`record.start|stop|mark`, `tabs.open` with `record`), with the items of the Chrome extension, so
// `tcli browser record`, `tcli browser workflow` and `tcli site` read them alike: `record.items` events carry request / response / ws (from
// cdp-net.js), console, nav, the person's actions and DOM changes (the extension's own page recorder, installRecorder of
// extensions/chrome/page.js, run over CDP in an isolated world), the agent's actions (source 'agent') and marks.
// "Built: net, recordings, downloads (item 2.4)" in docs/design/browser-app-engine-connection.md.
// Not here: pictures (--frames) and following the tabs a recorded page opens.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const WORLD = 'ta_record';
const BINDING = '__taRecord';
const MARK_MAX = 200;
const RECORDER_WAIT_MS = 3000;
const AGENT_KINDS = {
  'input.click': 'click', 'input.type': 'input', 'input.press': 'key', 'input.paste': 'input', 'input.select': 'change', 'input.hover': 'hover', 'input.scroll': 'scroll',
  'input.fill': 'input', 'input.check': 'change', 'input.upload': 'change', 'input.drag': 'drag',
};
const bytesOf = text => Buffer.byteLength(text, 'utf8');
const failure = (code, message) => Object.assign(new Error(message), { code });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// The recorder of the extension: `shared/recorder-page.js` in the package (scripts/build-browser-app.js copies it there), else the file of the repository.
async function loadRecorderSource({
  files = [path.join(__dirname, '..', 'shared', 'recorder-page.js'), path.join(__dirname, '..', '..', '..', 'extensions', 'chrome', 'page.js')], exists = fs.existsSync,
} = {}) {
  const file = files.find(candidate => exists(candidate));
  if (!file) throw new Error('The page recorder is missing');
  const module = await import(pathToFileURL(file).href);
  return module.installRecorder.toString();
}

// The script put into every new document of a recorded tab (top frame only; the recorder itself looks into same-origin frames). `chrome` is the
// parameter the recorder's `chrome.runtime.sendMessage` resolves to, so its items come to the app through the binding.
function recorderScript(source, id, options) {
  return `(function(chrome){ if (window !== window.top) return; (${source})(${JSON.stringify(id)}, ${JSON.stringify(options)}); })({ runtime: { sendMessage: function (message) { globalThis.${BINDING}(JSON.stringify(message)); return Promise.resolve(); } } });`;
}

function recordOptions(p) {
  for (const key of ['network', 'dom', 'bodies', 'drop_other_types', 'frames']) if (p[key] !== undefined && typeof p[key] !== 'boolean') throw failure('BAD_PARAMS', `${key} must be true or false`);
  const o = { network: p.network ?? true, dom: p.dom ?? true, bodies: p.bodies ?? true, types: null, dropOthers: false, maxBody: null };
  if (p.types !== undefined) {
    if (!Array.isArray(p.types) || !p.types.length || p.types.length > 32 || p.types.some(type => typeof type !== 'string' || !/^[A-Za-z]{1,32}$/.test(type))) throw failure('BAD_PARAMS', 'types must be a list of resource types such as XHR, Fetch, Document');
    o.types = new Set(p.types.map(type => type.toLowerCase()));
  }
  if (p.drop_other_types) {
    if (!o.types) throw failure('BAD_PARAMS', 'drop_other_types needs types');
    o.dropOthers = true;
  }
  if (p.max_body_bytes !== undefined) {
    if (!Number.isInteger(p.max_body_bytes) || p.max_body_bytes < 0) throw failure('BAD_PARAMS', 'max_body_bytes must be a non-negative integer');
    o.maxBody = Math.min(p.max_body_bytes, 2097152);
  }
  if (p.max_frames !== undefined && !p.frames) throw failure('BAD_PARAMS', 'max_frames needs frames');
  if (p.frames) throw failure('NOT_SUPPORTED_BY_APP', 'Pictures of a recording (--frames) are not in T-Agent Browser yet');
  return o;
}

// The network items of a recording, after its filters (the rule of the extension's shapeNetwork).
function shapeNetwork(r, kind, data, cut) {
  if (kind === 'request') return !r.types || r.types.has(String(data.type || '').toLowerCase()) || !r.dropOthers ? data : null;
  const wanted = !r.types || r.types.has(kind === 'ws' ? 'websocket' : String(data.type || '').toLowerCase());
  if (!wanted && r.dropOthers) return null;
  if (wanted && r.maxBody === null) return data;
  const out = { ...data };
  const fit = (holder, key, flag) => {
    if (typeof holder[key] !== 'string') return;
    const c = cut(holder[key], r.maxBody);
    if (c.truncated) { holder[key] = c.text; holder[flag] = true; }
  };
  if (kind === 'ws') {
    if (wanted) fit(out, 'data', 'truncated');
    else { delete out.data; out.body_omitted = 'type'; }
    return out;
  }
  out.request = { ...data.request };
  out.response = { ...data.response };
  if (Array.isArray(data.frames)) out.frames = data.frames.map(f => ({ ...f }));
  if (!wanted) {
    delete out.request.post_data;
    delete out.response.body;
    delete out.response.body_base64;
    if (out.frames) for (const f of out.frames) delete f.data;
    out.body_omitted = 'type';
    return out;
  }
  fit(out.request, 'post_data', 'post_data_truncated');
  fit(out.response, 'body', 'body_truncated');
  if (typeof out.response.body_base64 === 'string' && out.response.body_base64.length > Math.ceil(r.maxBody / 3) * 4) {
    out.response.body_base64 = out.response.body_base64.slice(0, Math.floor(r.maxBody / 3) * 4);
    out.response.body_truncated = true;
  }
  if (out.frames) for (const f of out.frames) fit(f, 'data', 'truncated');
  return out;
}

const hidden = target => !!(target && (target.sensitive || String(target.type || '').toLowerCase() === 'password'));

// `more` is what needs the page: the fields of a fill (with their targets) and the drop target of a drag.
function agentData(method, p, target, more = {}) {
  const data = { source: 'agent', command: method, ...(target ? { target } : {}) };
  if (method === 'input.click') Object.assign(data, { button: p.button || 'left', count: p.count ?? 1 });
  if (method === 'input.type') Object.assign(data, { value: hidden(target) ? `<redacted:${String(p.text).length}>` : p.text, ...(p.clear ? { clear: true } : {}), ...(p.submit ? { submit: true } : {}) });
  // A printable key without Control or Meta may be a character of a password: kept as its length only, like typed text in a secret field.
  if (method === 'input.press') data.key = p.key.length === 1 && !(p.modifiers || []).some(m => m === 'Control' || m === 'Meta') ? '<redacted:1>' : p.key;
  if (method === 'input.select') data.values = hidden(target) ? p.values.map(v => `<redacted:${String(v).length}>`) : p.values;
  if (method === 'input.paste') Object.assign(data, { value: hidden(target) ? `<redacted:${String(p.text ?? '').length}>` : String(p.text ?? ''), paste: true, ...(typeof p.html === 'string' ? { html_length: p.html.length } : {}) });
  if (method === 'input.check') data.checked = p.checked !== false;
  if (method === 'input.upload') data.files = (Array.isArray(p.files) ? p.files : []).map(file => path.basename(String(file)));
  if (method === 'input.fill') data.fields = more.fields;
  if (method === 'input.drag') data.to = more.to || { x: p.to?.x, y: p.to?.y };
  if (method === 'input.scroll') Object.assign(data, { dx: p.dx ?? 0, dy: p.dy ?? 600 });
  if (p.modifiers?.length) data.modifiers = p.modifiers;
  return data;
}

// createRecording({ host, shared, net, send, loadSource, now })
//   net    cdp-net.js createNetCapture()
//   send   (event, data) => sends an event to the engine
function createRecording({ host, shared, net, send = () => {}, loadSource = loadRecorderSource, now = Date.now }) {
  const { redact, cut } = shared;
  const recordings = new Map(); // tab id -> recording
  let source = null;

  function flush(r) {
    while (r.queue.length) {
      const batch = [];
      let bytes = 0;
      while (r.queue.length && batch.length < 200) {
        const size = bytesOf(JSON.stringify(r.queue[0]));
        if (batch.length && bytes + size > 28 * 1024 * 1024) break;
        batch.push(r.queue.shift());
        bytes += size;
      }
      send('record.items', { recording_id: r.id, items: batch });
    }
  }

  const muted = new Set(); // item 2.5
  function item(id, kind, data) {
    if (muted.has(id)) return; // nothing is kept while a site question is open
    const r = recordings.get(id);
    if (!r) return;
    if (kind === 'dom' && !r.dom) return;
    const safe = redact(data);
    const seq = ++r.count;
    r.queue.push({ ...safe, seq, at: Number.isFinite(safe.at) ? safe.at : now(), kind, tab_id: id, tab: id, url: safe.url || r.url });
    if (r.queue.length >= 200) flush(r);
  }

  net.onEmit((id, kind, data) => {
    const r = recordings.get(id);
    if (!r) return;
    if (['request', 'response', 'ws'].includes(kind)) {
      if (!r.network) return;
      data = shapeNetwork(r, kind, data, cut);
      if (!data) return;
    }
    item(id, kind, data);
  });

  net.onMessage((id, method, p) => {
    const r = recordings.get(id);
    if (!r) return;
    if (method === 'Runtime.executionContextCreated') {
      const context = p.context || {};
      if (context.name === WORLD && context.auxData?.frameId === r.frameId) r.contexts.add(context.id);
    } else if (method === 'Runtime.executionContextDestroyed') r.contexts.delete(p.executionContextId);
    else if (method === 'Runtime.executionContextsCleared') r.contexts.clear();
    else if (method === 'Runtime.bindingCalled' && p.name === BINDING) {
      let message = null;
      try { message = JSON.parse(p.payload); } catch { return; }
      if (!message || message.type !== 'record.item' || message.recording_id !== r.id || !message.item) return;
      const { kind } = message.item;
      // Address changes are the app's own nav items; pictures are never sent by a page.
      if (typeof kind !== 'string' || kind === 'nav' || kind === 'frame') return;
      if (kind === 'recorder') r.ready = { ready_state: message.item.ready_state };
      item(id, kind, message.item);
    }
  });
  net.onLost(id => { void stop(id, 'debugger detached'); });

  async function inWorld(r, expression) {
    const ids = [...r.contexts];
    let value = null;
    for (const contextId of ids) {
      try {
        const answer = await r.sendCdp('Runtime.evaluate', { expression, contextId, returnByValue: true });
        if (answer?.result?.value !== undefined) value = answer.result.value;
      } catch { /* that document is gone */ }
    }
    return value;
  }

  // Attaches, starts the network log and puts the page recorder into the current and every later document of the tab.
  async function start(id, params, url) {
    if (recordings.has(id)) throw failure('BAD_PARAMS', 'Recording already running');
    const o = recordOptions(params);
    if (!source) source = await loadSource();
    const held = net.get(id);
    const fresh = !held || (!held.manual && !held.recording);
    // A capture that `net start` runs keeps its own body rules; the recording's filters then apply to its items only.
    const s = await net.open(id, { ...(fresh ? { bodies: o.bodies, body_types: o.types ? [...o.types] : null, ...(o.maxBody !== null ? { max_body_bytes: o.maxBody } : {}) } : {}) });
    const contents = host.contents(id);
    const r = {
      id: `rec_${now().toString(36)}_${Math.random().toString(36).slice(2, 6).padEnd(4, '0')}`,
      started: now(), count: 0, queue: [], url, main: id, dom: o.dom, network: o.network, types: o.types, dropOthers: o.dropOthers, maxBody: o.maxBody,
      contexts: new Set(), ready: null, frameId: null, sendCdp: s.send, contents, handlers: [], openingUntil: 0, agentNav: null,
      options: { network: o.network, dom: o.dom, bodies: o.bodies, types: o.types ? [...o.types] : null, drop_other_types: o.dropOthers, max_body_bytes: o.maxBody },
    };
    s.recording = true;
    recordings.set(id, r);
    try {
      await s.send('Page.enable');
      r.frameId = (await s.send('Page.getFrameTree'))?.frameTree?.frame?.id ?? null;
      await s.send('Runtime.addBinding', { name: BINDING, executionContextName: WORLD });
      r.script = (await s.send('Page.addScriptToEvaluateOnNewDocument', { source: recorderScript(source, r.id, { dom: r.dom, via: 'start' }), worldName: WORLD, runImmediately: true }))?.identifier;
      // Runtime stays enabled between recordings (the debugger is shared), so a world an earlier recording made is not announced again: ask for it.
      const world = r.frameId ? (await s.send('Page.createIsolatedWorld', { frameId: r.frameId, worldName: WORLD }))?.executionContextId : null;
      if (world) r.contexts.add(world);
    } catch (error) {
      await stop(id, null);
      throw failure(error.code || 'DEBUGGER_BUSY', `The recording could not start: ${error.message}`);
    }
    const on = (event, listener) => { contents.on(event, listener); r.handlers.push([event, listener]); };
    on('did-navigate', (_event, to) => navigated(id, to, 'navigation'));
    on('did-navigate-in-page', (_event, to, isMainFrame) => { if (isMainFrame) navigated(id, to, 'history'); });
    on('destroyed', () => { void stop(id, 'tab closed'); });
    r.timer = setInterval(() => flush(r), 1000);
    r.timer.unref?.();
    return r;
  }

  function navigated(id, to, transition) {
    const r = recordings.get(id);
    if (!r) return;
    if (to === 'about:blank' && now() < r.openingUntil) return;
    const agent = r.agentNav && now() < r.agentNav.until ? r.agentNav : null;
    if (!agent?.quiet && to !== r.url) item(id, 'nav', { from: r.url, to, transition, ...(agent ? { source: 'agent', action: agent.action } : {}), url: to });
    if (agent) agent.seen = true;
    r.url = to;
    if (!/^https?:\/\//i.test(to)) void stop(id, 'page not scriptable');
  }

  // Ends a recording; `reason` is reported in record.stopped (null = the start failed, nothing is reported).
  async function stop(id, reason) {
    const r = recordings.get(id);
    if (!r || r.stopping) return null;
    r.stopping = true;
    if (reason !== 'tab closed' && !r.contents.isDestroyed?.()) {
      // The recorder sends its last typed text before it goes.
      await inWorld(r, 'globalThis.__tagentRecorder?.stop()');
      await net.settle(id);
      for (const [method, params] of [['Page.removeScriptToEvaluateOnNewDocument', { identifier: r.script }], ['Runtime.removeBinding', { name: BINDING }]]) {
        try { await r.sendCdp(method, params); } catch { /* the tab is going away */ }
      }
    }
    recordings.delete(id);
    clearInterval(r.timer);
    for (const [event, listener] of r.handlers) r.contents.removeListener?.(event, listener);
    flush(r);
    const s = net.get(id);
    if (s) { s.recording = false; if (!s.manual) net.drop(id); }
    if (reason) send('record.stopped', { recording_id: r.id, reason });
    return { recording_id: r.id, items: r.count, duration_ms: now() - r.started };
  }

  // The agent's action goes into the recording before it runs, so the requests it causes come after it (bridge-commands.js calls this after
  // the risk check). The page recorder leaves out the events the action causes.
  async function beforeAct(tabId, method, params) {
    const r = recordings.get(tabId);
    if (!r || !AGENT_KINDS[method]) return;
    const info = element => inWorld(r, `globalThis.__tagentRecorder?.info(${element})`);
    // null when the element cannot be found; the command itself reports that.
    const described = async wanted => {
      const where = await host.page(tabId, 'locate', wanted);
      return !where || where.error ? null : info(`document.elementFromPoint(${Number(where.x)}, ${Number(where.y)}) || document.body`);
    };
    let target = null;
    const more = {};
    if (params.target) target = await described(params.target);
    // Text typed or pasted into the focused element: its kind decides whether the value is kept.
    else if (method === 'input.type' || method === 'input.paste') target = await info('document.activeElement || document.body');
    if (method === 'input.drag' && params.to) more.to = await described(params.to);
    if (method === 'input.fill') {
      more.fields = [];
      for (const field of params.fields) {
        const found = await described(field.target);
        // A field that could not be looked at may be a secret one: its text is kept as its length only.
        const secret = typeof field.value === 'string' && (!found || hidden(found));
        more.fields.push({ target: found || undefined, value: secret ? `<redacted:${field.value.length}>` : field.value });
      }
    }
    await inWorld(r, 'globalThis.__tagentAgentUntil = Date.now() + 10000');
    item(tabId, AGENT_KINDS[method], agentData(method, params, target, more));
  }

  function markText(value) {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    if (!text) throw failure('BAD_PARAMS', 'A mark needs a text');
    if ([...text].length > MARK_MAX) throw failure('BAD_PARAMS', `A mark is at most ${MARK_MAX} characters`);
    return text;
  }

  // `tabs.open` with `record` (tcli browser open --record): the tab starts on about:blank, the recording starts there, then the page loads.
  async function open(params, adopt) {
    if (!params.record || typeof params.record !== 'object' || Array.isArray(params.record)) throw failure('BAD_PARAMS', 'record must be an object');
    recordOptions(params.record);
    if (params.window !== undefined && !['front', 'back'].includes(params.window)) throw failure('BAD_PARAMS', 'window must be front or back');
    const tab = await host.open('about:blank', { active: params.active === true, window: params.window || null });
    await adopt(tab);
    try {
      const r = await start(tab.id, params.record, params.url);
      r.openingUntil = now() + 15000;
      item(tab.id, 'nav', { source: 'agent', action: 'open', from: 'about:blank', to: params.url, transition: 'navigation' });
      const done = await host.navigate(tab.id, { url: params.url, action: 'go', wait: 'load' });
      r.openingUntil = now() + 3000;
      for (const end = now() + RECORDER_WAIT_MS; !r.ready && now() < end;) await wait(50);
      return {
        tab: { tab_id: done.id, window_id: done.windowId, url: done.url, title: done.title, active: Boolean(done.active), how: 'app', capturing: true, recording_id: r.id },
        recording_id: r.id,
        options: r.options,
        recorder: r.ready ? { ready: true, ready_state: r.ready.ready_state } : { ready: false, reason: `not confirmed within ${RECORDER_WAIT_MS} ms` },
        ...(params.window ? { window: { window_id: done.windowId, focused: params.window === 'front', own: true } } : {}),
      };
    } catch (error) {
      await stop(tab.id, null);
      host.close(tab.id);
      throw error;
    }
  }

  // The handlers of the wire. `context` of bridge-commands.js: { resolve, fail, scriptable, handlers } (the handlers built before these).
  function handlers({ resolve, fail, scriptable, handlers: base }) {
    // A record.stop or record.mark may name the recording instead of a tab.
    const tabOf = (params, session) => {
      if (params.recording_id !== undefined) {
        const r = [...recordings.values()].find(each => each.id === params.recording_id);
        if (!r) fail('NOT_CAPTURING', 'Recording not found');
        return resolve({ ...params, tab_id: r.main }, session);
      }
      return resolve(params, session);
    };
    const out = {
      'record.start': async (params, session) => {
        const tab = resolve(params, session);
        if (!scriptable(tab.url)) fail('TAB_NOT_SCRIPTABLE', 'Only http and https pages can be driven');
        const r = await start(tab.id, params, tab.url);
        return { recording_id: r.id, tab_id: tab.id, url: tab.url, options: r.options };
      },
      'record.stop': async (params, session) => {
        const tab = tabOf(params, session);
        return (await stop(tab.id, 'stopped')) || fail('NOT_CAPTURING', 'Recording not running');
      },
      'record.mark': async (params, session) => {
        const tab = tabOf(params, session);
        const r = recordings.get(tab.id);
        if (!r) fail('NOT_CAPTURING', 'Recording not running');
        const text = markText(params.text);
        const at = now();
        item(tab.id, 'mark', { source: 'agent', text, at });
        return { recording_id: r.id, tab_id: tab.id, seq: r.count, at, text };
      },
      'tabs.navigate': async (params, session) => {
        const tab = resolve(params, session);
        const r = recordings.get(tab.id);
        if (!r) return base['tabs.navigate'](params, session);
        const action = ['back', 'forward', 'reload'].includes(params.action) ? params.action : 'go';
        r.agentNav = { action, until: Infinity, seen: false, quiet: action === 'reload' };
        if (action === 'reload') item(tab.id, 'nav', { source: 'agent', action, from: tab.url, to: tab.url, transition: 'reload' });
        try {
          const done = await base['tabs.navigate'](params, session);
          if (recordings.get(tab.id) === r && !r.agentNav.quiet && !r.agentNav.seen && params.wait !== 'none') item(tab.id, 'nav', { source: 'agent', action, from: tab.url, to: done.tab.url, transition: 'navigation' });
          return done;
        } finally { r.agentNav.until = now() + (params.wait === 'none' ? 5000 : 300); }
      },
    };
    for (const method of Object.keys(AGENT_KINDS)) {
      out[method] = async (params, session) => {
        try { return await base[method](params, session); } finally {
          for (const r of recordings.values()) if (r.main === params.tab_id || params.tab_id === undefined) void inWorld(r, 'globalThis.__tagentAgentUntil = Date.now() + 150');
        }
      };
    }
    return out;
  }

  return { handlers, open, beforeAct, start, stop, mute: (id, on) => { if (on) muted.add(id); else muted.delete(id); }, isRecording: id => recordings.has(id), idOf: id => recordings.get(id)?.id || null };
}

module.exports = { createRecording, loadRecorderSource, recorderScript, recordOptions, shapeNetwork, WORLD, BINDING };
