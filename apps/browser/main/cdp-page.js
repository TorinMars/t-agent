'use strict';
// Item 2.3: page.wait, page.console, page.fetch, page.dialog and the pictures that need CDP (whole page, element, region, scale, marked refs).
// The params, answers and error codes are the extension's (extensions/chrome/background.js). "Built: CDP methods (item 2.3)" in
// docs/design/browser-app-engine-connection.md.
const CONSOLE_LEVELS = ['log', 'info', 'warn', 'warning', 'error', 'debug', 'dialog'];
const IDLE_LONG_MS = 10_000;
const WAIT_MAX_MS = 120_000;
const FETCH_LIMIT = 2_097_152;
const SHOT_TIMEOUT_MS = 15_000;

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// The requests still open and the time of the last start or end, as extensions/chrome/capture.js counts them: event streams, WebSockets,
// requests longer than longMs and addresses matching `ignore` are not network activity.
function idleState({ traffic, startedAt }, now, { longMs = IDLE_LONG_MS, ignore = null } = {}) {
  let active = 0;
  let long = 0;
  let ignored = 0;
  let last = startedAt;
  const open = [];
  for (const entry of traffic.values()) {
    const pending = entry.end === undefined;
    if (entry.type === 'EventSource' || entry.type === 'WebSocket' || (ignore && ignore.test(entry.url))) { if (pending) ignored += 1; continue; }
    if (longMs > 0 && (pending ? now : entry.end) - entry.start > longMs) { if (pending) long += 1; continue; }
    if (pending) { active += 1; open.push(entry); } else last = Math.max(last, entry.end);
    last = Math.max(last, entry.start);
  }
  return { active, last, long, ignored, open };
}

