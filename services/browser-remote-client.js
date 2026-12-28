// The session computer's side of "another computer's browser" (docs/design/browser-app-remote.md): it finds the T-Agent Browsers of linked computers,
// sends a session's command to one over its service link, and shows the browser's questions on this computer's pages. routes/browser-remote.js of
// the other computer answers.
//  - a chosen computer that cannot be reached or does not allow it is an error, never another browser;
//  - a held command (the person is asked) is polled to its end here, so `tcli` waits exactly as for a local browser; the question goes into this
//    computer's approvals service, and an answer given here is forwarded;
//  - log lines name the method, the session ids and the computer, never params or results.
const { BridgeError } = require('./browser-bridge');
const rules = require('../lib/browser-remote-rules');

const PROBE_TIMEOUT_MS = 3_000;
const CACHE_MS = 30_000;
const MARGIN_MS = 15_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const HELD_POLL_MS = 3_000; // while the person is asked: the question closing is seen soon
const POLL_MS = 25_000;
const ANSWER_TIMEOUT_MS = 10_000;
const MAX_USED = 500;

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const cleanText = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '');
const cleanBrowser = item => ({
  browser_id: cleanText(item.browser_id, 40), name: cleanText(item.name, 60), version: cleanText(item.version, 32) || null, online: item.online === true,
});

const bridgeError = (code, message, status) => new BridgeError(code, message, status);
const unreachable = (computer, why) => bridgeError('REMOTE_UNREACHABLE', rules.unreachableMessage(computer, why), 503);

