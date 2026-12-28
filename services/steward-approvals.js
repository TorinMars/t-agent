'use strict';
// Permission requests of other chat sessions of this engine, offered to the T-Attention steward ("Approving for the person" in
// docs/design/attention-steward.md). The chat host asks `offer` when a session wants a permission; an offer that is made holds the report that
// notifies the person until the steward leaves it to them, the time runs out or it cannot be asked. What may be offered is lib/approval-rules.js,
// checked again when the steward's answer is applied. There is no refusal: the steward allows once or leaves it to the person.
const crypto = require('node:crypto');
const approvalRules = require('../lib/approval-rules');
const rules = require('../lib/steward-rules');
const { AttentionError } = require('./attention');

const OFFER_MS = 60_000;
const PER_HOUR = 60;
const OPEN_MAX = 5;
const CLOSED_KEPT = 200;
const HOUR = 60 * 60 * 1000;
const LATE_HOOK_MS = 30_000;
const INPUT_MAX = 2000;
const RECORD_MAX = 1000;
const REASON_MAX = 300;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

const fault = (code, message, statusCode) => new AttentionError(code, message, statusCode);
const clean = value => String(value || '').replace(/\r\n?/g, '\n').replace(CONTROL, '');
const oneLine = value => clean(value).replace(/\s+/g, ' ').trim();

// What the request would do: the command, or its input.
function subjectOf(request) {
  const input = request.input || {};
  if (typeof input.command === 'string') return { label: 'command', text: clean(input.command), short: clean(input.command) };
  let all = '';
  try { all = JSON.stringify(input, null, 1); } catch { all = ''; }
  const file = input.file_path || input.notebook_path || input.path;
  return { label: 'input', text: clean(all), short: typeof file === 'string' ? clean(file) : clean(all) };
}

// The lines under the header. Each line of the request's own text is indented, so none of it reads as a line of T-Agent.
function messageOf({ ref, item, assignee, cwd, tool, subject }) {
  const cut = subject.text.length > INPUT_MAX;
  const body = (cut ? subject.text.slice(0, INPUT_MAX) : subject.text).split('\n').map(line => `    ${line}`).join('\n');
  return [
    `ref: ${ref}`,
    `task: #${item.id} ${oneLine(item.title).slice(0, 200)}`,
    ...(assignee ? [`assignee: ${oneLine(assignee)}`] : []),
    `folder: ${oneLine(cwd)}`,
    `tool: ${oneLine(tool).slice(0, 200)}`,
    `${subject.label}:`,
    body,
    ...(cut ? [`[cut here: ${subject.text.length - INPUT_MAX} more characters are not shown]`] : []),
  ].join('\n');
}