// The width and height of a picture from its header (a PNG's IHDR, a JPEG's start-of-frame marker); {} when it cannot be read.
function imageSize(base64) {
  const bytes = Buffer.from(String(base64).slice(0, 65536), 'base64');
  if (bytes[1] === 0x50 && bytes.length >= 24) return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  for (let i = 2; i + 9 < bytes.length;) {
    if (bytes[i] !== 0xff) break;
    const marker = bytes[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
    i += 2 + bytes.readUInt16BE(i + 2);
  }
  return {};
}

function regex(source, name, fail) {
  if (typeof source !== 'string' || !source || source.length > 500) fail('BAD_PARAMS', `${name} must be a regular expression of at most 500 characters`);
  try { return new RegExp(source, 'i'); } catch (error) { return fail('BAD_PARAMS', `${name} is not a regular expression: ${error.message}`); }
}

const wholeNumber = (params, names, fail) => {
  for (const name of names) if (params[name] !== undefined && (!Number.isInteger(params[name]) || params[name] < 0)) fail('BAD_PARAMS', `${name} must be a non-negative integer`);
};

// The handlers of the page methods. ctx: { host, resolve, guard, pageCall, fail, redacted } of bridge-commands.js.
function pageHandlers({ host, resolve, guard, pageCall, fail, redacted }) {
  const dialogInfo = dialog => redacted({ type: dialog.type, message: dialog.message.slice(0, 500), url: dialog.url });

  return {
    'page.wait': async (params, session) => {
      wholeNumber(params, ['timeout_ms', 'network_idle_ms', 'idle_long_ms'], fail);
      const ignore = params.idle_ignore === undefined ? null : regex(params.idle_ignore, 'idle_ignore', fail);
      if (!params.selector && !params.text && !params.url_includes && params.network_idle_ms === undefined) fail('BAD_PARAMS', 'Supply a wait condition');
      const tab = resolve(params, session);
      await guard('page.wait', params, tab, session);
      const network = params.network_idle_ms === undefined ? null : await host.trafficOf(tab.id);
      const idle = { longMs: params.idle_long_ms ?? IDLE_LONG_MS, ignore };
      const end = Date.now() + Math.min(params.timeout_ms ?? 15_000, WAIT_MAX_MS);
      let state = null;
      do {
        if (params.selector || params.text || params.url_includes) {
          const { matched } = await pageCall(tab, 'waitcheck', { selector: params.selector, text: params.text, url_includes: params.url_includes });
          if (matched) return { matched };
        }
        if (network) {
          state = idleState(network, Date.now(), idle);
          if (!state.active && Date.now() - state.last >= params.network_idle_ms) return { matched: 'network_idle', ...(state.long || state.ignored ? { left_out: { long: state.long, ignored: state.ignored } } : {}) };
        }
        await wait(100);
      } while (Date.now() < end);
      const busy = state && state.open.slice(0, 3).map(entry => `${entry.type === 'Fetch' || entry.type === 'XHR' ? '' : `${entry.type || 'request'} `}${String(redacted(entry.url)).slice(0, 100)}`);
      return fail('TIMEOUT', busy && busy.length ? `Wait timed out (the network was not idle: ${state.active} request${state.active === 1 ? ' was' : 's were'} open, such as ${busy.join(', ')}; --idle-ignore RE leaves such requests out)` : 'Wait timed out');
    },
    'page.console': async (params, session) => {
      wholeNumber(params, ['limit'], fail);
      const { levels } = params;
      if (levels !== undefined && (!Array.isArray(levels) || !levels.length || levels.some(level => !CONSOLE_LEVELS.includes(level)))) fail('BAD_PARAMS', `levels must be a list of ${CONSOLE_LEVELS.join(', ')}`);
      const pattern = params.pattern === undefined ? null : regex(params.pattern, 'pattern', fail);
      const wanted = levels ? new Set(levels.map(level => (level === 'warn' ? 'warning' : level))) : null;
      const tab = resolve(params, session);
      await guard('page.console', params, tab, session);
      // Redacted before the filter, so that a pattern cannot probe what the answer hides.
      const entries = redacted(await host.consoleOf(tab.id));
      return {
        entries: entries.filter(entry => (!params.since || entry.at >= params.since) && (!wanted || wanted.has(entry.level)) && (!pattern || pattern.test(String(entry.text))))
          .slice(-Math.max(1, Math.min(params.limit ?? 200, 2000))),
      };
    },
    'page.fetch': async (params, session) => {
      if (typeof params.url !== 'string' || !params.url) fail('BAD_PARAMS', 'url is required');
      const tab = resolve(params, session);
      await guard('page.fetch', params, tab, session);
      const request = { url: params.url, method: params.method || 'GET', headers: params.headers || {}, body: params.body, credentials: params.credentials || 'include' };
      const script = `(async (p, limit) => { try {
        const r = await fetch(p.url, { method: p.method, headers: p.headers, body: p.body, credentials: p.credentials });
        const data = new Uint8Array(await r.arrayBuffer()), part = data.slice(0, limit);
        const text = /text|json|xml|javascript|form/.test(r.headers.get('content-type') || '');
        return { ok: true, value: { status: r.status, headers: Object.fromEntries(r.headers), ...(text ? { body: new TextDecoder().decode(part) } : { body_base64: btoa(Array.from(part, c => String.fromCharCode(c)).join('')) }), truncated: data.length > limit } };
      } catch (error) { return { ok: false, error: String(error && error.message || error) }; } })(${JSON.stringify(request)}, ${FETCH_LIMIT})`;
      const answer = await host.send(tab.id, 'Runtime.evaluate', { expression: script, awaitPromise: true, returnByValue: true }, { timeout: WAIT_MAX_MS });
      const result = answer && answer.result && answer.result.value;
      if (!result || !result.ok) fail('EVAL_FAILED', (result && result.error) || 'Fetch failed');
      return result.value;
    },
    'page.dialog': async (params, session) => {
      const action = params.action ?? 'status';
      if (!['status', 'accept', 'dismiss'].includes(action)) fail('BAD_PARAMS', 'action must be status, accept or dismiss');
      if (params.text !== undefined && (typeof params.text !== 'string' || action !== 'accept')) fail('BAD_PARAMS', 'text is a string, only with accept');
      const tab = resolve(params, session);
      const open = host.dialogOf(tab.id);
      await guard('page.dialog', { ...params, action }, tab, session, { dialog: open ? { open: true, known: true, type: open.type, message: open.message } : { open: false } });
      if (action === 'status') return open ? { open: true, known: true, ...dialogInfo(open) } : { open: false };
      const done = host.answerDialog(tab.id, action === 'accept', params.text);
      if (!done) fail('NO_DIALOG', 'No dialog is open on this tab');
      return { handled: action === 'accept' ? 'accepted' : 'dismissed', known: true, ...dialogInfo(done) };
    },
  };
}

// The checks of page.screenshot's params; true when the picture needs CDP (anything but the plain viewport PNG).
function screenshotParams(params, fail) {
  const format = params.format || 'png';
  if (!['png', 'jpeg'].includes(format)) fail('BAD_PARAMS', 'Unsupported screenshot format');
  if (params.zoom !== undefined) {
    const z = params.zoom;
    if (!z || typeof z !== 'object' || !['x', 'y', 'w', 'h'].every(key => Number.isFinite(z[key])) || z.w <= 0 || z.h <= 0) fail('BAD_PARAMS', 'zoom must be { x, y, w, h } with a positive w and h');
    if (params.full_page || params.target) fail('BAD_PARAMS', 'zoom takes neither full_page nor target');
  }
  if (params.scale !== undefined && (!Number.isFinite(params.scale) || params.scale <= 0 || params.scale > 4)) fail('BAD_PARAMS', 'scale must be a number above 0 and at most 4');
  return Boolean(params.full_page || params.target || params.zoom || params.annotate || params.scale !== undefined || params.quality !== undefined || format !== 'png');
}

// A picture through CDP. A clip is given in the view's units (CSS pixels times the page zoom) and the debugger multiplies it by the screen's
// pixel ratio, so the scale asked for is divided by devicePixelRatio (screen ratio times zoom): a picture is CSS pixels times the scale.
async function screenshot({ host, pageCall, fail }, tab, params) {
  const format = params.format || 'png';
  await host.show(tab.id);
  const view = await pageCall(tab, 'viewport', {});
  const zoomFactor = host.zoomOf(tab.id) || 1;
  const dpr = view.device_scale_factor > 0 ? view.device_scale_factor : 1;
  const { zoom } = params;
  if (zoom && (zoom.x < 0 || zoom.y < 0 || zoom.x + zoom.w > view.width + 0.5 || zoom.y + zoom.h > view.height + 0.5)) fail('BAD_PARAMS', `The region ${zoom.x},${zoom.y},${zoom.w},${zoom.h} is outside the viewport (${view.width}x${view.height} CSS pixels): scroll the page, give a region inside it, or use --full`);
  // The target is scrolled into view before the metrics are read.
  const rect = params.target ? await pageCall(tab, 'rect', { target: params.target }) : null;
  const metrics = await host.send(tab.id, 'Page.getLayoutMetrics');
  const { pageX, pageY } = metrics.cssLayoutViewport;
  let region = null;
  let clip;
  let wanted = params.scale ?? 1;
  if (rect) {
    region = { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
  } else if (zoom) {
    region = { x: zoom.x, y: zoom.y, w: zoom.w, h: zoom.h };
    wanted = params.scale ?? 2;
  } else if (!params.full_page) region = { x: 0, y: 0, w: view.width, h: view.height };
  if (region) clip = { x: region.x + pageX, y: region.y + pageY, width: region.w, height: region.h };
  else clip = metrics.cssContentSize;
  const marks = params.annotate ? await pageCall(tab, 'annotate', {}) : null;
  try {
    const shot = await host.send(tab.id, 'Page.captureScreenshot', {
      format,
      captureBeyondViewport: true,
      clip: { x: clip.x * zoomFactor, y: clip.y * zoomFactor, width: clip.width * zoomFactor, height: clip.height * zoomFactor, scale: wanted / dpr },
      ...(params.quality !== undefined ? { quality: params.quality } : {}),
    }, { timeout: SHOT_TIMEOUT_MS });
    return {
      data_base64: shot.data,
      mime: `image/${format}`,
      format,
      width: Math.round(clip.width * wanted),
      height: Math.round(clip.height * wanted),
      ...imageSize(shot.data),
      ...(region && (params.target || zoom || params.scale !== undefined) ? { region, scale: wanted } : {}),
      ...(marks ? { annotated: marks.annotated } : {}),
    };
  } finally {
    if (marks) await pageCall(tab, 'unannotate', {}).catch(() => {});
  }
}

module.exports = { pageHandlers, screenshot, screenshotParams, idleState, imageSize, CONSOLE_LEVELS };
