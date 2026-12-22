'use strict';
// Item 2.4: the network log of a tab over the Chrome DevTools Protocol (`net.start|stop|list|get`), and the source of the network and console items of a
// recording (recording.js). The app's side of extensions/chrome/capture.js: the same requests, limits, body handling and redaction, with
// webContents.debugger in place of chrome.debugger. "Built: net, recordings, downloads (item 2.4)" in docs/design/browser-app-engine-connection.md.
//
// Electron allows one debugger per webContents: it is attached and spoken to through cdp-session.js, shared with the CDP page and input work. This
// module never detaches on its own, it only stops listening; debug.detach ends the capture and the recording of a tab before it detaches.

const cdp = require('./cdp-session');

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_REQUESTS = 2000;
const MAX_CONSOLE = 2000;
const MAX_HELD_BYTES = 32 * 1024 * 1024;
const MAX_FRAMES = 1000;
const TEXT_MIME = /text|json|xml|javascript|form/i;
const bytesOf = text => Buffer.byteLength(String(text), 'utf8');

const failure = (code, message) => Object.assign(new Error(message), { code });

// Whether the body of a request of this CDP resource type is fetched: options.body_types (lower-case names) limits it, null or absent = all.
const wantsBody = (options, type) => !Array.isArray(options.body_types) || options.body_types.includes(String(type || '').toLowerCase());

const summary = r => ({
  req_id: r.req_id, at: r.at, method: r.method, url: r.url, type: r.type, status: r.status, mime: r.response.mime, size: r.response.size,
  duration_ms: r.duration_ms, from_cache: r.from_cache, ...(r.failed ? { failed: r.failed } : {}),
});

function detail(r, body = true, raw = false) {
  const d = { ...r, request: { ...r.request }, response: { ...r.response } };
  if (!raw) {
    if (r.safe_post !== undefined) d.request.post_data = r.safe_post;
    if (r.safe_body !== undefined) d.response.body = r.safe_body;
  }
  if (r.frames) d.frames = r.frames.map(({ safe_data: safeData, ...frame }) => ({ ...frame, data: raw ? frame.data : safeData }));
  delete d.safe_post;
  delete d.safe_body;
  delete d.at;
  delete d.duration_ms;
  delete d.from_cache;
  delete d.failed;
  if (!body) { delete d.response.body; delete d.response.body_base64; }
  return d;
}

const matches = (r, p = {}) => (!p.url_includes || r.url.includes(p.url_includes)) && (!p.types || p.types.includes(r.type)) && (!p.since || r.at >= p.since);