// read(): the steward's state; here(state); steward: the session's existence; service: services/attention.js; post(header, text) -> run, cancel(runId);
// assigneeName(item); updates(): services/attention-updates.js or null.
function createStewardApprovals({ read, here, exists, service, post, cancel, assigneeName = () => null, updates = () => null, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, log = console }) {
  const open = new Map(); // ref -> offer
  const closed = new Set(); // refs that were open once
  let offered = []; // times of the offers of the last hour
  const allowed = new Map(); // session id -> until when a late report of its listener is still held

  const levelOf = state => (here(state) && state.enabled ? state.approvals.level : 'off');

  function close(offer) {
    if (!open.delete(offer.ref)) return false;
    clearTimer(offer.timer);
    closed.add(offer.ref);
    if (closed.size > CLOSED_KEPT) closed.delete(closed.values().next().value);
    if (offer.runId) Promise.resolve(cancel(offer.runId)).catch(() => {});
    return true;
  }
  // The person is asked after all.
  function release(offer) {
    try { offer.release(); } catch (error) { log.warn(`T-Attention steward: a permission request was not reported: ${error.message}`); }
  }
  function record(offer, decision, reason = null) {
    const command = offer.subject.short.slice(0, RECORD_MAX);
    try { service.addApproval(offer.itemId, { decision, tool: offer.tool, command, reason }, { actor: decision === 'timeout' ? 'system' : 'claude' }); }
    catch (error) { log.warn(`T-Attention steward: a decision was not recorded: ${error.message}`); }
  }
  // An allowed request is also a quiet line of the Updates list, already read: nothing rings.
  function quietLine(offer) {
    const list = updates();
    if (!list) return;
    const at = new Date(now()).toISOString();
    Promise.resolve(list.add({
      title: 'The steward allowed', text: `${offer.tool} ${oneLine(offer.subject.short).slice(0, 300)}\n#${offer.itemId} ${offer.title}`,
      sender: { name: 'T-Attention steward' }, level: 'update', at, read_at: at, uid: `approval-${offer.ref}`,
    })).catch(error => log.warn(`T-Attention steward: an update was not stored: ${error.message}`));
  }
  function expire(offer) {
    if (!close(offer)) return;
    record(offer, 'timeout');
    release(offer);
  }
  function giveUp(offer) {
    if (close(offer)) release(offer);
  }

  async function ask(offer, header, text) {
    try {
      const run = await post(header, text, () => open.has(offer.ref));
      if (!run) return;
      if (!open.has(offer.ref)) { await cancel(run.run_id); return; }
      offer.runId = run.run_id;
      if (run.state === 'failed' || run.state === 'cancelled') giveUp(offer);
    } catch (error) {
      log.warn(`T-Attention steward: a permission request did not reach its session: ${error.message}`);
      giveUp(offer);
    }
  }

  // event: { taskId, terminalId, sessionId, cwd, request, allow(), release() } -> { settled() } when the request is offered, else null.
  function offer(event) {
    const state = read();
    const level = levelOf(state);
    const { request, sessionId, cwd } = event;
    if (level === 'off' || !request || !sessionId || !state.session) return null;
    const own = state.session;
    if (String(event.taskId) === String(own.task) && String(event.terminalId) === own.terminal) return null;
    if (!exists(own.task, own.terminal)) return null;
    if (approvalRules.classify(request, { cwd }, level).who !== 'steward') return null;
    const item = service.getByRef(`claude:${sessionId}`);
    if (!item) return null;
    offered = offered.filter(at => now() - at < HOUR);
    if (offered.length >= PER_HOUR || open.size >= OPEN_MAX) return null;
    offered.push(now());
    const entry = {
      sessionId, ref: crypto.randomBytes(6).toString('hex'), itemId: item.id, title: oneLine(item.title).slice(0, 200), request, cwd, tool: String(request.tool_name).slice(0, 200),
      subject: subjectOf(request), allow: event.allow, release: event.release, expires: now() + OFFER_MS, timer: null, runId: null, answering: false,
    };
    open.set(entry.ref, entry);
    entry.timer = setTimer(() => expire(entry), OFFER_MS);
    if (entry.timer && entry.timer.unref) entry.timer.unref();
    let name = null;
    try { name = assigneeName(item); } catch { name = null; }
    void ask(entry, rules.approvalHeader(), messageOf({ ref: entry.ref, item, assignee: name, cwd, tool: entry.tool, subject: entry.subject }));
    // The person, a stop or the end of the process settled it first.
    return { settled() { if (!entry.answering) close(entry); } };
  }

  function needOffer(ref) {
    const entry = open.get(String(ref));
    if (entry && now() < entry.expires) return entry;
    if (entry) expire(entry);
    if (entry || closed.has(String(ref))) throw fault('REQUEST_GONE', 'That request is settled or its time is over', 409);
    throw fault('NOT_FOUND', 'No such request', 404);
  }
  function allow(ref) {
    const entry = needOffer(ref);
    const level = levelOf(read());
    const verdict = approvalRules.classify(entry.request, { cwd: entry.cwd }, level);
    if (verdict.who !== 'steward') {
      close(entry);
      record(entry, 'leave', verdict.reason);
      release(entry);
      throw fault('NOT_ALLOWED', verdict.reason, 409);
    }
    entry.answering = true;
    try { entry.allow(); } catch (error) {
      close(entry);
      if (error && error.message === 'REQUEST_GONE') throw fault('REQUEST_GONE', 'That request is settled or its time is over', 409);
      release(entry);
      throw error;
    }
    close(entry);
    allowed.set(entry.sessionId, now() + LATE_HOOK_MS);
    record(entry, 'allow');
    quietLine(entry);
    return { ref: entry.ref, decision: 'allow', item: entry.itemId };
  }
  function leave(ref, body) {
    const entry = needOffer(ref);
    const reason = oneLine(body && typeof body.reason === 'string' ? body.reason : '').slice(0, REASON_MAX) || null;
    close(entry);
    record(entry, 'leave', reason);
    release(entry);
    return { ref: entry.ref, decision: 'leave', item: entry.itemId };
  }
  // Approving was turned off (here or on another engine): what is open goes to the person at once.
  function check() {
    if (levelOf(read()) === 'off') for (const entry of [...open.values()]) giveUp(entry);
  }
  function stop() {
    for (const entry of [...open.values()]) { entry.runId = null; giveUp(entry); }
  }

  // The session's own listener may report a permission prompt too (Claude Code's Notification hook). While the session's request is offered, or was
  // just allowed, that report keeps everything but "needs you": the chat host is what reports a request that is left to the person.
  function holdReport(externalRef, body) {
    const sessionId = String(externalRef || '').startsWith('claude:') ? String(externalRef).slice(7) : null;
    const pending = body && body.context && body.context.pending;
    if (!sessionId || body.status !== 'waiting_user' || !pending || pending.kind !== 'permission' || pending.tool === 'ExitPlanMode') return body;
    for (const [id, until] of allowed) if (now() >= until) allowed.delete(id);
    if (!allowed.has(sessionId) && ![...open.values()].some(entry => entry.sessionId === sessionId)) return body;
    const { status, attention_reason: reason, context, ...rest } = body;
    const { pending: held, ...kept } = context;
    return { ...rest, context: kept };
  }

  return { offer, allow, leave, check, stop, holdReport, open: () => open.size };
}

module.exports = { createStewardApprovals, subjectOf, messageOf, OFFER_MS, PER_HOUR, OPEN_MAX };
