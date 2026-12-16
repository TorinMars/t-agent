import { redact, cut } from './redact.js';
// The tabs the debugger is attached to. An entry with `kept: true` is a short attach of one command (a screenshot, a drag, a wait --idle), kept
// after the command and detached after a quiet time (hold and KEEP_QUIET_MS below); every other entry is held on purpose (net capture, a recording).
export const captures = new Map();
// Page JavaScript dialogs that T-Agent answered while its debugger was attached, per tab, until the next command's result reports them
// ("Focus and dialogs" in docs/design/browser-extension.md). Kept apart from `captures`, so a short attach (shot, wait --idle) still reports them.
export const dialogs = new Map();
// An alert and a beforeunload are accepted (the page goes on, a navigation or a close proceeds); a confirm and a prompt are dismissed (the page
// gets false or null), so nothing is agreed to on the person's behalf. Chrome never has to show the dialog, so it never brings the tab forward.
export const dialogAnswer = type => type === 'alert' || type === 'beforeunload';
export function takeDialogs(id) {
  const list = dialogs.get(id);
  dialogs.delete(id);
  return list || [];
}
const send = (id, method, params) => chrome.debugger.sendCommand({
  tabId: id
}, method, params);
// The input commands of T-Agent (Input.dispatchMouseEvent, Input.dispatchKeyEvent, Input.insertText, ...) run inside the hook background.js sets: it opens
// the cover's "agent window" in the tab before the first one and closes it a moment after the last one ("Cover and Take control" in
// docs/design/browser-extension.md), so the cover stops the person's input and not T-Agent's own.
let inputHook = null;
export function setInputHook(fn) {
  inputHook = fn;
}
export const cdp = (id, method, params = {}) => inputHook && /^Input\./.test(method) ? inputHook(id, () => send(id, method, params)) : send(id, method, params);
let emit = () => {},
  onPage = () => {};
export function setCaptureEmitter(fn) {
  emit = fn;
}
// Called with (tab id, event, url) when the main frame of a captured tab commits a new document ('commit') or fires DOMContentLoaded
// ('dom'): background.js installs a running recording's page recorder there, before the document's own scripts run.
export function setPageListener(fn) {
  onPage = fn;
}
// Whether the body of a request of this CDP resource type is fetched: options.body_types (lower-case names) limits it, null or absent = all.
export const wantsBody = (options, type) => !Array.isArray(options.body_types) || options.body_types.includes(String(type || '').toLowerCase());
// Whether net capture or a recording holds the debugger on tab `id` (a kept short attach does not count: it answers no dialog by itself and
// is no capture).
export const capturing = id => {
  const s = captures.get(id);
  return !!s && !s.kept;
};