// createNetCapture({ host, shared, now })
//   host    host.contents(tabId) is the webContents of a tab
//   shared  { redact, cut } of lib/browser-shared/redact.js
function createNetCapture({ host, shared, now = Date.now }) {
  const { redact, cut } = shared;
  const tabs = new Map(); // tab id -> the capture entry
  const muted = new Set();
  const emitters = new Set();
  const listeners = new Set(); // (tab id, method, params) for every debugger message of a captured tab
  const lost = new Set();

  const emit = (id, kind, data) => { for (const fn of emitters) fn(id, kind, data); };

  async function handle(id, s, method, p) {
    const at = now();
    if (method === 'Runtime.consoleAPICalled' || method === 'Runtime.exceptionThrown') {
      const entry = {
        at, level: p.type || 'error',
        text: p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || (p.args || []).map(a => (a.value === undefined ? a.description : typeof a.value === 'object' ? JSON.stringify(a.value) : String(a.value))).join(' '),
      };
      s.console.push(redact(entry));
      if (s.console.length > MAX_CONSOLE) s.console.shift();
      emit(id, 'console', entry);
      return;
    }
    if (method === 'Network.requestWillBeSent' || method === 'Network.webSocketCreated') {
      if (p.redirectResponse && s.requests.has(p.requestId)) {
        const old = s.requests.get(p.requestId);
        old.status = p.redirectResponse.status;
        old.response.headers = p.redirectResponse.headers;
        emit(id, 'response', detail(old));
      }
      const q = p.request || { url: p.url, method: 'GET', headers: {} };
      const r = {
        req_id: p.requestId, at, method: q.method, url: q.url, type: p.type || 'WebSocket', status: 0,
        request: { headers: q.headers }, response: { headers: {}, mime: '', size: 0 }, timing: { started_at: at }, initiator: p.initiator, from_cache: false, duration_ms: 0,
      };
      if (!matches(r, s.options.filter)) return;
      const post = text => {
        const c = cut(text, s.options.max_body_bytes);
        r.request.post_data = c.text;
        r.safe_post = cut(redact(text), s.options.max_body_bytes).text;
        r.request.post_data_truncated = c.truncated || bytesOf(redact(text)) > s.options.max_body_bytes;
        r.request.post_data_bytes = bytesOf(text);
      };
      if (q.postData) post(q.postData);
      s.requests.set(p.requestId, r);
      if (s.requests.size > MAX_REQUESTS) s.requests.delete(s.requests.keys().next().value);
      if (q.hasPostData && !q.postData) {
        try { post((await s.send('Network.getRequestPostData', { requestId: p.requestId })).postData); } catch { /* not available */ }
      }
      emit(id, 'request', summary(r));
      return;
    }
    const r = s.requests.get(p.requestId);
    if (!r) return;
    if (method === 'Network.requestWillBeSentExtraInfo') r.request.headers = { ...r.request.headers, ...p.headers };
    if (method === 'Network.responseReceivedExtraInfo') r.response.headers = { ...r.response.headers, ...p.headers };
    if (method === 'Network.webSocketWillSendHandshakeRequest') r.request.headers = { ...r.request.headers, ...p.request.headers };
    if (method === 'Network.webSocketHandshakeResponseReceived') {
      r.status = p.response.status;
      r.response.headers = p.response.headers;
      r.duration_ms = at - r.at;
      emit(id, 'response', detail(r));
    }
    if (method === 'Network.webSocketFrameError') r.failed = p.errorMessage;
    if (method === 'Network.requestServedFromCache') r.from_cache = true;
    if (method === 'Network.responseReceived') {
      r.status = p.response.status;
      r.response.headers = { ...r.response.headers, ...p.response.headers };
      r.response.mime = p.response.mimeType;
      r.from_cache = !!(p.response.fromDiskCache || p.response.fromServiceWorker);
      r.timing = { ...r.timing, ...p.response.timing };
    }
    if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
      r.duration_ms = at - r.at;
      r.timing.finished_at = at;
      r.response.size = p.encodedDataLength || 0;
      if (p.errorText) r.failed = p.errorText;
      if (s.options.bodies && wantsBody(s.options, r.type) && method === 'Network.loadingFinished') {
        try {
          const b = await s.send('Network.getResponseBody', { requestId: p.requestId });
          const max = s.options.max_body_bytes;
          if (b.base64Encoded) {
            const decoded = Buffer.from(b.body, 'base64');
            r.response.body_bytes = decoded.length;
            const slice = decoded.subarray(0, max);
            const text = decoded.toString('utf8');
            if (TEXT_MIME.test(r.response.mime)) {
              r.response.body = slice.toString('utf8');
              r.safe_body = cut(redact(text), max).text;
            } else r.response.body_base64 = slice.toString('base64');
            r.response.body_truncated = decoded.length > slice.length || bytesOf(redact(text)) > max;
          } else {
            r.response.body_bytes = bytesOf(b.body);
            const c = cut(b.body, max);
            r.response.body = c.text;
            r.safe_body = cut(redact(b.body), max).text;
            r.response.body_truncated = c.truncated || bytesOf(redact(b.body)) > max;
          }
        } catch { /* body not available (redirect, cache, or closed page) */ }
      }
      emit(id, 'response', detail(r));
      let bytes = 0;
      for (const request of [...s.requests.values()].reverse()) {
        bytes += (request.request.post_data?.length || 0) + (request.response.body?.length || 0) + (request.response.body_base64?.length || 0);
        if (bytes <= MAX_HELD_BYTES) continue;
        if (request.request.post_data) { delete request.request.post_data; delete request.safe_post; request.request.post_data_truncated = true; }
        if (request.response.body || request.response.body_base64) { delete request.response.body; delete request.safe_body; delete request.response.body_base64; request.response.body_truncated = true; }
      }
    }
    if (method === 'Network.webSocketFrameSent' || method === 'Network.webSocketFrameReceived') {
      const c = cut(p.response.payloadData, 4096);
      const safe = cut(redact(p.response.payloadData), 4096);
      const dir = method.endsWith('Sent') ? 'sent' : 'recv';
      (r.frames ||= []).push({ at, dir, opcode: p.response.opcode, data: c.text, safe_data: safe.text, truncated: c.truncated || safe.truncated });
      if (r.frames.length > MAX_FRAMES) r.frames.shift();
      emit(id, 'ws', { url: r.url, dir, data: safe.text });
    }
  }

  const capBody = options => ({ ...options, max_body_bytes: Math.min(options.max_body_bytes ?? MAX_BODY_BYTES, MAX_BODY_BYTES) });

  // Listens to the debugger of the tab and turns the Network and Runtime domains on; a later call only changes the options.
  async function open(id, options = {}) {
    let s = tabs.get(id);
    if (s) { Object.assign(s.options, options); s.options.max_body_bytes = Math.min(s.options.max_body_bytes, MAX_BODY_BYTES); return s; }
    const contents = host.contents(id);
    cdp.attach(contents);
    const dbg = contents.debugger;
    s = { options: capBody({ bodies: true, ...options }), requests: new Map(), console: [], manual: false, pending: new Set(), dbg };
    // Never attaches again: after a detach the late calls of a capture or a recording fail.
    s.send = async (method, params) => {
      if (!dbg.isAttached()) throw failure('NOT_CAPTURING', 'The debugger was detached');
      return cdp.send(contents, method, params || {});
    };
    s.onMessage = (_event, method, params, sessionId) => {
      if (sessionId || muted.has(id)) return; // item 2.5: nothing is kept while a site question is open
      for (const fn of listeners) fn(id, method, params || {});
      const run = handle(id, s, method, params || {}).catch(() => {});
      s.pending.add(run);
      run.finally(() => s.pending.delete(run));
    };
    s.onDetach = () => { drop(id); for (const fn of lost) fn(id); };
    dbg.on('message', s.onMessage);
    dbg.on('detach', s.onDetach);
    contents.once('destroyed', () => drop(id));
    tabs.set(id, s);
    try {
      await cdp.enable(contents, 'Network');
      await cdp.enable(contents, 'Runtime');
    } catch (error) {
      drop(id);
      throw failure('DEBUGGER_BUSY', `The network log could not start: ${error && error.message ? error.message : 'unknown error'}`);
    }
    return s;
  }

  // Stops listening to the tab; the debugger stays attached for whoever else uses it.
  function drop(id) {
    const s = tabs.get(id);
    if (!s) return;
    tabs.delete(id);
    try { s.dbg.removeListener('message', s.onMessage); s.dbg.removeListener('detach', s.onDetach); } catch { /* the tab is gone */ }
  }

  // Waits (at most `ms`) for the bodies that are being fetched.
  async function settle(id, ms = 2000) {
    const s = tabs.get(id);
    if (!s || !s.pending.size) return;
    let timer;
    await Promise.race([Promise.allSettled([...s.pending]), new Promise(resolve => { timer = setTimeout(resolve, ms); })]);
    clearTimeout(timer);
  }

  // The handlers of the wire. `context` is given by bridge-commands.js: { resolve, fail, scriptable }.
  function handlers({ resolve, fail, scriptable }) {
    const tabOf = (params, session) => {
      const tab = resolve(params, session);
      if (!scriptable(tab.url)) fail('TAB_NOT_SCRIPTABLE', 'Only http and https pages can be driven');
      return tab;
    };
    const held = id => tabs.get(id) || fail('NOT_CAPTURING', 'Start capture first');
    return {
      'net.start': async (params, session) => {
        const tab = tabOf(params, session);
        for (const name of ['bodies']) if (params[name] !== undefined && typeof params[name] !== 'boolean') fail('BAD_PARAMS', `${name} must be true or false`);
        if (params.max_body_bytes !== undefined && (!Number.isInteger(params.max_body_bytes) || params.max_body_bytes < 0)) fail('BAD_PARAMS', 'max_body_bytes must be a non-negative integer');
        const filter = params.filter;
        if (filter !== undefined && (!filter || typeof filter !== 'object' || (filter.types !== undefined && !Array.isArray(filter.types)) || (filter.url_includes !== undefined && typeof filter.url_includes !== 'string'))) fail('BAD_PARAMS', 'filter is { url_includes, types }');
        const s = await open(tab.id, {
          ...(params.bodies !== undefined ? { bodies: params.bodies } : {}),
          ...(params.max_body_bytes !== undefined ? { max_body_bytes: params.max_body_bytes } : {}),
          ...(filter ? { filter } : {}), body_types: null,
        });
        s.manual = true;
        return { capturing: true };
      },
      'net.stop': async (params, session) => {
        const tab = tabOf(params, session);
        const s = tabs.get(tab.id);
        if (!s || (!s.manual && !s.recording)) fail('NOT_CAPTURING', 'Capture is not running');
        const count = s.requests.size;
        s.manual = false;
        if (!s.recording) drop(tab.id);
        return { count };
      },
      'net.list': async (params, session) => {
        const tab = tabOf(params, session);
        const limit = Number.isInteger(params.limit) ? params.limit : 200;
        return { requests: [...held(tab.id).requests.values()].filter(r => matches(r, params)).slice(-Math.max(1, Math.min(limit, MAX_REQUESTS))).map(summary) };
      },
      'net.get': async (params, session) => {
        const tab = tabOf(params, session);
        const r = held(tab.id).requests.get(params.req_id);
        if (!r) fail('REQUEST_NOT_FOUND', 'Request not found');
        return params.raw === true ? detail(r, params.body !== false, true) : redact(detail(r, params.body !== false));
      },
    };
  }

  return {
    handlers, open, drop, settle,
    mute: (id, on) => { if (on) muted.add(id); else muted.delete(id); },
    get: id => tabs.get(id) || null,
    onEmit: fn => emitters.add(fn),
    onMessage: fn => listeners.add(fn),
    onLost: fn => lost.add(fn),
  };
}

module.exports = { createNetCapture, summary, detail, matches, MAX_BODY_BYTES };