function createBrowserRemoteClient({
  serviceLinks,
  request,
  readInfo = (target, options) => require('./remote-info').readRemoteInfo(target, options),
  access,
  approvals = () => require('./browser-approvals').getBrowserApprovals(),
  describeSession = context => require('./browser-sessions').describeSession(context),
  now = Date.now,
  log = message => console.log(message),
} = {}) {
  const cache = new Map(); // instance id -> { at, state, browsers }
  const used = new Map(); // `${instance}|${task}:${terminal}` -> { instance, task_id, terminal_id }

  const peers = () => { try { return serviceLinks.peers().filter(peer => peer.instanceId); } catch { return []; } };
  const peerOf = instanceId => peers().find(peer => peer.instanceId === instanceId) || null;
  const call = (peer, pathname, options) => request(peer.baseUrl, `${rules.ROUTE}${pathname}`, peer.token, options);

  // { state: 'offline' | 'older' | 'none' | 'not_allowed' | 'allowed', browsers }
  async function probe(peer, { fresh = false } = {}) {
    if (!peer.online) return { state: 'offline', browsers: [] };
    const known = cache.get(peer.instanceId);
    if (!fresh && known && now() - known.at < CACHE_MS) return known;
    let found;
    try {
      const info = await readInfo({ baseUrl: peer.baseUrl, token: peer.token, serverId: peer.remoteServerId }, { request, timeoutMs: PROBE_TIMEOUT_MS });
      if (!info || !Array.isArray(info.capabilities) || !info.capabilities.includes(rules.CAPABILITY)) found = { state: 'older', browsers: [] };
      else {
        const answer = await call(peer, '/info', { timeoutMs: PROBE_TIMEOUT_MS });
        if (!answer || answer.exists !== true) found = { state: 'none', browsers: [] };
        else if (answer.allowed !== true) found = { state: 'not_allowed', browsers: [] };
        else found = { state: 'allowed', browsers: (Array.isArray(answer.browsers) ? answer.browsers : []).filter(isPlainObject).map(cleanBrowser) };
      }
    } catch { found = { state: 'offline', browsers: [] }; }
    const entry = { ...found, at: now() };
    cache.set(peer.instanceId, entry);
    if (entry.state === 'none') access.noteSeen(peer.instanceId, null);
    else if (entry.state === 'allowed' || entry.state === 'not_allowed') access.noteSeen(peer.instanceId, { name: peer.name, allowed: entry.state === 'allowed' });
    return entry;
  }

  // The linked computers for the settings page and `tcli browser status`: those with a T-Agent Browser (now, or when last seen) and those
  // too old to say. { instance_id, computer, state: 'online' | 'offline' | 'not_allowed' | 'older', browsers }
  async function linked({ fresh = false } = {}) {
    const seen = access.read().seen;
    const out = await Promise.all(peers().map(async peer => {
      const found = await probe(peer, { fresh });
      const base = { instance_id: peer.instanceId, computer: peer.name, browsers: found.browsers };
      if (found.state === 'none') return null;
      if (found.state === 'older') return { ...base, state: 'older' };
      if (found.state === 'not_allowed') return { ...base, state: 'not_allowed' };
      if (found.state === 'offline') return seen[peer.instanceId] ? { ...base, state: 'offline' } : null;
      return { ...base, state: found.browsers.some(browser => browser.online) ? 'online' : 'offline' };
    }));
    return out.filter(Boolean);
  }

  // The linked computer that has the browser with this id, or null.
  async function ownerOf(browserId) {
    const has = entry => entry.browsers.some(browser => browser.browser_id === browserId);
    for (const peer of peers()) {
      const known = cache.get(peer.instanceId);
      if (known && has(known)) return { instance_id: peer.instanceId, name: peer.name };
    }
    for (const peer of peers()) if (has(await probe(peer, { fresh: true }))) return { instance_id: peer.instanceId, name: peer.name };
    return null;
  }

  // What a failed call means: the other computer's own answer (a code and a message), or the link.
  function failure(error, computer, sent) {
    const status = error && error.statusCode;
    const body = error && error.peerBody;
    const own = body && typeof body.error === 'string' && /^[A-Z][A-Z0-9_]+$/.test(body.error) && typeof body.message === 'string';
    if (Number.isInteger(status) && status !== 401 && own) return bridgeError(body.error, cleanText(body.message, 2000), status);
    if (Number.isInteger(status) && status < 500) return unreachable(computer, `${computer} refused the link`);
    return sent ? bridgeError('REMOTE_LOST', rules.lostMessage(computer), 502) : unreachable(computer, 'the link does not answer');
  }

  // The question as this computer's pages show it: the other computer's text of it, this computer's ids and labels.
  function localRequest(given, context, labels) {
    return {
      ...given,
      task_id: String(context.task_id),
      terminal_id: String(context.grant_id !== undefined ? context.grant_id : context.terminal_id),
      session: { name: labels.name, task_title: labels.task_title, agent: labels.agent },
    };
  }

  function labelsOf(context) {
    let found = null;
    if (context.grant_id !== undefined) found = context.labels || null;
    else { try { found = describeSession({ task_id: String(context.task_id), terminal_id: String(context.terminal_id) }); } catch { found = null; } }
    const given = isPlainObject(found) ? found : {};
    return { name: cleanText(given.name, 60) || String(context.terminal_id).slice(0, 60), task_title: cleanText(given.task_title, 80), agent: given.agent === 'claude' ? 'claude' : null };
  }

  function rememberUse(instance, context) {
    const key = `${instance}|${context.task_id}:${context.terminal_id}`;
    used.delete(key);
    used.set(key, { instance, task_id: String(context.task_id), terminal_id: String(context.terminal_id) });
    while (used.size > MAX_USED) used.delete(used.keys().next().value);
  }

  // One command of a session on the linked computer `target` ({ instance_id, name }); the same shape as bridge.command.
  async function command(target, method, params = {}, { timeoutMs, context, onHeld = null, onResumed = null } = {}) {
    const computer = target.name || 'the linked computer';
    const word = rules.unsupportedWord(method, params);
    if (word) throw bridgeError('REMOTE_UNSUPPORTED', rules.unsupportedMessage(word, computer), 400);
    const peer = peerOf(target.instance_id);
    if (!peer) throw unreachable(computer, `the link to ${computer} is gone`);
    if (!peer.online) throw unreachable(peer.name, `${peer.name} is offline`);
    const found = await probe(peer);
    if (found.state === 'offline') { cache.delete(peer.instanceId); throw unreachable(peer.name, `${peer.name} is offline`); }
    if (found.state === 'older') { cache.delete(peer.instanceId); throw bridgeError('REMOTE_OLDER', rules.olderMessage(peer.name), 409); }
    const labels = labelsOf(context);
    const session = {
      task_id: String(context.task_id), terminal_id: String(context.terminal_id), ...(context.grant_id !== undefined ? { grant_id: String(context.grant_id) } : {}), ...labels,
    };
    const inner = Number.isFinite(params.timeout_ms) ? params.timeout_ms + 5000 : 0;
    const wait = Math.max(timeoutMs || DEFAULT_TIMEOUT_MS, inner);
    rememberUse(peer.instanceId, context);
    log(`[browser-remote] ${method} of session ${session.task_id}:${session.terminal_id} sent to ${peer.name}`);
    let held = null; // the approval id the person is asked about
    let shown = false;
    // The question closed. Unless it was answered on this computer, ask how, so a late answer here gets that outcome and not "no such request".
    const close = async () => {
      const id = held;
      const wasShown = shown;
      held = null;
      shown = false;
      if (!id || !wasShown) return;
      let found = null;
      try { if (approvals().get(id).state === 'open') found = await call(peer, `/approvals/${encodeURIComponent(id)}`, { timeoutMs: ANSWER_TIMEOUT_MS }); } catch { /* the outcome stays unknown */ }
      try { approvals().dropRemote(id, found && found.state === 'resolved' ? found : null); } catch { /* gone */ }
    };
    try {
      let answer;
      try {
        answer = await call(peer, '/cmd', { method: 'POST', body: { method, params, ...(timeoutMs ? { timeout_ms: timeoutMs } : {}), session }, timeoutMs: wait + MARGIN_MS, maxBytes: rules.MAX_ANSWER_BYTES });
      } catch (error) { cache.delete(peer.instanceId); throw failure(error, peer.name, true); }
      while (answer && answer.done === false) {
        const pending = isPlainObject(answer.pending) ? answer.pending : {};
        const approval = isPlainObject(pending.approval) ? pending.approval : null;
        if (typeof pending.wait_id !== 'string') throw bridgeError('REMOTE_LOST', rules.lostMessage(peer.name), 502);
        if (approval) {
          if (held !== approval.id) {
            await close();
            held = approval.id;
            if (onHeld) onHeld({ approval_id: approval.id, expires_at: approval.expires_at, brief: { verb: approval.verb, name: approval.name, n: approval.n, http_method: approval.http_method, site: approval.site } });
          }
          if (!shown && isPlainObject(answer.request)) {
            shown = true;
            const id = held;
            approvals().putRemote({ ...localRequest(answer.request, context, labels), browser_computer: peer.name }, reply => forwardAnswer(peer.instanceId, id, reply, peer.name));
          }
        } else if (held) {
          await close();
          if (onResumed) onResumed();
        }
        const query = `?wait_ms=${held ? HELD_POLL_MS : POLL_MS}&task_id=${encodeURIComponent(session.task_id)}&terminal_id=${encodeURIComponent(session.terminal_id)}`;
        try {
          answer = await call(peer, `/cmd/${encodeURIComponent(pending.wait_id)}${query}`, { timeoutMs: POLL_MS + MARGIN_MS, maxBytes: rules.MAX_ANSWER_BYTES });
        } catch (error) { throw failure(error, peer.name, true); }
      }
      if (!answer || answer.done !== true) throw bridgeError('REMOTE_LOST', rules.lostMessage(peer.name), 502);
      return answer.result;
    } finally { await close(); }
  }

  async function forwardAnswer(instanceId, id, reply, computer) {
    const peer = peerOf(instanceId);
    if (!peer || !peer.online) throw bridgeError('BROWSER_NOT_CONNECTED', `${computer} cannot be reached`, 503);
    try {
      return await call(peer, `/approvals/${encodeURIComponent(id)}/answer`, { method: 'POST', body: { answer: reply }, timeoutMs: ANSWER_TIMEOUT_MS });
    } catch (error) {
      const known = failure(error, peer.name, true);
      throw Object.assign(new Error(known.message), { code: known.code, status: known.status });
    }
  }

  // The turn of a session ended, or its terminal did: the computers whose browser it used hear of it, so their tab care closes its tabs.
  function ended(context, what) {
    if (!context) return Promise.resolve([]);
    const sent = [];
    for (const [key, entry] of [...used]) {
      if (entry.task_id !== String(context.task_id) || entry.terminal_id !== String(context.terminal_id)) continue;
      if (what === 'terminal') used.delete(key);
      const peer = peerOf(entry.instance);
      if (!peer || !peer.online) continue;
      sent.push(call(peer, '/ended', { method: 'POST', body: { what, task_id: entry.task_id, terminal_id: entry.terminal_id }, timeoutMs: ANSWER_TIMEOUT_MS }).catch(() => { /* its tabs close after sitting idle */ }));
    }
    return Promise.all(sent);
  }

  // Whether this session sent a command to that computer (the check behind "Interrupt the session" pressed there).
  const usedBy = (instanceId, taskId, terminalId) => used.has(`${instanceId}|${taskId}:${terminalId}`);

  async function interrupt(instanceId, taskId, terminalId) {
    const peer = peerOf(instanceId);
    if (!peer || !peer.online) throw new Error('offline');
    return call(peer, '/interrupt', { method: 'POST', body: { task_id: taskId, terminal_id: terminalId }, timeoutMs: ANSWER_TIMEOUT_MS });
  }

  return { linked, ownerOf, command, ended, interrupt, usedBy, peerOf, turnEnded: context => ended(context, 'turn'), terminalEnded: context => ended(context, 'terminal') };
}

let shared = null;
function getBrowserRemoteClient() {
  if (!shared) {
    shared = createBrowserRemoteClient({
      serviceLinks: require('./service-links').getServiceLinks(),
      request: require('./remote-client').request,
      access: require('./browser-remote-access').getBrowserRemoteAccess(),
    });
  }
  return shared;
}

module.exports = { createBrowserRemoteClient, getBrowserRemoteClient };