// A short attach is kept while the agent works on the tab: Chrome shows its yellow bar ("... started debugging this browser") in every window
// as long as a debugger is attached, so attaching and detaching around each command made the bar, and the pages under it, jump with every
// command. The debugger stays attached after a command and is detached once no command needed it on that tab for this long ("The yellow
// bar" in docs/design/browser-extension.md).
export const KEEP_QUIET_MS = 30000;
// A kept attach may run for a long time while the agent works, and nobody reads what it collects: it keeps only the latest lines.
const KEPT_KEEP_LINES = 200;
const keepTimers = new Map();
let isHeld = () => false;
// background.js tells which tabs something else holds on purpose (a recording, a manual `net start`); the quiet timer never detaches those.
export function setHeldCheck(fn) {
  isHeld = fn;
}
function clearKeepTimer(id) {
  clearTimeout(keepTimers.get(id));
  keepTimers.delete(id);
}
function scheduleKeep(id, s) {
  clearKeepTimer(id);
  const timer = setTimeout(() => {
    keepTimers.delete(id);
    if (captures.get(id) !== s || !s.kept || s.users > 0) return;
    if (isHeld(id)) {
      // Something holds it on purpose now: it is no short attach any more.
      s.kept = false;
      return;
    }
    void detach(id);
  }, KEEP_QUIET_MS);
  timer?.unref?.();
  keepTimers.set(id, timer);
}
// The debugger for a command that needs it for a moment: attaches when the tab has none (a short attach, `kept`) and reuses what is attached
// (a kept attach, or a capture). Call `release()` when the command ends: the quiet time starts then, so a long command never loses its
// debugger, and a later command on the tab pushes the detach back again.
export async function hold(id) {
  let s = captures.get(id);
  if (!s) s = await attach(id, {
    bodies: false
  }, true);
  const counted = !!s.kept;
  if (counted) {
    s.users = (s.users || 0) + 1;
    clearKeepTimer(id);
  }
  let done = false;
  return {
    s,
    release() {
      if (done) return;
      done = true;
      if (!counted || captures.get(id) !== s || !s.kept) return;
      s.users = Math.max(0, s.users - 1);
      if (s.users === 0) scheduleKeep(id, s);
    }
  };
}
// Chrome says the debugger left the tab by itself (Cancel on the bar, DevTools, the tab closed): the state goes, the next command attaches again.
export function lost(id) {
  clearKeepTimer(id);
  const s = captures.get(id);
  captures.delete(id);
  return s;
}
export async function attach(id, options = {}, keep = false) {
  let s = captures.get(id);
  if (s) {
    if (s.kept && !keep) {
      // A net capture or a recording takes over a kept short attach: it starts clean, like a fresh attach.
      s.kept = false;
      s.users = 0;
      clearKeepTimer(id);
      s.options = {
        bodies: true,
        max_body_bytes: 2097152,
        ...options
      };
      s.requests.clear();
      s.console.length = 0;
      delete s.dialog;
    }
    Object.assign(s.options, options);
    s.options.max_body_bytes = Math.min(s.options.max_body_bytes, 2097152);
    return s;
  }
  try {
    await chrome.debugger.attach({
      tabId: id
    }, '1.3');
  } catch {
    throw new Error('DEBUGGER_BUSY: DevTools or another debugger is attached');
  }
  if (options.max_body_bytes !== undefined) options = {
    ...options,
    max_body_bytes: Math.min(options.max_body_bytes, 2097152)
  };
  s = {
    options: {
      bodies: true,
      max_body_bytes: 2097152,
      ...options
    },
    requests: new Map(),
    console: [],
    lastActivity: Date.now(),
    startedAt: Date.now(),
    active: 0,
    inflight: new Set(),
    // Each request the page started, for wait --idle (idleState below): { url, type, start, end? }, the newest TRAFFIC_KEEP.
    traffic: new Map(),
    ...(keep ? {
      kept: true,
      users: 0
    } : {})
  };
  captures.set(id, s);
  try {
    await cdp(id, 'Network.enable');
    await cdp(id, 'Runtime.enable');
    await cdp(id, 'Page.enable');
  } catch (e) {
    await detach(id);
    throw e;
  }
  return s;
}
export async function detach(id) {
  clearKeepTimer(id);
  captures.delete(id);
  try {
    await chrome.debugger.detach({
      tabId: id
    });
  } catch {/* Already detached. */}
}
export function summary(r) {
  return {
    req_id: r.req_id,
    at: r.at,
    method: r.method,
    url: r.url,
    type: r.type,
    status: r.status,
    mime: r.response.mime,
    size: r.response.size,
    duration_ms: r.duration_ms,
    from_cache: r.from_cache,
    ...(r.failed ? {
      failed: r.failed
    } : {})
  };
}
export function detail(r, body = true, raw = false) {
  const d = {
    ...r,
    request: {
      ...r.request
    },
    response: {
      ...r.response
    }
  };
  if (!raw) {
    if (r.safe_post !== undefined) d.request.post_data = r.safe_post;
    if (r.safe_body !== undefined) d.response.body = r.safe_body;
  }
  if (r.frames) d.frames = r.frames.map(({
    safe_data,
    ...frame
  }) => ({
    ...frame,
    data: raw ? frame.data : safe_data
  }));
  delete d.safe_post;
  delete d.safe_body;
  delete d.at;
  delete d.duration_ms;
  delete d.from_cache;
  delete d.failed;
  if (!body) {
    d.response = {
      ...d.response
    };
    delete d.response.body;
    delete d.response.body_base64;
  }
  return d;
}
// wait --idle ("Waiting for the network" in docs/design/browser-extension.md): what counts as network activity. Not counted, so a page with a
// WebSocket, an event stream or a long poll can still become idle: WebSocket and EventSource connections (their frames never were activity),
// a request that has been open, or took, longer than `longMs` (long polling), and a request whose URL matches `ignore` (a RegExp: analytics,
// polling). `active`: counted requests still open; `last`: the time of the last start or end of a counted request (the start of the capture
// when there was none); `long` / `ignored`: the open requests left out for each reason.
export const TRAFFIC_KEEP = 500;
export const IDLE_LONG_MS = 10000;
export function idleState(s, now, {
  longMs = IDLE_LONG_MS,
  ignore = null
} = {}) {
  let active = 0,
    last = s.startedAt ?? s.lastActivity ?? now,
    long = 0,
    ignored = 0;
  const open = [];
  for (const e of s.traffic?.values() || []) {
    const kept = e.end === undefined;
    if (e.type === 'EventSource' || e.type === 'WebSocket' || ignore && ignore.test(e.url)) {
      if (kept) ignored++;
      continue;
    }
    if (longMs > 0 && (e.end ?? now) - e.start > longMs) {
      if (kept) long++;
      continue;
    }
    if (kept) {
      active++;
      open.push(e);
    } else last = Math.max(last, e.end);
    last = Math.max(last, e.start);
  }
  return {
    active,
    last,
    long,
    ignored,
    open
  };
}
export function matches(r, p = {}) {
  return (!p.url_includes || r.url.includes(p.url_includes)) && (!p.types || p.types.includes(r.type)) && (!p.since || r.at >= p.since);
}
chrome.debugger.onEvent.addListener((source, method, p) => {
  void handle(source.tabId, method, p).catch(() => {});
});
async function handle(id, method, p) {
  const s = captures.get(id);
  if (!s) return;
  // A handed tab that is paused at another site: what the page does there is not recorded, so going back hands over nothing of it
  // ("What a paused tab must not leak" in docs/design/browser-permissions.md). Dialogs are still answered, navigations still reported.
  if (s.muted && (method.startsWith('Network.') || method === 'Runtime.consoleAPICalled' || method === 'Runtime.exceptionThrown')) return;
  const at = Date.now();
  // A kept short attach answers no dialog by itself (page.dialog does, as it did with no debugger); it only remembers the open one.
  if (s.kept) {
    if (method === 'Page.javascriptDialogOpening') s.dialog = p;
    if (method === 'Page.javascriptDialogClosed') delete s.dialog;
  }
  if (method === 'Page.javascriptDialogOpening' && !s.kept) {
    const accept = dialogAnswer(p.type);
    await cdp(id, 'Page.handleJavaScriptDialog', {
      accept
    }).catch(() => {});
    const message = redact(cut(String(p.message || ''), 500).text);
    const entry = {
      at,
      type: String(p.type || 'alert'),
      message,
      url: redact(String(p.url || '')),
      handled: accept ? 'accepted' : 'dismissed'
    };
    const list = dialogs.get(id) || [];
    list.push(entry);
    if (list.length > 20) list.shift();
    dialogs.set(id, list);
    const line = {
      at,
      level: 'dialog',
      text: `dialog: ${entry.type} ${message} (${entry.handled})`
    };
    s.console.push(line);
    if (s.console.length > 2000) s.console.shift();
    emit(id, 'console', line);
    return;
  }
  if (method === 'Page.frameNavigated' && !p.frame?.parentId) {
    onPage(id, 'commit', p.frame?.url);
    return;
  }
  if (method === 'Page.domContentEventFired') {
    onPage(id, 'dom');
    return;
  }
  if (method === 'Runtime.consoleAPICalled' || method === 'Runtime.exceptionThrown') {
    const entry = {
      at,
      level: p.type || 'error',
      text: p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || (p.args || []).map(a => a.value === undefined ? a.description : typeof a.value === 'object' ? JSON.stringify(a.value) : String(a.value)).join(' ')
    };
    s.console.push(redact(entry));
    if (s.console.length > (s.kept ? KEPT_KEEP_LINES : 2000)) s.console.shift();
    emit(id, 'console', entry);
    return;
  }
  if (method === 'Network.requestWillBeSent' || method === 'Network.webSocketCreated') {
    if (method === 'Network.requestWillBeSent') {
      (s.traffic ||= new Map()).set(p.requestId, {
        url: String(p.request?.url || ''),
        type: p.type || '',
        start: at
      });
      while (s.traffic.size > TRAFFIC_KEEP) s.traffic.delete(s.traffic.keys().next().value);
      s.inflight.add(p.requestId);
      s.active = s.inflight.size;
      s.lastActivity = at;
    }
    if (p.redirectResponse && s.requests.has(p.requestId)) {
      const old = s.requests.get(p.requestId);
      old.status = p.redirectResponse.status;
      old.response.headers = p.redirectResponse.headers;
      emit(id, 'response', detail(old));
    }
    const q = p.request || {
      url: p.url,
      method: 'GET',
      headers: {}
    };
    const r = {
      req_id: p.requestId,
      at,
      method: q.method,
      url: q.url,
      type: p.type || 'WebSocket',
      status: 0,
      request: {
        headers: q.headers
      },
      response: {
        headers: {},
        mime: '',
        size: 0
      },
      timing: {
        started_at: at
      },
      initiator: p.initiator,
      from_cache: false,
      duration_ms: 0
    };
    if (!matches(r, s.options.filter)) return;
    if (q.postData) {
      const c = cut(q.postData, s.options.max_body_bytes);
      r.request.post_data = c.text;
      r.safe_post = cut(redact(q.postData), s.options.max_body_bytes).text;
      r.request.post_data_truncated = c.truncated || new TextEncoder().encode(redact(q.postData || '')).length > s.options.max_body_bytes;
      r.request.post_data_bytes = new TextEncoder().encode(q.postData).length;
    }
    s.requests.set(p.requestId, r);
    s.lastActivity = at;
    if (s.requests.size > (s.kept ? KEPT_KEEP_LINES : 2000)) s.requests.delete(s.requests.keys().next().value);
    if (q.hasPostData && !q.postData) {
      try {
        const d = await cdp(id, 'Network.getRequestPostData', {
          requestId: p.requestId
        });
        const c = cut(d.postData, s.options.max_body_bytes);
        r.request.post_data = c.text;
        r.safe_post = cut(redact(d.postData), s.options.max_body_bytes).text;
        r.request.post_data_truncated = c.truncated || new TextEncoder().encode(redact(d.postData)).length > s.options.max_body_bytes;
        r.request.post_data_bytes = new TextEncoder().encode(d.postData).length;
      } catch {/* Not available. */}
    }
    emit(id, 'request', summary(r));
    return;
  }
  if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
    const seen = s.traffic?.get(p.requestId);
    if (seen) seen.end = at;
    s.inflight.delete(p.requestId);
    s.active = s.inflight.size;
    s.lastActivity = at;
  }
  const r = s.requests.get(p.requestId);
  if (!r) return;
  if (method === 'Network.requestWillBeSentExtraInfo') r.request.headers = {
    ...r.request.headers,
    ...p.headers
  };
  if (method === 'Network.responseReceivedExtraInfo') r.response.headers = {
    ...r.response.headers,
    ...p.headers
  };
  if (method === 'Network.webSocketWillSendHandshakeRequest') r.request.headers = {
    ...r.request.headers,
    ...p.request.headers
  };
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
    r.response.headers = {
      ...r.response.headers,
      ...p.response.headers
    };
    r.response.mime = p.response.mimeType;
    r.from_cache = !!(p.response.fromDiskCache || p.response.fromServiceWorker);
    r.timing = {
      ...r.timing,
      ...p.response.timing
    };
  }
  if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
    s.lastActivity = at;
    r.duration_ms = at - r.at;
    r.timing.finished_at = at;
    r.response.size = p.encodedDataLength || 0;
    if (p.errorText) r.failed = p.errorText;
    if (s.options.bodies && wantsBody(s.options, r.type) && method === 'Network.loadingFinished') try {
      const b = await cdp(id, 'Network.getResponseBody', {
        requestId: p.requestId
      });
      if (b.base64Encoded) {
        const decoded = Uint8Array.from(atob(b.body), x => x.charCodeAt(0));
        r.response.body_bytes = decoded.length; // the size before any cut
        const slice = decoded.slice(0, s.options.max_body_bytes);
        if (/text|json|xml|javascript|form/i.test(r.response.mime)) {
          r.response.body = new TextDecoder().decode(slice);
          r.safe_body = cut(redact(new TextDecoder().decode(decoded)), s.options.max_body_bytes).text;
        } else r.response.body_base64 = btoa(Array.from(slice, x => String.fromCharCode(x)).join(''));
        r.response.body_truncated = decoded.length > slice.length || new TextEncoder().encode(redact(new TextDecoder().decode(decoded))).length > s.options.max_body_bytes;
      } else {
        r.response.body_bytes = new TextEncoder().encode(b.body).length;
        const c = cut(b.body, s.options.max_body_bytes);
        r.response.body = c.text;
        r.safe_body = cut(redact(b.body), s.options.max_body_bytes).text;
        r.response.body_truncated = c.truncated || new TextEncoder().encode(redact(b.body)).length > s.options.max_body_bytes;
      }
    } catch {/* Body not available (redirect, cache, or closed page). */}
    emit(id, 'response', detail(r));
    let bytes = 0;
    for (const request of [...s.requests.values()].reverse()) {
      bytes += (request.request.post_data?.length || 0) + (request.response.body?.length || 0) + (request.response.body_base64?.length || 0);
      if (bytes > 32 * 1024 * 1024) {
        if (request.request.post_data) {
          delete request.request.post_data;
          delete request.safe_post;
          request.request.post_data_truncated = true;
        }
        if (request.response.body || request.response.body_base64) {
          delete request.response.body;
          delete request.safe_body;
          delete request.response.body_base64;
          request.response.body_truncated = true;
        }
      }
    }
  }
  if (method === 'Network.webSocketFrameSent' || method === 'Network.webSocketFrameReceived') {
    const c = cut(p.response.payloadData, 4096),
      safe = cut(redact(p.response.payloadData), 4096),
      dir = method.endsWith('Sent') ? 'sent' : 'recv';
    const frame = {
      at,
      dir,
      opcode: p.response.opcode,
      data: c.text,
      safe_data: safe.text,
      truncated: c.truncated || safe.truncated
    };
    (r.frames ||= []).push(frame);
    if (r.frames.length > 1000) r.frames.shift();
    emit(id, 'ws', {
      url: r.url,
      dir,
      data: safe.text
    });
  }
  if (method === 'Network.webSocketClosed') {
    s.lastActivity = at;
  }
}
